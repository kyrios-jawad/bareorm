import { ARRAY_OF } from '../driver/codec.js';
import type { Executor, Pool } from '../driver/pool.js';
import { Shape } from '../driver/query.js';
import type { DatabaseConnection } from './connection.js';
import { activeExecutor, inTransaction, nativePool, run, transaction, writeValue } from './execute.js';
import { identifierList, Params, qualifiedName } from './sql.js';

/** SQL after the rows: `ON CONFLICT` and `RETURNING`. */
export type InsertTail = (params: Params) => string;

export interface Inserted {
  rows: any[];
  rowCount: number;
}

/** Rows that set the same columns, and their positions in the input. */
interface RowGroup {
  columns: string[];
  rows: unknown[][];
  at: number[];
}

/** Inserts any number of rows in one atomic step. Columns a row leaves out get their default. */
export async function insertRows(
  db: DatabaseConnection,
  table: string,
  rows: ReadonlyArray<ReadonlyArray<readonly [string, unknown]>>,
  tail: InsertTail,
): Promise<Inserted> {
  if (rows.length === 0) return { rows: [], rowCount: 0 };
  const groups = new Map<string, RowGroup>();
  let last: RowGroup | undefined;
  rows.forEach((row, index) => {
    if (!row.length) throw new Error('No valid fields to insert');
    // Rows nearly always list the same columns in the same order.
    if (last && last.columns.length === row.length && row.every(([column], i) => column === last!.columns[i])) {
      last.rows.push(row.map(([, value]) => value));
      last.at.push(index);
      return;
    }
    const key = row.map(([column]) => column).sort().join();
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { columns: row.map(([column]) => column), rows: [], at: [] }));
    const values = new Map(row);
    group.rows.push(group.columns.map((column) => values.get(column)));
    group.at.push(index);
    last = group;
  });

  const head = `INSERT INTO ${qualifiedName(table)} `;
  const insert = (group: { columns: string[]; rows: unknown[][] }) =>
    insertGroup(db, `${head}(${identifierList(group.columns)})`, tail, group.columns.length, group.rows);

  if (groups.size === 1) return insert(groups.values().next().value!);
  return transaction(db, async () => {
    const all: any[] = [];
    let ordered = true;
    let rowCount = 0;
    for (const group of groups.values()) {
      const result = await insert(group);
      rowCount += result.rowCount;
      // Conflicts can drop rows, and then positions no longer line up.
      if (result.rows.length === group.at.length) result.rows.forEach((row, i) => (all[group.at[i]!] = row));
      else {
        ordered = false;
        for (const row of result.rows) all.push(row);
      }
    }
    return { rows: ordered ? all : all.filter((row) => row !== undefined), rowCount };
  });
}

async function insertGroup(
  db: DatabaseConnection,
  head: string,
  tail: InsertTail,
  width: number,
  rows: unknown[][],
): Promise<Inserted> {
  const pool = nativePool(db);
  if (pool && rows.length > 1) {
    const result = await insertArrays(db, pool, head, tail, width, rows);
    if (result) return result;
  }
  const limit = Math.floor(65535 / width);
  const chunk = (part: unknown[][]) => {
    const params = new Params();
    const values = part.map((row) => `(${row.map((value) => params.bind(writeValue(db, value))).join(', ')})`).join(', ');
    return run<Inserted>(db, `${head} VALUES ${values}${tail(params)}`, params.values, Shape.Result);
  };
  if (rows.length <= limit) return normalise(await chunk(rows));
  return transaction(db, async () => {
    const all: Inserted = { rows: [], rowCount: 0 };
    for (let i = 0; i < rows.length; i += limit) {
      const part = normalise(await chunk(rows.slice(i, i + limit)));
      for (const row of part.rows) all.rows.push(row);
      all.rowCount += part.rowCount;
    }
    return all;
  });
}

const normalise = (result: { rows?: any[]; rowCount?: number | null }): Inserted => ({
  rows: result.rows ?? [],
  rowCount: result.rowCount ?? 0,
});

/**
 * One array per column, expanded by the server. The SQL is the same for any number of rows, so
 * it stays prepared, and there is no 65535-value limit. Returns null when a column's type has no
 * array form that `unnest` can expand (the column is itself an array).
 */
async function insertArrays(
  db: DatabaseConnection,
  pool: Pool,
  head: string,
  tail: InsertTail,
  width: number,
  rows: unknown[][],
): Promise<Inserted | null> {
  const slots = Array.from({ length: width }, (_, i) => `$${i + 1}`);
  const probe = `${head} VALUES (${slots.join(', ')})`;
  const executor = activeExecutor(db)!;
  const attempt = async (): Promise<Inserted | null> => {
    const types = await arrayTypes(pool, executor, await executor.paramTypes(probe));
    if (!types) return null;
    const params = new Params(true);
    types.forEach((_, column) => params.bind(rows.map((row) => row[column])));
    const text = `${head} SELECT ${slots.map((slot) => `unnest(${slot})`).join(', ')}${tail(params)}`;
    // 0 leaves the type of any value in the tail to the server.
    const declared = params.values.map((_, i) => types[i] ?? 0);
    return run<Inserted>(db, text, params.values, Shape.Result, undefined, declared);
  };
  try {
    return await attempt();
  } catch (error) {
    // A type may have been dropped and recreated since its OID was learned.
    const code = String((error as { code?: string }).code);
    if (inTransaction(db) || !(code.startsWith('42') || code === 'XX000')) throw error;
    pool.statement(probe).paramOids = null;
    pool.arrayTypes.clear();
    return attempt();
  }
}

async function arrayTypes(pool: Pool, executor: Executor, oids: readonly number[]): Promise<number[] | null> {
  const known = (oid: number) => ARRAY_OF[oid] ?? pool.arrayTypes.get(oid);
  const missing = oids.filter((oid) => known(oid) === undefined);
  if (missing.length) {
    const found = await executor.run<Array<{ oid: number; typarray: number }>>(
      `SELECT oid, CASE WHEN typcategory = 'A' THEN 0::oid ELSE typarray END AS typarray FROM pg_catalog.pg_type WHERE oid = ANY($1)`,
      [missing],
      Shape.Rows,
    );
    for (const { oid, typarray } of found) pool.arrayTypes.set(oid, typarray);
  }
  const types = oids.map((oid) => known(oid) ?? 0);
  return types.includes(0) ? null : types;
}

