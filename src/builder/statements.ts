import type { DatabaseConnection } from '../core/connection.js';
import { nativePool, run, writeValue } from '../core/execute.js';
import { insertRows } from '../core/insert.js';
import { SelectQuery } from '../core/select.js';
import { assignmentsSql, type Compilable, type Expression, identifier, identifierList, Params, tableSql } from '../core/sql.js';
import { Shape } from '../driver/query.js';
import { linkBetween } from '../repository/relations.js';
import type { Condition } from './operators.js';
import { Column, resolveTable, type TableSource, type TableTarget } from './table.js';

export type Selection = Record<string, Expression<any>>;

/** Rows a selection produces. Columns of a table in `Nullable` may be missing after an outer join. */
export type SelectionRow<S, Nullable = never> = {
  [K in keyof S]: S[K] extends Column<infer V, infer Row>
    ? [Row] extends [Nullable]
      ? V | null
      : V
    : S[K] extends Expression<infer V>
      ? V
      : never;
};
type ResultRow<T, S, Nullable = never> = S extends Selection ? SelectionRow<S, Nullable> : T;

/** Rows affected by a write that returns none. */
export interface WriteResult {
  rowCount: number;
}

const selectionSql = (selection: Selection) =>
  Object.entries(selection).map(([key, value]) => (params: Params) => {
    const text = value.compile(params);
    return value instanceof Column && value.name === key ? text : `${text} AS ${identifier(key)}`;
  });

const entriesOf = (row: object) => Object.entries(row).filter(([, value]) => value !== undefined);

/** A statement that runs when awaited. Each `await` runs it again. */
abstract class Statement<R> implements PromiseLike<R> {
  constructor(protected readonly db: DatabaseConnection) {}

  /** Runs the statement. `await` does this for you. */
  abstract execute(): Promise<R>;

  then<A = R, B = never>(
    resolve?: ((value: R) => A | PromiseLike<A>) | null,
    reject?: ((reason: any) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.execute().then(resolve, reject);
  }

  catch<B = never>(reject?: ((reason: any) => B | PromiseLike<B>) | null): Promise<R | B> {
    return this.execute().catch(reject);
  }

  finally(done?: (() => void) | null): Promise<R> {
    return this.execute().finally(done);
  }

  protected params(): Params {
    return new Params(nativePool(this.db) !== undefined);
  }
}

export class SelectBuilder<S extends Selection | undefined> {
  constructor(
    private readonly db: DatabaseConnection,
    private readonly selection: S,
    private readonly distinct: boolean,
  ) {}

