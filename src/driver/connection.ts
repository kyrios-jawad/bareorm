import { connect as connectTcp, isIP, type Socket } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { md5Password, Scram } from './auth.js';
import type { Codec, Column } from './codec.js';
import { paramText } from './codec.js';
import type { ResolvedConfig } from './config.js';
import { ConnectionError, parseErrorFields, type DatabaseError } from './errors.js';
import type { Prepared, Query } from './query.js';
import { Writer } from './writer.js';

const READ_BUFFER = 64 * 1024;
const MAX_KEPT = 1024 * 1024;
const EXECUTE_SYNC = Buffer.from([69, 0, 0, 0, 9, 0, 0, 0, 0, 0, 83, 0, 0, 0, 4]);
const TEXT_RESULTS = Buffer.from([0, 0]);

const readInt32 = (b: Buffer, p: number) => (b[p]! << 24) | (b[p + 1]! << 16) | (b[p + 2]! << 8) | b[p + 3]!;

const needsTypes = (params: readonly unknown[]) => {
  for (let i = 0; i < params.length; i++) if (Array.isArray(params[i])) return true;
  return false;
};

/** One PostgreSQL connection. Queries are answered in the order they are sent. */
export class Connection {
  private socket!: Socket;
  private readonly out = new Writer();
  private flushing = false;

  /** Sent, waiting for ReadyForQuery. `head` avoids shifting the array on every reply. */
  private inflight: Query[] = [];
  private head = 0;
  /** Queries waiting for parameter types to arrive; `null` when sending is open. */
  private held: Query[] | null = null;

  /** Bytes of a message that has not fully arrived. */
  private rest: Buffer = Buffer.alloc(0);
  private restLength = 0;

  private readonly statements = new Map<object, Prepared>();
  private names = 0;

  /** `I` idle, `T` in a transaction, `E` in a failed one. */
  status = 'I';
  closed = false;
  reserved = false;
  /** Queries accepted and not yet settled. */
  pending = 0;
  /** Of those, how many might wait on locks. */
  pendingWrites = 0;
  /** When the oldest unanswered query started running. */
  busySince = 0;
  idleSince = 0;

  private opening: { resolve(): void; reject(error: Error): void } | null = null;
  private scram: Scram | null = null;

  constructor(
    private readonly config: ResolvedConfig,
    private readonly codec: Codec,
    /** Called whenever the connection has nothing left to do. */
    private readonly onDrain: (connection: Connection) => void,
    private readonly onClose: (connection: Connection) => void,
  ) {}

  // ---- opening ---------------------------------------------------------------------------

