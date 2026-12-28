import type { DatabaseConnection, DatabasePoolClient, TransactionOptions } from '../core/connection.js';
import { run, nativePool, transaction, writeValue } from '../core/execute.js';
import { updateValue } from '../core/filter.js';
import { insertRows } from '../core/insert.js';
import { SelectQuery } from '../core/select.js';
import { assignmentsSql, functionArgs, identifier, identifierList, Params, qualifiedName } from '../core/sql.js';
import { Shape } from '../driver/query.js';
import { applyArgs, applyOrder, applyProjection, checkArgs } from './arguments.js';
import { META, Relation, type PivotKeys, type RelationKeys, type RelationTarget, type RepositoryMeta } from './relations.js';
import type {
  AggregateResult,
  Aggregates,
  BatchPayload,
  FindManyArgs,
  FindUniqueArgs,
  Include,
  OrderBy,
  Payload,
  Projection,
  Select,
  UpdateData,
  Where,
} from './types.js';

type Id = string | number;

/** What `relations()` returns: one link for every key of `Rel`. */
export type RelationMap<Rel> = { [K in keyof Rel]: Relation<Rel[K]> };

const FIND_MANY = ['where', 'orderBy', 'take', 'skip', 'select', 'include'];
const AGGREGATES = { _sum: 'sum', _avg: 'avg', _min: 'min', _max: 'max' } as const;

/** `findUniqueOrThrow`, `findFirstOrThrow`, `update` and `delete` found no matching row. */
export class RecordNotFoundError extends Error {
  constructor(table: string) {
    super(`No matching row in "${table}"`);
    this.name = 'RecordNotFoundError';
  }
}

/**
 * Queries and writes for one table, with Prisma's method names.
 *
 * A call does only what its arguments say: no soft-delete filters, timestamps or tenant scoping are
 * added. Writes ignore keys outside `fillables`, and refuse to run without a `where`.
 *
 * `Rel` names the relations and their row types, for example
 * `BaseRepository<User, { posts: Post[]; profile: Profile | null }>`.
 */
export abstract class BaseRepository<T, Rel = {}> {
  /** Type only: the row type. */
  declare readonly $inferSelect: T;

  protected abstract tableName: string;

  /** Columns that creates and updates may write. */
  protected abstract fillables: string[];

  /** Column that identifies a row. */
  protected primaryKey = 'id';

  private relationCache: Record<string, Relation<any>> | undefined;
  private byKeySql: string | undefined;

  constructor(protected readonly db: DatabaseConnection) {}

  // ---- relations ---------------------------------------------------------------------------

  /**
   * Links to other repositories, matching the `Rel` type parameter:
   * `return { posts: this.hasMany(PostRepository) }`.
   */
  protected relations(): RelationMap<Rel> {
    return {} as RelationMap<Rel>;
  }

  private relate(kind: Relation<any>['kind'], target: RelationTarget<any>, keys: PivotKeys): Relation<any> {
    return new Relation(kind, () => this[META](), target, keys);
  }

  /** One row of `target` points at this row (`users` → `profiles.user_id`). */
  protected hasOne<R>(target: RelationTarget<R>, keys: RelationKeys = {}): Relation<R | null> {
    return this.relate('hasOne', target, keys);
  }

  /** Many rows of `target` point at this row (`users` → `posts.user_id`). */
  protected hasMany<R>(target: RelationTarget<R>, keys: RelationKeys = {}): Relation<R[]> {
    return this.relate('hasMany', target, keys);
  }

  /** This row points at one row of `target` (`posts.user_id` → `users`). */
  protected belongsTo<R>(target: RelationTarget<R>, keys: RelationKeys = {}): Relation<R | null> {
    return this.relate('belongsTo', target, keys);
  }

  /** Linked through a pivot table (`users` ↔ `role_user` ↔ `roles`). */
  protected belongsToMany<R>(target: RelationTarget<R>, keys: PivotKeys = {}): Relation<R[]> {
    return this.relate('belongsToMany', target, keys);
  }

