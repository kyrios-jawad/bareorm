import type { DatabaseConnection } from '../core/connection.js';
import { SelectQuery } from '../core/select.js';
import { baseName, columnOf, Expression, inListSql, type Params, tableSql } from '../core/sql.js';

/** Any repository whose rows are `T`. */
export interface RepositoryOf<T> {
  /** Type only. */
  readonly $inferSelect: T;
}
export type RepositoryClass<T> = new (db: any) => RepositoryOf<T>;

/**
 * The other side of a relation: a repository class, an instance, or a function returning either.
 * Use an instance when its constructor needs more than the database.
 */
export type RelationTarget<T> = RepositoryClass<T> | RepositoryOf<T> | (() => RepositoryClass<T> | RepositoryOf<T>);

export const META = Symbol('bareorm.meta');

/** What relations and joins need to know about a repository. */
export interface RepositoryMeta {
  db: DatabaseConnection;
  table: string;
  primaryKey: string;
  relations: Record<string, Relation<any>>;
}

/** `db` may be left out when only names are needed. */
export function metaOf(target: RelationTarget<any>, db?: DatabaseConnection): RepositoryMeta {
  let value: any = target;
  if (typeof value === 'function' && !value.prototype?.[META]) value = value();
  if (typeof value === 'function') value = new value(db);
  if (typeof value?.[META] !== 'function') throw new Error('Expected a BaseRepository class or instance');
  return value[META]();
}

export type RelationKind = 'hasOne' | 'hasMany' | 'belongsTo' | 'belongsToMany';

export interface RelationKeys {
  /** Column holding the reference. For `belongsToMany`, the pivot column pointing at this repository. */
  foreignKey?: string;
  /** Column it refers to on this repository (`hasOne`, `hasMany`, `belongsToMany`). Default: the primary key. */
  localKey?: string;
  /** Column it refers to on the other repository (`belongsTo`, `belongsToMany`). Default: its primary key. */
  ownerKey?: string;
}

export interface PivotKeys extends RelationKeys {
  /** Pivot table. Default: both singular table names, alphabetically (`role_user`). */
  table?: string;
  /** Pivot column pointing at the other repository. */
  relatedKey?: string;
  /** Extra pivot columns to load, returned as `pivot_<column>`. */
  withPivot?: readonly string[];
}

/** `users` → `user`, `categories` → `category`. Pass keys explicitly for anything irregular. */
function singular(table: string): string {
  const name = baseName(table);
  if (/ies$/i.test(name)) return `${name.slice(0, -3)}y`;
  if (/(ss|x|z|ch|sh|us)es$/i.test(name)) return name.slice(0, -2);
  return /[^s]s$/i.test(name) ? name.slice(0, -1) : name;
}

const PIVOT_KEY = '__pivot_key';

type Row = Record<string, any>;

export interface JoinStep {
  table: string;
  as: string;
  on: string;
}

/** A link between two repositories. Create one with `this.hasMany(...)` and friends. */
export class Relation<R> {
  /** Type only: what loading the relation puts on a row. */
  declare readonly $result: R;
  private meta: RepositoryMeta | undefined;

  constructor(
    readonly kind: RelationKind,
    private readonly owner: () => RepositoryMeta,
    readonly target: RelationTarget<any>,
    private readonly keys: PivotKeys,
  ) {}

  get related(): RepositoryMeta {
    return (this.meta ??= metaOf(this.target, this.owner().db));
  }

  /** The column on this repository's own rows. */
  get localKey(): string {
    if (this.kind !== 'belongsTo') return this.keys.localKey ?? this.owner().primaryKey;
    return this.keys.foreignKey ?? `${singular(this.related.table)}_${this.related.primaryKey}`;
  }

  /** The column on the other repository's rows. */
  get relatedKey(): string {
    if (this.kind === 'belongsTo' || this.kind === 'belongsToMany') return this.keys.ownerKey ?? this.related.primaryKey;
    return this.foreignKey;
  }

  private get foreignKey(): string {
    const owner = this.owner();
    return this.keys.foreignKey ?? `${singular(owner.table)}_${owner.primaryKey}`;
  }

  get pivot(): { table: string; ownerColumn: string; relatedColumn: string; extra: readonly string[] } {
    if (this.kind !== 'belongsToMany') throw new Error('Only belongsToMany relations have a pivot table');
    const owner = singular(this.owner().table);
    const related = singular(this.related.table);
    return {
      table: this.keys.table ?? [owner, related].sort().join('_'),
      ownerColumn: this.foreignKey,
      relatedColumn: this.keys.relatedKey ?? `${related}_${this.related.primaryKey}`,
      extra: this.keys.withPivot ?? [],
    };
  }