  open(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const { host, port, ssl, connectTimeoutMs } = this.config;
      const timer = setTimeout(() => {
        this.destroy(new ConnectionError(`Timed out connecting to PostgreSQL after ${connectTimeoutMs} ms`));
      }, connectTimeoutMs);
      this.opening = {
        resolve: () => {
          clearTimeout(timer);
          this.opening = null;
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          this.opening = null;
          reject(error);
        },
      };

      const target = host.startsWith('/') ? { path: `${host}/.s.PGSQL.${port}` } : { host, port };
      if (ssl) {
        const plain = connectTcp(target);
        this.socket = plain;
        this.watch(plain);
        plain.once('connect', () => plain.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])));
        plain.once('data', (reply) => {
          // Anything after the single reply byte was injected before encryption began.
          if (reply.length !== 1 || reply[0] !== 83) {
            this.destroy(new ConnectionError('The PostgreSQL server does not support TLS'));
            return;
          }
          const servername = ssl.servername ?? (isIP(host) ? undefined : host);
          const secure = connectTls({ host, ...ssl, socket: plain, ...(servername ? { servername } : {}) });
          this.socket = secure;
          this.watch(secure);
          secure.once('secureConnect', () => this.startup());
          secure.on('data', (chunk: Buffer) => this.receive(chunk, chunk.length));
        });
        return;
      }
      // Reading into one fixed buffer saves an allocation per packet.
      const buffer = Buffer.allocUnsafeSlow(READ_BUFFER);
      this.socket = connectTcp({
        ...target,
        onread: {
          buffer,
          callback: (n) => {
            this.receive(buffer, n);
            return true;
          },
        },
      });
      this.watch(this.socket);
      this.socket.once('connect', () => this.startup());
    });
  }

  private watch(socket: Socket): void {
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 60_000);
    socket.on('error', (cause) => this.destroy(new ConnectionError(`PostgreSQL connection failed: ${cause.message}`, { cause })));
    socket.on('close', () => this.destroy(new ConnectionError('PostgreSQL closed the connection')));
  }

  private startup(): void {
    const { user, database, parameters } = this.config;
    this.out.begin(0).int32(196608);
    const settings = { user, database, client_encoding: 'UTF8', DateStyle: 'ISO', ...parameters };
    for (const [key, value] of Object.entries(settings)) {
      if (key.includes('\0') || value.includes('\0')) {
        this.destroy(new ConnectionError('Connection settings cannot contain a null byte'));
        return;
      }
      this.out.cstring(key).cstring(value);
    }
    this.out.byte(0).end();
    this.flush();
  }

  private async authenticate(kind: number, body: Buffer): Promise<void> {
    if (kind === 0) {
      if (this.scram && !this.scram.verified) throw new Error('SCRAM: the server skipped its proof');
      return;
    }
    if (kind === 12) {
      if (!this.scram) throw new Error('Unexpected SCRAM message');
      this.scram.verify(body.toString('utf8'));
      return;
    }
    if (kind === 11) {
      if (!this.scram) throw new Error('Unexpected SCRAM message');
      const reply = await this.scram.respond(body.toString('utf8'));
      if (this.closed) return;
      this.out.begin(112).bytes(Buffer.from(reply)).end();
      this.flush();
      return;
    }
    const { password: source, user } = this.config;
    const password = typeof source === 'function' ? await source() : source;
    if (this.closed) return;
    if (typeof password !== 'string') throw new Error('The PostgreSQL server requires a password');
    if (kind === 10) {
      if (!body.toString('latin1').split('\0').includes('SCRAM-SHA-256')) throw new Error('No supported SASL mechanism');
      this.scram = new Scram(password);
      this.out.begin(112).cstring('SCRAM-SHA-256').sizedText(this.scram.first()).end();
    } else if (kind === 5) this.out.begin(112).cstring(md5Password(user, password, body)).end();
    else if (kind === 3) this.out.begin(112).cstring(password).end();
    else throw new Error(`Unsupported PostgreSQL authentication method ${kind}`);
    this.flush();
  }

  // ---- sending ---------------------------------------------------------------------------

  send(query: Query): void {
    if (this.closed) {
      query.reject(new ConnectionError('The PostgreSQL connection is closed'));
      return;
    }
    if (this.pending++ === 0) this.busySince = Date.now();
    if (!query.statement.read) this.pendingWrites++;
    this.dispatch(query);
  }

  private dispatch(query: Query): void {
    if (this.held) {
      this.held.push(query);
      return;
    }
    // An array may be a PostgreSQL array or JSON; only the parameter type can tell.
    query.describeOnly =
      query.probe || (!query.statement.paramOids && !query.statement.declared && needsTypes(query.params));
    if (query.describeOnly) this.held = [];
    try {
      this.write(query);
    } catch (error) {
      // An unserialisable value. Nothing was written, because values are encoded first.
      query.describeOnly = false;
      this.settled(query);
      query.reject(error as Error);
      if (this.pending === 0) this.onDrain(this);
      return;
    }
    this.inflight.push(query);
    if (!this.flushing) {
      this.flushing = true;
      // Everything issued in this tick leaves in one packet.
      queueMicrotask(() => {
        this.flushing = false;
        this.flush();
      });
    }
  }

  private flush(): void {
    if (this.out.pending && !this.closed) this.socket.write(this.out.take());
  }

  private write(query: Query): void {
    const { statement, params } = query;
    const out = this.out;

    if (!statement.preparable && params.length === 0) {
      query.simple = true;
      out.begin(81).cstring(statement.text).end();
      return;
    }

    if (query.describeOnly) {
      out.begin(80).cstring('').cstring(statement.text).int16(0).end();
      out.begin(68).byte(83).cstring('').end();
      out.begin(83).end();
      return;
    }

    if (params.length > 65535) throw new Error('A query can bind at most 65535 values');
    const oids = statement.declared ?? statement.paramOids;
    const values = new Array<string | Uint8Array | null>(params.length);
    let hasBytes = false;
    for (let i = 0; i < params.length; i++) {
      const value = params[i];
      if (value == null) values[i] = null;
      else if (value instanceof Uint8Array) {
        values[i] = value;
        hasBytes = true;
      } else values[i] = typeof value === 'string' ? value : paramText(value, oids ? (oids[i] ?? 0) : 0);
    }

    // A retry parses for itself, so its error is its own and not that of a statement it shared.
    const named = this.config.prepare && statement.preparable && !query.retried;
    let prepared = named ? this.statements.get(statement) : undefined;
    if (prepared) {
      query.reused = true;
      prepared.used = true;
    } else {
      const name = named ? `b${++this.names}` : '';
      prepared = {
        name,
        head: Buffer.from(`\0${name}\0`),
        parsed: false,
        described: false,
        used: false,
        formats: null,
        binary: null,
        text: null,
      };
      if (named) {
        if (this.statements.size >= this.config.statementCacheSize) this.evict();
        this.statements.set(statement, prepared);
      }
      out.begin(80).cstring(name).cstring(statement.text);
      const declared = statement.declared ?? [];
      out.int16(declared.length);
      for (const oid of declared) out.int32(oid);
      out.end();
      out.begin(68).byte(83).cstring(name).end();
    }
    query.prepared = prepared;
    query.binary = prepared.described;

    out.begin(66).bytes(prepared.head);
    if (hasBytes) {
      out.int16(values.length);
      for (const value of values) out.int16(value instanceof Uint8Array ? 1 : 0);
    } else out.int16(0);
    out.int16(values.length);
    for (let i = 0; i < values.length; i++) {
      const value = values[i]!;
      if (value === null) out.int32(-1);
      else if (typeof value === 'string') out.sizedText(value);
      else out.sizedBytes(value);
    }
    out.bytes(query.binary && prepared.formats ? prepared.formats : TEXT_RESULTS).end();
    out.bytes(EXECUTE_SYNC);
  }

  /** Second-chance eviction: hits only set a flag, so the hot path stays cheap. */
  private evict(): void {
    for (const [statement, prepared] of this.statements) {
      this.statements.delete(statement);
      if (prepared.used) {
        prepared.used = false;
        this.statements.set(statement, prepared);
        continue;
      }
      this.out.begin(67).byte(83).cstring(prepared.name).end();
      return;
    }
  }

  // ---- receiving -------------------------------------------------------------------------

  private receive(chunk: Buffer, length: number): void {
    if (this.closed) return;
    try {
      if (this.restLength === 0) {
        const used = this.parse(chunk, length);
        if (used < length && !this.closed) this.keep(chunk, used, length);
        return;
      }
      const total = this.restLength + length;
      if (total > this.rest.length) {
        const grown = Buffer.allocUnsafeSlow(Math.max(total, this.rest.length * 2));
        this.rest.copy(grown, 0, 0, this.restLength);
        this.rest = grown;
      }
      chunk.copy(this.rest, this.restLength, 0, length);
      this.restLength = total;
      const used = this.parse(this.rest, total);
      this.restLength = total - used;
      if (used > 0 && used < total) this.rest.copyWithin(0, used, total);
      if (this.restLength === 0 && this.rest.length > MAX_KEPT) this.rest = Buffer.alloc(0);
    } catch (cause) {
      this.destroy(new ConnectionError('Could not read the PostgreSQL reply', { cause }));
    }
  }

  /** Copies an incomplete message out of the reused read buffer. */
  private keep(source: Buffer, from: number, to: number): void {
    const left = to - from;
    const expected = left >= 5 ? readInt32(source, from + 1) + 1 : 0;
    const size = Math.max(expected, left) + READ_BUFFER;
    if (this.rest.length < size) this.rest = Buffer.allocUnsafeSlow(size);
    source.copy(this.rest, 0, from, to);
    this.restLength = left;
  }

  /** Handles every complete message and returns how many bytes were consumed. */
  private parse(b: Buffer, end: number): number {
    let p = 0;
    while (end - p >= 5) {
      const next = p + 1 + readInt32(b, p + 1);
      if (next > end) break;
      if (next < p + 5) throw new Error('Invalid message length');
      const type = b[p]!;
      p += 5;
      if (type === 68) {
        const query = this.inflight[this.head]!;
        const decode = query.decode ?? this.decoderFor(query);
        try {
          query.rows.push(decode(b, p + 2));
        } catch (error) {
          query.error ??= error as Error;
        }
      } else this.message(type, b, p, next);
      if (this.closed) return end;
      p = next;
    }
    return p;
  }

  private decoderFor(query: Query): (b: Buffer, p: number) => Record<string, unknown> {
    const prepared = query.prepared;
    const decode = query.binary ? prepared?.binary : prepared?.text;
    if (!decode) throw new Error('Row received before its description');
    return (query.decode = decode);
  }

  private message(type: number, b: Buffer, p: number, end: number): void {
    const query = this.inflight[this.head];
    switch (type) {
      case 67: // CommandComplete
        if (query) query.tag = b.toString('latin1', p, end - 1);
        return;
      case 90: // ReadyForQuery
        this.status = String.fromCharCode(b[p]!);
        if (this.opening) {
          this.opening.resolve();
          return;
        }
        this.finish();
        return;
      case 49: // ParseComplete
        if (query?.prepared) query.prepared.parsed = true;
        return;
      case 116: {
        // ParameterDescription
        const oids: number[] = [];
        for (let at = p + 2; at < end; at += 4) oids.push(readInt32(b, at) >>> 0);
        if (query) query.statement.paramOids = oids;
        return;
      }
      case 84: // RowDescription
        if (query && !query.describeOnly) this.describe(query, readColumns(b, p));
        return;
      case 110: // NoData
        if (query?.prepared) query.prepared.described = true;
        return;
      case 69: {
        // ErrorResponse
        const error = parseErrorFields(b, p, end);
        if (this.opening || !query) {
          this.destroy(error);
          return;
        }
        error.query = query.statement.text;
        query.error = error;
        return;
      }
      case 78: // NoticeResponse
        this.config.onNotice?.(parseErrorFields(b, p, end));
        return;
      case 82: // Authentication; the body is copied because replies are asynchronous
        this.authenticate(readInt32(b, p), Buffer.from(b.subarray(p + 4, end))).catch((cause: Error) =>
          this.destroy(new ConnectionError(cause.message, { cause })),
        );
        return;
      case 71: // CopyInResponse
        if (query) query.error = new Error('COPY FROM STDIN is not supported');
        this.out.begin(102).cstring('COPY is not supported').end();
        if (!query?.simple) this.out.begin(83).end();
        this.flush();
        return;
    }
    // BindComplete, CloseComplete, EmptyQuery, ParameterStatus, BackendKeyData, COPY data: nothing to do.
  }

  private describe(query: Query, columns: Column[]): void {
    if (query.simple) {
      // Several statements in one string: the last result wins.
      query.rows = [];
      query.decode = this.codec.rowDecoder(columns, false);
      return;
    }
    const prepared = query.prepared!;
    prepared.text = this.codec.rowDecoder(columns, false);
    prepared.binary = this.codec.rowDecoder(columns, true);
    const formats = Buffer.alloc(2 + columns.length * 2);
    formats.writeUInt16BE(columns.length, 0);
    columns.forEach(({ oid }, i) => formats.writeUInt16BE(this.codec.isBinary(oid) ? 1 : 0, 2 + i * 2));
    prepared.formats = formats;
    prepared.described = true;
  }

  private settled(query: Query): void {
    this.pending--;
    if (!query.statement.read) this.pendingWrites--;
  }

  private finish(): void {
    const query = this.inflight[this.head];
    if (!query) return;
    this.inflight[this.head++] = undefined as unknown as Query;
    if (this.head === this.inflight.length) {
      this.inflight.length = 0;
      this.head = 0;
    } else if (this.head > 1024) {
      this.inflight = this.inflight.slice(this.head);
      this.head = 0;
    }

    if (query.describeOnly && !query.probe && !query.error) {
      query.describeOnly = false;
      this.resume(query);
      return;
    }

    const error = query.error;
    if (error && query.prepared?.name) {
      const code = (error as DatabaseError).code ?? '';
      const stale = query.reused && (code === '26000' || code === '0A000' || code.startsWith('42'));
      if (!query.prepared.parsed || stale) {
        if (this.statements.get(query.statement) === query.prepared) this.statements.delete(query.statement);
      }
      // The table changed under a prepared plan, or the plan is gone. The statement never ran, so
      // running it again is safe; inside a transaction the server has already aborted.
      if (stale && !query.retried && this.status === 'I') {
        query.retried = true;
        query.statement.paramOids = null;
        query.reset();
        this.dispatch(query);
        return;
      }
    }

    this.settled(query);
    if (query.describeOnly) this.resume(null);
    if (this.pending > 0) this.busySince = Date.now();
    query.settle();
    if (this.pending === 0) this.onDrain(this);
  }

  /** Sends what waited for parameter types, `first` ahead of the rest. */
  private resume(first: Query | null): void {
    const waiting = this.held ?? [];
    this.held = null;
    if (first) this.dispatch(first);
    for (const query of waiting) this.dispatch(query);
  }

  // ---- closing ---------------------------------------------------------------------------

  /** Says goodbye and closes. Call only when nothing is pending. */
  end(): void {
    if (this.closed) return;
    this.out.begin(88).end();
    this.flush();
    this.destroy(new ConnectionError('The PostgreSQL connection is closed'));
  }

  destroy(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.socket.end();
    this.socket.destroySoon();
    const lost = this.inflight.slice(this.head).concat(this.held ?? []);
    this.inflight = [];
    this.head = 0;
    this.held = null;
    this.restLength = 0;
    this.rest = Buffer.alloc(0);
    this.pending = this.pendingWrites = 0;
    this.opening?.reject(error);
    for (const query of lost) query.reject(query.error ?? error);
    this.onClose(this);
  }
}

function readColumns(b: Buffer, p: number): Column[] {
  const count = (b[p]! << 8) | b[p + 1]!;
  const columns: Column[] = [];
  p += 2;
  for (let i = 0; i < count; i++) {
    const stop = b.indexOf(0, p);
    columns.push({ name: b.toString('utf8', p, stop), oid: readInt32(b, stop + 7) >>> 0 });
    p = stop + 19;
  }
  return columns;
}