  /** @internal */
  [META](): RepositoryMeta {
    return { db: this.db, table: this.tableName, primaryKey: this.primaryKey, relations: this.links() };
  }

  private readonly links = () => (this.relationCache ??= this.relations() as Record<string, Relation<any>>);

  private pivotOf(name: string): Relation<any>['pivot'] {
    return this.newQuery().relation(name).pivot;
  }

  /** Links row `id` to `ids` through a pivot table. `extra` fills other pivot columns. */
  async connect(relation: keyof Rel & string, id: Id, ids: readonly Id[], extra: Record<string, unknown> = {}): Promise<void> {
    const pivot = this.pivotOf(relation);
    const rows = ids.map((related) => Object.entries({ ...extra, [pivot.ownerColumn]: id, [pivot.relatedColumn]: related }));
    await insertRows(this.db, pivot.table, rows, () => '');
  }

  /** Unlinks row `id` from `ids`, or from everything when `ids` is left out. */
  async disconnect(relation: keyof Rel & string, id: Id, ids?: readonly Id[]): Promise<BatchPayload> {
    const pivot = this.pivotOf(relation);
    const links = new SelectQuery(this.db, pivot.table);
    links.wheres.push({ [pivot.ownerColumn]: id, [pivot.relatedColumn]: ids && { in: ids } });
    const params = this.params();
    const text = `DELETE FROM ${qualifiedName(pivot.table)} WHERE ${links.whereSql(params)}`;
    return { count: await run<number>(this.db, text, params.values, Shape.Count) };
  }

  /** Makes `ids` the exact set linked to row `id`. */
  async set(relation: keyof Rel & string, id: Id, ids: readonly Id[]): Promise<{ connected: Id[]; disconnected: Id[] }> {
    const { table, ownerColumn, relatedColumn } = this.pivotOf(relation);
    return this.transaction(async () => {
      const links = new SelectQuery(this.db, table);
      links.columns = [relatedColumn];
      links.wheres.push({ [ownerColumn]: id });
      const current: Id[] = (await links.rows()).map((row) => row[relatedColumn]);
      const wanted = new Map(ids.map((value) => [String(value), value]));
      const disconnected = current.filter((value) => !wanted.has(String(value)));
      for (const value of current) wanted.delete(String(value));
      const connected = [...wanted.values()];
      if (disconnected.length) await this.disconnect(relation, id, disconnected);
      if (connected.length) await this.connect(relation, id, connected);
      return { connected, disconnected };
    });
  }

  // ---- reading -----------------------------------------------------------------------------

  /** Every row matching `where`. */
  async findMany<S extends Select<T, Rel> | undefined = undefined, I extends Include<Rel> | undefined = undefined>(
    args: FindManyArgs<T, Rel, S, I> = {},
  ): Promise<Array<Payload<T, Rel, S, I>>> {
    checkArgs('findMany', args, FIND_MANY);
    return this.queryFor(args).rows();
  }

  /** The first row matching `where`, or `null`. */
  async findFirst<S extends Select<T, Rel> | undefined = undefined, I extends Include<Rel> | undefined = undefined>(
    args: FindManyArgs<T, Rel, S, I> = {},
  ): Promise<Payload<T, Rel, S, I> | null> {
    checkArgs('findFirst', args, FIND_MANY);
    return this.queryFor(args).first();
  }

  async findFirstOrThrow<S extends Select<T, Rel> | undefined = undefined, I extends Include<Rel> | undefined = undefined>(
    args: FindManyArgs<T, Rel, S, I> = {},
  ): Promise<Payload<T, Rel, S, I>> {
    return this.found(await this.findFirst(args));
  }