  from<T>(target: TableTarget<T>): SelectStatement<T, S> {
    return new SelectStatement<T, S>(this.db, resolveTable(target, this.db), this.selection, this.distinct);
  }
}

/** `db.select(...).from(...)`. Without a selection, rows hold every column of the `from` table. */
export class SelectStatement<T, S extends Selection | undefined, Nullable = never>
  extends Statement<Array<ResultRow<T, S, Nullable>>>
  implements Compilable
{
  private readonly query: SelectQuery;

  constructor(
    db: DatabaseConnection,
    private readonly source: TableSource,
    selection: S,
    distinct: boolean,
  ) {
    super(db);
    this.query = new SelectQuery(db, source.table, () => source.relations).as(source.as);
    this.query.distinct = distinct;
    if (selection) this.query.columns = selectionSql(selection);
  }

  /**
   * Joins a table or repository. Leave out `on` to join two repositories through the relation
   * declared between them.
   */
  innerJoin<J>(target: TableTarget<J>, on?: Condition): this {
    return this.join('JOIN', target, on);
  }

  leftJoin<J>(target: TableTarget<J>, on?: Condition): SelectStatement<T, S, Nullable | J> {
    return this.join('LEFT JOIN', target, on);
  }

  rightJoin<J>(target: TableTarget<J>, on?: Condition): SelectStatement<T, S, Nullable | T> {
    return this.join('RIGHT JOIN', target, on);
  }

  fullJoin<J>(target: TableTarget<J>, on?: Condition): SelectStatement<T, S, Nullable | T | J> {
    return this.join('FULL JOIN', target, on);
  }

  crossJoin<J>(target: TableTarget<J>): this {
    const { table, as } = resolveTable(target, this.db);
    this.query.joins.push({ type: 'CROSS JOIN', table, as, on: null });
    return this;
  }

  private join(type: string, target: TableTarget<any>, on: Condition | undefined): any {
    const joined = resolveTable(target, this.db);
    if (on) this.query.joins.push({ type, table: joined.table, as: joined.as, on: (params) => on.compile(params) });
    else this.query.joinSteps(type, linkBetween(this.source, joined));
    return this;
  }

  /** Calling it again adds another condition. `undefined` adds none. */
  where(condition: Condition | undefined): this {
    if (condition) this.query.wheres.push(condition);
    return this;
  }

  groupBy(...values: Array<Expression<any>>): this {
    this.query.groups.push(...values.map((value) => (params: Params) => value.compile(params)));
    return this;
  }

  having(condition: Condition | undefined): this {
    if (condition) this.query.havings.push((params) => `(${condition.compile(params)})`);
    return this;
  }

  /** Columns, or `asc(column)` and `desc(column)`. */
  orderBy(...values: Array<Expression<any>>): this {
    this.query.orders.push(...values.map((value) => (params: Params) => value.compile(params)));
    return this;
  }

  limit(count: number): this {
    this.query.take = count;
    return this;
  }

  offset(count: number): this {
    this.query.skip = count;
    return this;
  }

  /** Locks the selected rows until the transaction ends. */
  for(strength: 'update' | 'share', options: { skipLocked?: boolean; noWait?: boolean } = {}): this {
    if (strength !== 'update' && strength !== 'share') throw new Error('Invalid lock strength');
    this.query.lock = ` FOR ${strength.toUpperCase()}${options.skipLocked ? ' SKIP LOCKED' : options.noWait ? ' NOWAIT' : ''}`;
    return this;
  }

  compile(params: Params): string {
    return this.query.compile(params);
  }

  toSQL(): { sql: string; params: unknown[] } {
    const params = this.params();
    return { sql: this.compile(params), params: params.values };
  }

  execute(): Promise<Array<ResultRow<T, S, Nullable>>> {
    return this.query.rows();
  }

  /** Reads a large result `size` rows at a time. Holds one connection until the loop ends. */
  iterator(size = 1000): AsyncGenerator<ResultRow<T, S, Nullable>, void, undefined> {
    return this.query.stream(size);
  }
}

/** Shared by writes: an optional `RETURNING`. */
abstract class WriteStatement<T, R> extends Statement<R> {
  protected output: '*' | Selection | undefined;

  constructor(
    db: DatabaseConnection,
    protected readonly source: TableSource,
  ) {
    super(db);
  }

  protected returnRows(selection: Selection | undefined): any {
    this.output = selection ?? '*';
    return this;
  }

  protected returningSql(params: Params): string {
    if (!this.output) return '';
    if (this.output === '*') return ' RETURNING *';
    return ` RETURNING ${selectionSql(this.output).map((column) => column(params)).join(', ')}`;
  }

  protected async send(text: string, params: Params): Promise<any> {
    if (this.output) return run(this.db, text, params.values, Shape.Rows);
    return { rowCount: await run<number>(this.db, text, params.values, Shape.Count) };
  }

  /** Refuses to touch the whole table by accident. */
  protected whereSql(condition: Condition | undefined, params: Params, action: string): string {
    if (!condition) throw new Error(`WHERE conditions are required for ${action}; use where(sql\`true\`) for every row`);
    return ` WHERE ${condition.compile(params)}`;
  }
  /** Type only. */
  declare readonly $row: T;
}

type Values<T> = { [K in keyof T]?: T[K] | Expression<any> };

export class InsertStatement<T, R = WriteResult> extends WriteStatement<T, R> {
  private rows: ReadonlyArray<Partial<T>> = [];
  private conflict: ((params: Params) => string) | undefined;

