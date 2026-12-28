import { Shape } from '../driver/query.js';
import type { JoinStep, Relation } from '../repository/relations.js';
import type { DatabaseConnection, DatabasePoolClient } from './connection.js';
import { activeClient, nativePool, run } from './execute.js';
import { filterSql } from './filter.js';
import { baseName, columnOf, Expression, identifier, identifierList, paginationSql, Params, tableSql } from './sql.js';

type Compile = (params: Params) => string;
const ROW_NUMBER = '__row';
let cursors = 0;

export interface Join {
  type: string;
  table: string;
  as: string;
  on: Compile | null;
}

/** The SELECT both public APIs build. Internal: see `BaseRepository` and `db.select()`. */
export class SelectQuery {
  alias: string | undefined;
  columns: Array<string | Compile> = [];
  extras: Array<string | Compile> = [];
  distinct = false;
  joins: Join[] = [];
  wheres: Array<object | Expression> = [];
  groups: Compile[] = [];
  havings: Compile[] = [];
  orders: Compile[] = [];
  take: number | undefined;
  skip: number | undefined;
  lock = '';
  private readonly eager: Array<{ name: string; configure: ((query: SelectQuery) => void) | undefined }> = [];

  constructor(
    readonly db: DatabaseConnection,
    readonly table: string,
    readonly relations: () => Record<string, Relation<any>> = () => ({}),
  ) {}

  /** The name this query's own columns go by. */
  get ref(): string {
    return this.alias ?? baseName(this.table);
  }

  as(alias: string): this {
    identifier(alias);
    this.alias = alias === baseName(this.table) ? undefined : alias;
    return this;
  }

  /** `name`, qualified once another table is involved; or `table.name as alias`. */
  private column(name: string): string {
    const [source, alias] = name.split(' as ') as [string, string?];
    const dot = source.indexOf('.');
    const sql =
      dot >= 0
        ? columnOf(source.slice(0, dot), source.slice(dot + 1))
        : this.joins.length
          ? columnOf(this.ref, source)
          : identifier(source);
    return alias ? `${sql} AS ${identifier(alias)}` : sql;
  }

  relation(name: string): Relation<any> {
    const relations = this.relations();
    if (!Object.hasOwn(relations, name)) throw new Error(`"${this.table}" has no relation "${name}"`);
    return relations[name]!;
  }

  include(name: string, configure?: (query: SelectQuery) => void): void {
    this.relation(name);
    this.eager.push({ name, configure });
  }

  countRelations(names: readonly string[]): void {
    if (!names.length) return;
    this.extras.push(
      (params) =>
        `json_build_object(${names
          .map((name) => `'${identifier(name).replace(/"/g, '')}', (${this.relation(name).subquery('count(*)', this.ref, name, params)})`)
          .join(', ')}) AS _count`,
    );
  }

  joinSteps(type: string, steps: readonly JoinStep[]): void {
    for (const { table, as, on } of steps) this.joins.push({ type, table, as, on: () => on });
  }

  /** Selects `name` if it is not already; true when it had to be added. */
  ensure(name: string): boolean {
    if (!this.columns.length || this.columns.includes(name)) return false;
    this.columns.push(name);
    return true;
  }

  whereSql(params: Params, qualify = this.joins.length > 0): string {
    const out: string[] = [];
    for (const where of this.wheres) {
      const sql =
        where instanceof Expression
          ? where.compile(params)
          : filterSql(where, { ref: qualify ? this.ref : undefined, from: this.ref, relations: this.relations() }, params);
      if (sql) out.push(this.wheres.length > 1 ? `(${sql})` : sql);
    }
    return out.join(' AND ');
  }

  private get target(): string {
    return tableSql(this.table, this.ref);
  }

  body(params: Params): string {
    let sql = ` FROM ${this.target}`;
    for (const { type, table, as, on } of this.joins) sql += ` ${type} ${tableSql(table, as)}${on ? ` ON ${on(params)}` : ''}`;
    const where = this.whereSql(params);
    if (where) sql += ` WHERE ${where}`;
    if (this.groups.length) sql += ` GROUP BY ${this.groups.map((group) => group(params)).join(', ')}`;
    if (this.havings.length) sql += ` HAVING ${this.havings.map((having) => having(params)).join(' AND ')}`;
    return sql;
  }

  private select(params: Params, extra?: string): string {
    const one = (column: string | Compile) => (typeof column === 'string' ? this.column(column) : column(params));
    const columns = this.columns.length
      ? this.columns.map(one)
      : [this.joins.length || this.extras.length || extra ? `${identifier(this.ref)}.*` : '*'];
    for (const column of this.extras) columns.push(one(column));
    if (extra) columns.push(extra);
    return `SELECT ${this.distinct ? 'DISTINCT ' : ''}${columns.join(', ')}`;
  }

