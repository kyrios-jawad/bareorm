import type { Condition } from './builder/operators.js';
import { count } from './builder/operators.js';
import { DeleteStatement, InsertStatement, SelectBuilder, type Selection, UpdateStatement } from './builder/statements.js';
import { resolveTable, type TableTarget } from './builder/table.js';
import type { DatabaseConnection, DatabasePoolClient, DatabaseQueryResult, TransactionOptions } from './core/connection.js';
import { NATIVE, run, transaction } from './core/execute.js';
import { Params, type Expression } from './core/sql.js';
import type { DatabaseOptions } from './driver/config.js';
import { type Lease, Pool } from './driver/pool.js';
import { Shape } from './driver/query.js';
import { Schema } from './schema/schema.js';

type Result<R> = DatabaseQueryResult & { rows: R[]; rowCount: number };

/**
 * A PostgreSQL database reached through BareORM's own driver.
 *
 * Statements are prepared on first use, and concurrent queries share connections. Everything run
 * inside `transaction()` uses that transaction's connection automatically.
 */
export class Database implements DatabaseConnection {
  /** @internal */
  readonly [NATIVE]: Pool;
  readonly onQuery?: (sql: string) => void;
  /** Creates and changes tables. */
  readonly schema: Schema = new Schema(this);
  readonly pool: { connect(): Promise<DatabasePoolClient> };

  constructor(options: DatabaseOptions = {}) {
    const pool = new Pool(options);
    this[NATIVE] = pool;
    if (options.onQuery) this.onQuery = options.onQuery.bind(options);
    this.pool = {
      connect: async () => clientFor(await pool.lease()),
    };
  }

  /** Starts a SELECT of whole rows, or of `{ name: column }`. */
  select(): SelectBuilder<undefined>;
  select<S extends Selection>(selection: S): SelectBuilder<S>;
  select(selection?: Selection): SelectBuilder<any> {
    return new SelectBuilder(this, selection, false);
  }

  selectDistinct(): SelectBuilder<undefined>;
  selectDistinct<S extends Selection>(selection: S): SelectBuilder<S>;
  selectDistinct(selection?: Selection): SelectBuilder<any> {
    return new SelectBuilder(this, selection, true);
  }

  /** Unlike repository methods, statements write any column; `fillables` does not apply. */
  insert<T>(target: TableTarget<T>): InsertStatement<T> {
    return new InsertStatement<T>(this, resolveTable(target, this));
  }

  update<T>(target: TableTarget<T>): UpdateStatement<T> {
    return new UpdateStatement<T>(this, resolveTable(target, this));
  }

  delete<T>(target: TableTarget<T>): DeleteStatement<T> {
    return new DeleteStatement<T>(this, resolveTable(target, this));
  }

  /** How many rows match. */
  async $count(target: TableTarget<any>, condition?: Condition): Promise<number> {
    const [row] = await this.select({ count: count() }).from(target).where(condition);
    return row!.count;
  }

  /** Runs a statement written with the `sql` tag. */
  async execute<R = any>(statement: Expression<any>): Promise<Result<R>> {
    const params = new Params(true);
    return this.query<R>(statement.compile(params), params.values);
  }

  /**
   * Runs SQL text with `$1`, `$2`, … placeholders. Several statements separated by `;` are allowed
   * when no values are bound; the last result is returned.
   */
  query<R = any>(text: string, params: readonly any[] = []): Promise<Result<R>> {
    return run(this, text, params, Shape.Result);
  }

  /**
   * Runs `callback` in a transaction, or in a savepoint when one is already open. `tx` is this
   * database: repositories and `db` itself take part too.
   */
  transaction<R>(callback: (tx: this) => Promise<R>, options?: TransactionOptions): Promise<R> {
    return transaction(this, () => callback(this), options);
  }

  /** Open connections, idle ones, and callers waiting for one. */
  get stats(): { total: number; idle: number; waiting: number } {
    return this[NATIVE].stats;
  }

  /** Finishes running queries, then closes every connection. */
  close(): Promise<void> {
    return this[NATIVE].end();
  }
}

function clientFor(lease: Lease): DatabasePoolClient {
  const client = {
    [NATIVE]: lease,
    query: (text: string, params: any[] = []) => lease.run<DatabaseQueryResult>(text, params, Shape.Result),
    release: () => lease.release(),
  };
  return client;
}

type Repositories = Record<string, new (db: any) => object>;

/**
 * Opens a database. The first query opens the first connection.
 *
 * Name repositories to reach them from the result:
 * `createDatabase(url, { user: UserRepository }).user.findMany()`.
 */
export function createDatabase<R extends Repositories = {}>(
  options: DatabaseOptions | string = {},
  repositories: R = {} as R,
): Database & { readonly [K in keyof R]: InstanceType<R[K]> } {
  const db = new Database(typeof options === 'string' ? { connectionString: options } : options);
  for (const [name, Repository] of Object.entries(repositories)) {
    if (name in db) throw new Error(`"${name}" is already part of Database; choose another name`);
    Object.defineProperty(db, name, { value: new Repository(db), enumerable: true });
  }
  return db as Database & { readonly [K in keyof R]: InstanceType<R[K]> };
}
