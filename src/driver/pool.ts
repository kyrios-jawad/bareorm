import { Codec } from './codec.js';
import { resolveConfig, type DatabaseOptions, type ResolvedConfig } from './config.js';
import { Connection } from './connection.js';
import { ConnectionError } from './errors.js';
import { describeStatement, Query, Shape, type Statement } from './query.js';

/** Never queue behind a query that has already run this long. */
const SLOW_MS = 20;

/** Anything SQL can be run on: the pool, or one leased connection. */
export interface Executor {
  run<R>(text: string, params: readonly unknown[], shape: Shape, declared?: readonly number[]): Promise<R>;
  /** Parameter types PostgreSQL infers for `text`, without running it. */
  paramTypes(text: string): Promise<number[]>;
}

function probe(statement: Statement, resolve: (oids: number[]) => void, reject: (error: Error) => void): Query {
  const query = new Query(statement, [], Shape.Result, resolve, reject);
  query.probe = true;
  return query;
}

type Waiter = Query | { lease(connection: Connection): void; reject(error: Error): void };

export class Pool implements Executor {
  private readonly config: ResolvedConfig;
  private readonly codec: Codec;
  private readonly connections = new Set<Connection>();
  private readonly idle: Connection[] = [];
  private readonly waiting: Waiter[] = [];
  /** Element type → array type, for types that are not built in. 0 means it has none. */
  readonly arrayTypes = new Map<number, number>();
  private connecting = 0;
  private statements = new Map<string, Statement>();
  private reaper: NodeJS.Timeout | null = null;
  private ending: { promise: Promise<void>; resolve(): void } | null = null;

  constructor(options: DatabaseOptions) {
    this.config = resolveConfig(options);
    this.codec = new Codec(options.types);
  }

  /** The shared record for one SQL text. */
  statement(text: string, declared?: readonly number[]): Statement {
    const key = declared ? `${declared.join()}:${text}` : text;
    let statement = this.statements.get(key);
    if (!statement) {
      if (this.statements.size >= 5000) this.statements = new Map();
      statement = describeStatement(text, declared ?? null);
      this.statements.set(key, statement);
    }
    return statement;
  }