  /** The row identified by `where`, or `null`. Throws when `where` has no condition. */
  async findUnique<S extends Select<T, Rel> | undefined = undefined, I extends Include<Rel> | undefined = undefined>(
    args: FindUniqueArgs<T, Rel, S, I>,
  ): Promise<Payload<T, Rel, S, I> | null> {
    checkArgs('findUnique', args, ['where', 'select', 'include']);
    const key = this.soleKey(args.where);
    if (key !== undefined && !args.select && !args.include) {
      this.byKeySql ??= `SELECT * FROM ${this.table()} WHERE ${identifier(this.primaryKey)} = $1 LIMIT 1`;
      return run(this.db, this.byKeySql, [key], Shape.First);
    }
    const query = this.queryFor(args);
    if (!query.whereSql(new Params())) throw new Error('WHERE conditions are required for findUnique');
    return query.first();
  }

  async findUniqueOrThrow<S extends Select<T, Rel> | undefined = undefined, I extends Include<Rel> | undefined = undefined>(
    args: FindUniqueArgs<T, Rel, S, I>,
  ): Promise<Payload<T, Rel, S, I>> {
    return this.found(await this.findUnique(args));
  }

  /** Reads a large result `size` rows at a time. Holds one connection until the loop ends. */
  stream<S extends Select<T, Rel> | undefined = undefined, I extends Include<Rel> | undefined = undefined>(
    args: FindManyArgs<T, Rel, S, I> = {},
    size = 1000,
  ): AsyncGenerator<Payload<T, Rel, S, I>, void, undefined> {
    checkArgs('stream', args, FIND_MANY);
    return this.queryFor(args).stream(size);
  }

  /** How many rows match `where`. */
  async count(args: { where?: Where<T, Rel> } = {}): Promise<number> {
    checkArgs('count', args, ['where']);
    return (await this.aggregate({ ...args, _count: true }))._count;
  }

  /** Totals over matching rows: `aggregate({ _sum: { views: true }, _count: true })`. */
  async aggregate<A extends Aggregates<T>>(args: A & { where?: Where<T, Rel> }): Promise<AggregateResult<T, A>> {
    checkArgs('aggregate', args, ['where', '_count', ...Object.keys(AGGREGATES)]);
    const [row] = await this.aggregated(args, []);
    return row;
  }

  /** {@link aggregate} per distinct combination of the `by` columns. */
  async groupBy<K extends keyof T & string, A extends Aggregates<T>>(
    args: A & { by: K | readonly K[]; where?: Where<T, Rel>; orderBy?: OrderBy<Pick<T, K>>; take?: number; skip?: number },
  ): Promise<Array<Pick<T, K> & AggregateResult<T, A>>> {
    checkArgs('groupBy', args, ['by', 'where', 'orderBy', 'take', 'skip', '_count', ...Object.keys(AGGREGATES)]);
    return this.aggregated(args, typeof args.by === 'string' ? [args.by] : (args.by as readonly K[]));
  }

  private async aggregated(args: Aggregates<T> & Record<string, any>, by: readonly string[]): Promise<any[]> {
    const query = this.newQuery();
    if (args.where) query.wheres.push(args.where);
    if (args.orderBy) applyOrder(query, args.orderBy);
    query.take = args.take;
    query.skip = args.skip;
    query.columns = [...by];
    query.groups = by.map((column) => () => identifier(column));
    const outputs: Array<[group: string, column: string, key: string]> = [];
    if (args._count) query.columns.push(() => 'count(*)::float8 AS _count');
    for (const [group, call] of Object.entries(AGGREGATES)) {
      for (const [column, wanted] of Object.entries((args[group] ?? {}) as object)) {
        if (!wanted) continue;
        const key = `a${outputs.push([group, column, ''])}`;
        outputs.at(-1)![2] = key;
        const cast = call === 'sum' || call === 'avg' ? '::float8' : '';
        query.columns.push(() => `${call}(${identifier(column)})${cast} AS ${key}`);
      }
    }
    if (!query.columns.length) throw new Error('Choose at least one of _count, _sum, _avg, _min, _max');
    const rows = await query.rows();
    if (!outputs.length) return rows;
    return rows.map((row) => {
      const result: Record<string, any> = Object.fromEntries(by.map((column) => [column, row[column]]));
      if (args._count) result._count = row._count;
      for (const [group, column, key] of outputs) (result[group] ??= {})[column] = row[key];
      return result;
    });
  }