  /** One row or many, inserted atomically. A column a row leaves out gets its default. */
  values(rows: Partial<T> | ReadonlyArray<Partial<T>>): this {
    this.rows = Array.isArray(rows) ? rows : [rows as Partial<T>];
    return this;
  }

  onConflictDoNothing(options: { target?: Column | Column[] } = {}): this {
    const target = options.target ? ` ${conflictTarget(options.target)}` : '';
    this.conflict = () => ` ON CONFLICT${target} DO NOTHING`;
    return this;
  }

  /** `target` needs a unique index. Refer to the row that was rejected as sql`excluded.column`. */
  onConflictDoUpdate(options: { target: Column<any, T> | Array<Column<any, T>>; set: Values<T> }): this {
    const target = conflictTarget(options.target);
    const entries = entriesOf(options.set).map(([key, value]) => [key, writeValue(this.db, value)] as const);
    this.conflict = (params) => ` ON CONFLICT ${target} DO UPDATE SET ${assignmentsSql(entries, params)}`;
    return this;
  }

  returning(): InsertStatement<T, T[]>;
  returning<S extends Selection>(selection: S): InsertStatement<T, Array<SelectionRow<S>>>;
  returning(selection?: Selection): any {
    return this.returnRows(selection);
  }

  async execute(): Promise<R> {
    const tail = (params: Params) => (this.conflict?.(params) ?? '') + this.returningSql(params);
    const { rows, rowCount } = await insertRows(this.db, this.source.table, this.rows.map(entriesOf), tail);
    return (this.output ? rows : { rowCount }) as R;
  }
}

const conflictTarget = (target: Column | Column[]) => {
  const columns = Array.isArray(target) ? target : [target];
  if (!columns.length) throw new Error('At least one conflict column is required');
  return `(${identifierList(columns.map((column) => column.name))})`;
};

export class UpdateStatement<T, R = WriteResult> extends WriteStatement<T, R> {
  private changes: Array<readonly [string, unknown]> = [];
  private condition: Condition | undefined;

  /** Values may be SQL: `set({ views: sql`${posts.views} + 1` })`. */
  set(values: Values<T>): this {
    this.changes = entriesOf(values).map(([key, value]) => [key, writeValue(this.db, value)]);
    return this;
  }

  where(condition: Condition | undefined): this {
    this.condition = condition;
    return this;
  }

  returning(): UpdateStatement<T, T[]>;
  returning<S extends Selection>(selection: S): UpdateStatement<T, Array<SelectionRow<S>>>;
  returning(selection?: Selection): any {
    return this.returnRows(selection);
  }

  async execute(): Promise<R> {
    const params = this.params();
    const target = tableSql(this.source.table, this.source.as);
    const text = `UPDATE ${target} SET ${assignmentsSql(this.changes, params)}${this.whereSql(this.condition, params, 'update')}`;
    return this.send(text + this.returningSql(params), params);
  }
}

export class DeleteStatement<T, R = WriteResult> extends WriteStatement<T, R> {
  private condition: Condition | undefined;

  where(condition: Condition | undefined): this {
    this.condition = condition;
    return this;
  }

  returning(): DeleteStatement<T, T[]>;
  returning<S extends Selection>(selection: S): DeleteStatement<T, Array<SelectionRow<S>>>;
  returning(selection?: Selection): any {
    return this.returnRows(selection);
  }

  async execute(): Promise<R> {
    const params = this.params();
    const target = tableSql(this.source.table, this.source.as);
    const text = `DELETE FROM ${target}${this.whereSql(this.condition, params, 'delete')}`;
    return this.send(text + this.returningSql(params), params);
  }
}