  /** Joins that lead from `from` to the related table, which is known as `as`. */
  steps(from: string, as: string): JoinStep[] {
    const equal = (a: string, x: string, b: string, y: string) => `${columnOf(a, x)} = ${columnOf(b, y)}`;
    const { table } = this.related;
    if (this.kind !== 'belongsToMany') return [{ table, as, on: equal(as, this.relatedKey, from, this.localKey) }];
    const pivot = this.pivot;
    const via = as === baseName(table) ? baseName(pivot.table) : `${as}_pivot`;
    return [
      { table: pivot.table, as: via, on: equal(via, pivot.ownerColumn, from, this.localKey) },
      { table, as, on: equal(as, this.relatedKey, via, pivot.relatedColumn) },
    ];
  }

  private query(): SelectQuery {
    const { db, table } = this.related;
    return new SelectQuery(db, table, () => this.related.relations);
  }

  /** `SELECT <what> …` over the related rows of the current outer row. `negate` keeps rows that do not match. */
  subquery(what: string, from: string, name: string, params: Params, where?: object, negate = false): string {
    // A table related to itself needs a second name.
    const table = baseName(this.related.table);
    const as = table === from ? name : table;
    const [first, second] = this.steps(from, as) as [JoinStep, JoinStep?];
    const query = this.query().as(as);
    let sql = `SELECT ${what} FROM ${tableSql(first.table, first.as)}`;
    if (second) sql += ` JOIN ${tableSql(second.table, second.as)} ON ${second.on}`;
    sql += ` WHERE ${first.on}`;
    if (where) query.wheres.push(where);
    const extra = query.whereSql(params, true);
    // "Every row matches" holds when nothing asked for can fail.
    if (negate) return `${sql} AND ${extra ? `(${extra}) IS NOT TRUE` : 'FALSE'}`;
    return extra ? `${sql} AND (${extra})` : sql;
  }

  /** Loads the relation for `rows` with one query and attaches it under `name`. */
  async load(rows: Row[], name: string, configure?: (query: SelectQuery) => void): Promise<void> {
    if (rows.length === 0) return;
    const { localKey, kind, relatedKey } = this;
    const many = kind === 'hasMany' || kind === 'belongsToMany';
    const keys = new Map<string, unknown>();
    for (const row of rows) if (row[localKey] != null) keys.set(String(row[localKey]), row[localKey]);
    if (keys.size === 0) {
      for (const row of rows) row[name] = many ? [] : null;
      return;
    }

    const query = this.query();
    configure?.(query);
    let groupKey = relatedKey;
    let hideKey: boolean;
    let partition: string;
    if (kind === 'belongsToMany') {
      const pivot = this.pivot;
      const via = baseName(pivot.table);
      const table = baseName(this.related.table);
      const on = `${columnOf(via, pivot.relatedColumn)} = ${columnOf(table, relatedKey)}`;
      query.joinSteps('JOIN', [{ table: pivot.table, as: via, on }]);
      partition = columnOf(via, pivot.ownerColumn);
      query.wheres.push(new InList(partition, [...keys.values()]));
      // Last, so removing it afterwards keeps rows fast.
      query.extras.push(...pivot.extra.map((c) => `${via}.${c} as pivot_${c}`), `${via}.${pivot.ownerColumn} as ${PIVOT_KEY}`);
      groupKey = PIVOT_KEY;
      hideKey = true;
    } else {
      partition = columnOf(baseName(this.related.table), relatedKey);
      query.wheres.push(new InList(partition, [...keys.values()]));
      hideKey = query.ensure(relatedKey);
    }
    const limited = query.take !== undefined || query.skip !== undefined;
    const related: Row[] = limited ? await query.rowsPerParent(partition) : await query.rows();

    const groups = new Map<string, Row[]>();
    for (const row of related) {
      const key = String(row[groupKey]);
      if (hideKey) delete row[groupKey];
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    for (const row of rows) {
      const group = groups.get(String(row[localKey]));
      row[name] = many ? (group ?? []) : (group?.[0] ?? null);
    }
  }
}

class InList extends Expression {
  constructor(
    private readonly column: string,
    private readonly values: readonly unknown[],
  ) {
    super();
  }
  compile(params: Params): string {
    return inListSql(this.column, this.values, false, params);
  }
}

/**
 * How to join `target` to `from` when no condition is given: through the one relation that links
 * the two repositories, whichever side declares it.
 */
export function linkBetween(from: RepositoryMeta & { as: string }, target: RepositoryMeta & { as: string }): JoinStep[] {
  const own = Object.values(from.relations).filter((relation) => relation.related.table === target.table);
  if (own.length === 1) return own[0]!.steps(from.as, target.as);
  const back = Object.values(target.relations).filter((r) => r.kind !== 'belongsToMany' && r.related.table === from.table);
  if (own.length === 0 && back.length === 1) {
    const { localKey, relatedKey } = back[0]!;
    return [{ table: target.table, as: target.as, on: `${columnOf(target.as, localKey)} = ${columnOf(from.as, relatedKey)}` }];
  }
  const problem = own.length + back.length === 0 ? 'No relation links' : 'Several relations link';
  throw new Error(`${problem} "${from.table}" and "${target.table}"; pass the join condition`);
}