  // ---- writing -----------------------------------------------------------------------------

  /** Inserts one row and returns it. */
  async create<S extends Select<T, Rel> | undefined = undefined, I extends Include<Rel> | undefined = undefined>(
    args: { data: Partial<T> } & Projection<S, I>,
  ): Promise<Payload<T, Rel, S, I>> {
    checkArgs('create', args, ['data', 'select', 'include']);
    const entries = this.writable(args.data);
    if (!entries.length) throw new Error('No valid fields to insert');
    const params = this.params();
    const values = entries.map(([, value]) => params.bind(value)).join(', ');
    const text = `INSERT INTO ${this.table()} (${identifierList(entries.map(([key]) => key))}) VALUES (${values})`;
    return (await this.returning(text, params, args))[0];
  }

  /**
   * Inserts many rows atomically. A column missing from a row gets its default. `skipDuplicates`
   * leaves out rows that collide with a unique index.
   */
  async createMany(args: { data: ReadonlyArray<Partial<T>>; skipDuplicates?: boolean }): Promise<BatchPayload> {
    checkArgs('createMany', args, ['data', 'skipDuplicates']);
    return { count: (await this.insertAll(args, '')).rowCount };
  }

  /** {@link createMany}, returning the new rows in order. */
  async createManyAndReturn(args: { data: ReadonlyArray<Partial<T>>; skipDuplicates?: boolean }): Promise<T[]> {
    checkArgs('createManyAndReturn', args, ['data', 'skipDuplicates']);
    return (await this.insertAll(args, ' RETURNING *')).rows;
  }

  private insertAll(args: { data: ReadonlyArray<Partial<T>>; skipDuplicates?: boolean }, returning: string) {
    const tail = (args.skipDuplicates ? ' ON CONFLICT DO NOTHING' : '') + returning;
    return insertRows(this.db, this.tableName, args.data.map((row) => this.writable(row)), () => tail);
  }

  /**
   * Updates one row and returns it. Throws {@link RecordNotFoundError} when nothing matches, and a
   * `DatabaseError` when `where` matches several rows.
   */
  async update<S extends Select<T, Rel> | undefined = undefined, I extends Include<Rel> | undefined = undefined>(
    args: { where: Where<T, Rel>; data: UpdateData<T> } & Projection<S, I>,
  ): Promise<Payload<T, Rel, S, I>> {
    checkArgs('update', args, ['where', 'data', 'select', 'include']);
    const params = this.params();
    const set = assignmentsSql(this.changes(args.data), params);
    const text = `UPDATE ${this.table()} SET ${set} WHERE ${this.oneRow(args.where, params, 'update')}`;
    return this.found((await this.returning(text, params, args))[0]);
  }

  /** Updates every row matching `where`. */
  async updateMany(args: { where: Where<T, Rel>; data: UpdateData<T> }): Promise<BatchPayload> {
    checkArgs('updateMany', args, ['where', 'data']);
    const { text, params } = this.updateAll(args);
    return { count: await run<number>(this.db, text, params.values, Shape.Count) };
  }

  /** {@link updateMany}, returning the updated rows. */
  async updateManyAndReturn(args: { where: Where<T, Rel>; data: UpdateData<T> }): Promise<T[]> {
    checkArgs('updateManyAndReturn', args, ['where', 'data']);
    const { text, params } = this.updateAll(args);
    return run<T[]>(this.db, `${text} RETURNING *`, params.values, Shape.Rows);
  }