  private orderBySql(params: Params): string {
    return this.orders.length ? ` ORDER BY ${this.orders.map((order) => order(params)).join(', ')}` : '';
  }

  compile(params: Params, take = this.take): string {
    const head = this.select(params) + this.body(params) + this.orderBySql(params);
    return head + paginationSql(take, this.skip, params) + this.lock;
  }

  /** Like {@link compile}, but `take` and `skip` apply to each distinct value of `partition`. */
  private compilePerParent(params: Params, partition: string): string {
    const number = `row_number() OVER (PARTITION BY ${partition}${this.orderBySql(params)}) AS ${ROW_NUMBER}`;
    const inner = this.select(params, number) + this.body(params);
    const from = this.skip ?? 0;
    const bounds = [`${ROW_NUMBER} > ${params.bind(from)}`];
    if (this.take !== undefined) bounds.push(`${ROW_NUMBER} <= ${params.bind(from + this.take)}`);
    return `SELECT * FROM (${inner}) AS numbered WHERE ${bounds.join(' AND ')} ORDER BY ${ROW_NUMBER}`;
  }

  params(): Params {
    return new Params(nativePool(this.db) !== undefined);
  }

  /** Columns relations need that were not selected; they are removed again after loading. */
  private hide(): string[] {
    return this.eager.map(({ name }) => this.relation(name).localKey).filter((key) => this.ensure(key));
  }

  private async load(rows: any[], hidden: readonly string[]): Promise<any[]> {
    await Promise.all(this.eager.map(({ name, configure }) => this.relation(name).load(rows, name, configure)));
    for (const key of hidden) for (const row of rows) delete row[key];
    return rows;
  }

  rows(): Promise<any[]> {
    try {
      const hidden = this.hide();
      const params = this.params();
      const rows = run<any[]>(this.db, this.compile(params), params.values, Shape.Rows);
      return this.eager.length ? rows.then((found) => this.load(found, hidden)) : rows;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  first(): Promise<any | null> {
    try {
      const hidden = this.hide();
      const params = this.params();
      const row = run<any>(this.db, this.compile(params, 1), params.values, Shape.First);
      return this.eager.length ? row.then(async (found) => (found ? (await this.load([found], hidden))[0] : null)) : row;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /** Loads relations onto the rows of a write, which `write` runs with this query's columns. */
  async afterWrite(write: (columns: string) => Promise<any[]>): Promise<any[]> {
    if (this.extras.length) throw new Error('_count is not available on writes');
    const hidden = this.hide();
    return this.load(await write(this.columns.length ? identifierList(this.columns as string[]) : '*'), hidden);
  }

  async rowsPerParent(partition: string): Promise<any[]> {
    for (const limit of [this.take, this.skip]) {
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) throw new Error('Invalid limit');
    }
    const hidden = this.hide();
    const params = this.params();
    const rows = await run<any[]>(this.db, this.compilePerParent(params, partition), params.values, Shape.Rows);
    for (const row of rows) delete row[ROW_NUMBER];
    return this.load(rows, hidden);
  }

  /** Reads through a server-side cursor on one connection, `size` rows at a time. */
  async *stream(size: number): AsyncGenerator<any, void, undefined> {
    if (!Number.isInteger(size) || size < 1) throw new Error('Invalid batch size');
    const hidden = this.hide();
    const params = this.params();
    const sql = this.compile(params);
    const outer = activeClient(this.db);
    const client: DatabasePoolClient = outer ?? (await this.db.pool.connect());
    const name = `bareorm_cursor_${++cursors}`;
    const exec = (text: string, values: unknown[] = []) => run<any[]>(this.db, text, values, Shape.Rows, client);
    let open = false;
    try {
      if (!outer) await exec('BEGIN');
      await exec(`DECLARE ${name} NO SCROLL CURSOR FOR ${sql}`, params.values);
      open = true;
      for (;;) {
        const rows = await exec(`FETCH ${size} FROM ${name}`);
        await this.load(rows, hidden);
        yield* rows;
        if (rows.length < size) break;
      }
    } finally {
      // Only reads happened here, so ending with ROLLBACK is right however the loop stopped.
      if (outer) {
        if (open) await exec(`CLOSE ${name}`).catch(() => undefined);
      } else {
        await exec('ROLLBACK').catch(() => undefined);
        client.release();
      }
    }
  }
}
