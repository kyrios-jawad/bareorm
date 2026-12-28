import { AsyncLocalStorage } from 'node:async_hooks';
import type { DatabaseConnection, DatabasePoolClient, TransactionOptions } from './connection.js';
import type { Executor, Lease, Pool } from '../driver/pool.js';
import { Shape } from '../driver/query.js';
import { isCompilable } from './sql.js';

/** Present on BareORM's own database and clients; absent on adapters such as a `pg` pool. */
export const NATIVE = Symbol('bareorm.native');
interface Native<E extends Executor> {
  [NATIVE]?: E;
}

interface Transaction {
  owner: object;
  client: DatabasePoolClient;
  depth: number;
  parent: Transaction | undefined;
}

const transactions = new AsyncLocalStorage<Transaction>();
/** Skips the async-context lookup in processes that never open a transaction. */
let everUsed = false;

function active(db: DatabaseConnection): Transaction | undefined {
  if (!everUsed) return undefined;
  let found = transactions.getStore();
  // Each database has its own transaction; one never borrows another's connection.
  while (found && found.owner !== db.pool) found = found.parent;
  return found;
}

export function nativePool(db: DatabaseConnection): Pool | undefined {
  return (db as Native<Pool>)[NATIVE];
}

export function inTransaction(db: DatabaseConnection): boolean {
  return active(db) !== undefined;
}

/** The open transaction's client, if there is one. */
export function activeClient(db: DatabaseConnection): DatabasePoolClient | undefined {
  return active(db)?.client;
}

/** Where a native database would run the next statement. */
export function activeExecutor(db: DatabaseConnection): Executor | undefined {
  return ((active(db)?.client ?? db) as Native<Executor>)[NATIVE];
}

function shapeOf(result: { rows: any[]; rowCount?: number | null }, shape: Shape): unknown {
  switch (shape) {
    case Shape.Rows:
      return result.rows;
    case Shape.First:
      return result.rows[0] ?? null;
    case Shape.Count:
      return result.rowCount ?? 0;
    default:
      return result;
  }
}

/** BareORM's own driver knows each column's type; other drivers get objects and arrays as JSON text. */
export function writeValue(db: DatabaseConnection, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || nativePool(db)) return value;
  if (value instanceof Date || value instanceof Uint8Array || isCompilable(value)) return value;
  return JSON.stringify(value);
}

/**
 * The one path every statement takes: SQL log, then the active transaction's
 * connection or the pool.
 */
export function run<R>(
  db: DatabaseConnection,
  sql: string,
  params: readonly unknown[],
  shape: Shape,
  client?: DatabasePoolClient,
  declared?: readonly number[],
): Promise<R> {
  try {
    db.onQuery?.(sql);
    const target = client ?? active(db)?.client ?? db;
    const native = (target as Native<Executor>)[NATIVE];
    if (native) return native.run<R>(sql, params, shape, declared);
    return target.query(sql, params as unknown[]).then((result) => shapeOf(result, shape) as R);
  } catch (error) {
    return Promise.reject(error);
  }
}

function beginSql(options: TransactionOptions): string {
  let sql = 'BEGIN';
  if (options.isolation) {
    const level = { 'read committed': 'READ COMMITTED', 'repeatable read': 'REPEATABLE READ', serializable: 'SERIALIZABLE' }[
      options.isolation
    ];
    if (!level) throw new Error('Invalid isolation level');
    sql += ` ISOLATION LEVEL ${level}`;
  }
  if (options.readOnly) sql += ' READ ONLY';
  return sql;
}

/** Serialization failure and deadlock: PostgreSQL asks the client to run the transaction again. */
const retryable = (error: unknown) => {
  const code = (error as { code?: string } | null)?.code;
  return code === '40001' || code === '40P01';
};

export async function transaction<R>(
  db: DatabaseConnection,
  callback: (client: DatabasePoolClient) => Promise<R>,
  options: TransactionOptions = {},
): Promise<R> {
  const current = active(db);
  if (current) return savepoint(current, callback);
  const begin = beginSql(options);
  for (let attempt = 1; ; attempt++) {
    try {
      return await attemptTransaction(db, begin, callback);
    } catch (error) {
      if (attempt >= (options.attempts ?? 1) || !retryable(error)) throw error;
    }
  }
}

async function attemptTransaction<R>(
  db: DatabaseConnection,
  begin: string,
  callback: (client: DatabasePoolClient) => Promise<R>,
): Promise<R> {
  const client = await db.pool.connect();
  const lease = (client as Native<Lease>)[NATIVE];
  try {
    if (lease) {
      // BEGIN travels with the first statement. If it fails the connection is gone, and so is that statement.
      lease.run(begin, [], Shape.Count).catch(() => undefined);
    } else await client.query(begin);
    everUsed = true;
    const scope: Transaction = { owner: db.pool, client, depth: 0, parent: transactions.getStore() };
    try {
      const result = await transactions.run(scope, () => callback(client));
      if (lease) {
        const { command } = await lease.run<{ command: string }>('COMMIT', [], Shape.Result);
        if (command === 'ROLLBACK') {
          throw new Error('The transaction was rolled back: a statement in it failed and the error was not rethrown');
        }
      } else await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  } finally {
    client.release();
  }
}

async function savepoint<R>(
  scope: Transaction,
  callback: (client: DatabasePoolClient) => Promise<R>,
): Promise<R> {
  const { client } = scope;
  const name = `sp_${++scope.depth}`;
  try {
    await client.query(`SAVEPOINT ${name}`);
    try {
      const result = await callback(client);
      await client.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      await client.query(`ROLLBACK TO SAVEPOINT ${name}`).catch(() => undefined);
      throw error;
    }
  } finally {
    scope.depth--;
  }
}