  private updateAll({ where, data }: { where: Where<T, Rel>; data: UpdateData<T> }): { text: string; params: Params } {
    const params = this.params();
    const set = assignmentsSql(this.changes(data), params);
    return { text: `UPDATE ${this.table()} SET ${set} WHERE ${this.filter(where, params, 'update')}`, params };
  }

  /**
   * Inserts `create`, or applies `update` to the row that already has the values in `where`.
   * `where` must be plain equality on columns with a unique index.
   */
  async upsert<S extends Select<T, Rel> | undefined = undefined, I extends Include<Rel> | undefined = undefined>(
    args: { where: Partial<T>; create: Partial<T>; update: UpdateData<T> } & Projection<S, I>,
  ): Promise<Payload<T, Rel, S, I>> {
    checkArgs('upsert', args, ['where', 'create', 'update', 'select', 'include']);
    const target = Object.entries(args.where ?? {}).filter(([, value]) => value !== undefined);
    const scalar = (value: unknown) => value instanceof Date || (value !== null && typeof value !== 'object');
    if (!target.length || !target.every(([, value]) => scalar(value))) throw new Error('upsert where must be column equality');
    const row = Object.entries({ ...Object.fromEntries(target), ...Object.fromEntries(this.writable(args.create)) });
    const params = this.params();
    const values = row.map(([, value]) => params.bind(value)).join(', ');
    const key = identifier(target[0]![0]);
    const changes = this.changes(args.update);
    // Setting the key to itself changes nothing but still returns the existing row.
    const set = changes.length ? assignmentsSql(changes, params) : `${key} = EXCLUDED.${key}`;
    const text =
      `INSERT INTO ${this.table()} (${identifierList(row.map(([column]) => column))}) VALUES (${values})` +
      ` ON CONFLICT (${identifierList(target.map(([column]) => column))}) DO UPDATE SET ${set}`;
    return (await this.returning(text, params, args))[0];
  }

  /** Deletes one row and returns it. Fails like {@link update}. */
  async delete<S extends Select<T, Rel> | undefined = undefined>(args: {
    where: Where<T, Rel>;
    select?: S;
  }): Promise<Payload<T, Rel, S, undefined>> {
    checkArgs('delete', args, ['where', 'select']);
    const params = this.params();
    const text = `DELETE FROM ${this.table()} WHERE ${this.oneRow(args.where, params, 'delete')}`;
    return this.found((await this.returning(text, params, args))[0]);
  }

  /** Deletes every row matching `where`. */
  async deleteMany(args: { where: Where<T, Rel> }): Promise<BatchPayload> {
    checkArgs('deleteMany', args, ['where']);
    const params = this.params();
    const text = `DELETE FROM ${this.table()} WHERE ${this.filter(args.where, params, 'delete')}`;
    return { count: await run<number>(this.db, text, params.values, Shape.Count) };
  }

  // ---- raw SQL -----------------------------------------------------------------------------

  protected executeQuery(text: string, values: any[]): Promise<any> {
    return run(this.db, text, values, Shape.Result);
  }

  /** Run `sql` and return its rows. Placeholders are `$1`, `$2`, … */
  async query<R = any>(sql: string, params: any[] = []): Promise<R[]> {
    return (await this.executeQuery(sql, params)).rows as R[];
  }

  /** First row from {@link query}, or `null`. */
  async queryOne<R = any>(sql: string, params: any[] = []): Promise<R | null> {
    return ((await this.executeQuery(sql, params)).rows[0] as R | undefined) ?? null;
  }

  /** Run `sql` and return the driver row count plus rows. */
  async execute(sql: string, params: any[] = []): Promise<{ rowCount: number; rows: any[] }> {
    const result = await this.executeQuery(sql, params);
    return { rowCount: result.rowCount ?? 0, rows: result.rows ?? [] };
  }