  run<R>(text: string, params: readonly unknown[], shape: Shape, declared?: readonly number[]): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      this.submit(new Query(this.statement(text, declared), params, shape, resolve, reject));
    });
  }

  paramTypes(text: string): Promise<number[]> {
    const statement = this.statement(text);
    if (statement.paramOids) return Promise.resolve(statement.paramOids);
    return new Promise((resolve, reject) => this.submit(probe(statement, resolve, reject)));
  }

  private submit(query: Query): void {
    if (this.ending) {
      query.reject(new ConnectionError('The database has been closed'));
      return;
    }
    const idle = this.idle.pop();
    if (idle) {
      idle.send(query);
      return;
    }
    if (this.connections.size < this.config.max) {
      this.waiting.push(query);
      this.grow();
      return;
    }
    const shared = this.waiting.length === 0 ? this.leastBusy() : null;
    if (shared) shared.send(query);
    else this.waiting.push(query);
  }

  /**
   * The busy connection with the shortest pipeline. Skips leased connections, anything that may
   * be waiting on a lock, and anything already slow, so a query is never stuck behind those.
   */
  private leastBusy(): Connection | null {
    let best: Connection | null = null;
    const slow = Date.now() - SLOW_MS;
    for (const connection of this.connections) {
      if (connection.reserved || connection.pendingWrites > 0 || connection.pending === 0) continue;
      if (connection.status !== 'I') continue;
      if (connection.pending >= this.config.pipeline || connection.busySince < slow) continue;
      if (!best || connection.pending < best.pending) best = connection;
    }
    return best;
  }

  private grow(): void {
    if (this.connecting >= this.waiting.length) return;
    const connection = new Connection(this.config, this.codec, this.drained, this.closed);
    this.connections.add(connection);
    // Counts as reserved until it is open, so nothing is sent to it early.
    connection.reserved = true;
    this.connecting++;
    connection.open().then(
      () => {
        this.connecting--;
        connection.reserved = false;
        this.drained(connection);
      },
      (error: Error) => {
        this.connecting--;
        this.connections.delete(connection);
        // Open connections can still serve the queue; without any, fail now rather than hammer the server.
        if (this.connections.size === this.connecting) for (const waiter of this.waiting.splice(0)) waiter.reject(error);
        this.finishEnding();
      },
    );
  }

  private readonly drained = (connection: Connection): void => {
    if (connection.closed || connection.reserved || connection.pending > 0) return;
    if (connection.status !== 'I') {
      // A bare BEGIN outside `transaction()` would leak into unrelated queries.
      connection.destroy(new ConnectionError('A transaction was left open on a shared connection'));
      return;
    }
    const share = Math.min(this.config.pipeline, Math.ceil(this.waiting.length / this.config.max));
    for (let sent = 0; this.waiting.length > 0 && (sent === 0 || sent < share); sent++) {
      const next = this.waiting[0]!;
      if (!(next instanceof Query)) {
        if (sent > 0) return;
        this.waiting.shift();
        connection.reserved = true;
        next.lease(connection);
        return;
      }
      if (sent > 0 && (connection.pendingWrites > 0 || connection.reserved || connection.closed)) return;
      this.waiting.shift();
      connection.send(next);
    }
    if (connection.pending > 0 || connection.closed || connection.reserved) return;
    if (this.ending) {
      connection.end();
      return;
    }
    // A failed send can report the same connection twice.
    if (this.idle.includes(connection)) return;
    connection.idleSince = Date.now();
    this.idle.push(connection);
    this.scheduleReaper();
  };

  private readonly closed = (connection: Connection): void => {
    this.connections.delete(connection);
    const at = this.idle.indexOf(connection);
    if (at >= 0) this.idle.splice(at, 1);
    // Replace a lost connection, but leave a failed attempt to `grow`, which reports it.
    if (!connection.reserved && this.waiting.length > 0) this.grow();
    this.finishEnding();
  };

  private scheduleReaper(): void {
    const { idleTimeoutMs } = this.config;
    if (!idleTimeoutMs || this.reaper) return;
    this.reaper = setTimeout(() => {
      this.reaper = null;
      const limit = Date.now() - idleTimeoutMs;
      for (const connection of [...this.idle]) if (connection.idleSince <= limit) connection.end();
      if (this.idle.length) this.scheduleReaper();
    }, idleTimeoutMs);
    this.reaper.unref();
  }

  /** Takes one connection out of the pool. */
  lease(): Promise<Lease> {
    return new Promise<Lease>((resolve, reject) => {
      if (this.ending) {
        reject(new ConnectionError('The database has been closed'));
        return;
      }
      const lease = (connection: Connection) => resolve(new Lease(this, connection));
      const idle = this.idle.pop();
      if (idle) {
        idle.reserved = true;
        lease(idle);
        return;
      }
      this.waiting.push({ lease, reject });
      if (this.connections.size < this.config.max) this.grow();
    });
  }

  release(connection: Connection): void {
    connection.reserved = false;
    this.drained(connection);
  }

  /** Waits for running and queued work, then closes every connection. */
  end(): Promise<void> {
    if (this.ending) return this.ending.promise;
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    this.ending = { promise, resolve };
    if (this.reaper) clearTimeout(this.reaper);
    if (this.waiting.length === 0) for (const connection of [...this.idle]) connection.end();
    this.finishEnding();
    return promise;
  }

  private finishEnding(): void {
    if (this.ending && this.connections.size === 0) {
      for (const waiter of this.waiting.splice(0)) waiter.reject(new ConnectionError('The database has been closed'));
      this.ending.resolve();
    }
  }

  get stats(): { total: number; idle: number; waiting: number } {
    return { total: this.connections.size, idle: this.idle.length, waiting: this.waiting.length };
  }
}

/** Exclusive use of one connection until `release()`. */
export class Lease implements Executor {
  private released = false;

  constructor(
    private readonly pool: Pool,
    private readonly connection: Connection,
  ) {}

  run<R>(text: string, params: readonly unknown[], shape: Shape, declared?: readonly number[]): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      if (this.released) {
        reject(new ConnectionError('This connection was released; its transaction is over'));
        return;
      }
      this.connection.send(new Query(this.pool.statement(text, declared), params, shape, resolve, reject));
    });
  }

  paramTypes(text: string): Promise<number[]> {
    const statement = this.pool.statement(text);
    if (statement.paramOids) return Promise.resolve(statement.paramOids);
    return new Promise((resolve, reject) => {
      if (this.released) reject(new ConnectionError('This connection was released; its transaction is over'));
      else this.connection.send(probe(statement, resolve, reject));
    });
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.pool.release(this.connection);
  }
}