  /** `SELECT * FROM name(...)`. `name` may be schema-qualified. */
  async call<R = any>(name: string, params: any[] = [], casts?: string[]): Promise<R[]> {
    const result = await this.executeQuery(
      `SELECT * FROM ${qualifiedName(name)}(${functionArgs(params.length, casts)})`,
      params,
    );
    return result.rows as R[];
  }

  /** `CALL name(...)`. `name` may be schema-qualified. */
  async callProcedure(
    name: string,
    params: any[] = [],
    casts?: string[],
  ): Promise<{ rowCount: number; rows: any[] }> {
    const result = await this.executeQuery(
      `CALL ${qualifiedName(name)}(${functionArgs(params.length, casts)})`,
      params,
    );
    return { rowCount: result.rowCount ?? 0, rows: result.rows ?? [] };
  }

  /**
   * Run `callback` on one connection. Every repository on the same database joins in.
   * A call made while a transaction is already open uses a savepoint.
   */
  async transaction<R>(callback: (client: DatabasePoolClient) => Promise<R>, options?: TransactionOptions): Promise<R> {
    return transaction(this.db, callback, options);
  }

  // ---- plumbing ----------------------------------------------------------------------------

  private table(): string {
    return qualifiedName(this.tableName);
  }

  private params(): Params {
    return new Params(nativePool(this.db) !== undefined);
  }

  private newQuery(): SelectQuery {
    return new SelectQuery(this.db, this.tableName, this.links);
  }

  private queryFor(args: object): SelectQuery {
    const query = this.newQuery();
    applyArgs(query, args);
    return query;
  }

  /** Runs a write with the `RETURNING` that `select` and `include` ask for. */
  private async returning(text: string, params: Params, projection: Projection<any, any>): Promise<any[]> {
    if (!projection.select && !projection.include) return run<any[]>(this.db, `${text} RETURNING *`, params.values, Shape.Rows);
    const query = this.newQuery();
    applyProjection(query, projection);
    return query.afterWrite((columns) => run<any[]>(this.db, `${text} RETURNING ${columns}`, params.values, Shape.Rows));
  }

  /** Defined, fillable entries of `data`, ready to bind. */
  private writable(data: object): Array<[string, unknown]> {
    const entries: Array<[string, unknown]> = [];
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined && this.fillables.includes(key)) entries.push([key, writeValue(this.db, value)]);
    }
    return entries;
  }

  private changes(data: object): Array<[string, unknown]> {
    const changes: Array<[string, unknown]> = [];
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined || !this.fillables.includes(key)) continue;
      changes.push([key, writeValue(this.db, updateValue(this.tableName, key, value))]);
    }
    return changes;
  }

  private filter(where: object | undefined, params: Params, action: string): string {
    const query = this.newQuery();
    if (where) query.wheres.push(where);
    const text = query.whereSql(params);
    if (!text) throw new Error(`WHERE conditions are required for ${action}`);
    return text;
  }

  /** The value when `where` is exactly the primary key, which identifies one row by definition. */
  private soleKey(where: object | undefined): string | number | undefined {
    const keys = Object.keys(where ?? {});
    const value = keys.length === 1 && keys[0] === this.primaryKey ? (where as Record<string, unknown>)[keys[0]] : undefined;
    return typeof value === 'string' || typeof value === 'number' ? value : undefined;
  }

  private oneRow(where: object, params: Params, action: string): string {
    const key = identifier(this.primaryKey);
    const value = this.soleKey(where);
    if (value !== undefined) return `${key} = ${params.bind(value)}`;
    // PostgreSQL rejects a scalar subquery that yields two rows, so nothing changes if `where` is ambiguous.
    return `${key} = (SELECT ${key} FROM ${this.table()} WHERE ${this.filter(where, params, action)} LIMIT 2)`;
  }

  private found<R>(row: R | null | undefined): R {
    if (row == null) throw new RecordNotFoundError(this.tableName);
    return row;
  }
}
