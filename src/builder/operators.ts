import {
  type Compilable,
  Expression,
  inListSql,
  isCompilable,
  type NullsOrder,
  orderSql,
  type Params,
  type SortDirection,
  sql,
} from '../core/sql.js';

export type Condition = Expression<boolean>;
type Operand<V> = NonNullable<V> | Expression<V> | Expression<NonNullable<V>>;

const compare =
  (operator: string) =>
  <V>(left: Expression<V>, right: Operand<V>): Condition => {
    if (right == null) throw new Error('Cannot compare with null or undefined; use isNull() or isNotNull()');
    return sql<boolean>`${left} ${sql.raw(operator)} ${right}`;
  };

export const eq = compare('=');
export const ne = compare('<>');
export const gt = compare('>');
export const gte = compare('>=');
export const lt = compare('<');
export const lte = compare('<=');

const match = (operator: string) => (column: Expression<any>, pattern: string): Condition =>
  sql<boolean>`${column} ${sql.raw(operator)} ${pattern}`;

export const like = match('LIKE');
export const notLike = match('NOT LIKE');
export const ilike = match('ILIKE');
export const notIlike = match('NOT ILIKE');

export const isNull = (value: Expression<any>): Condition => sql<boolean>`${value} IS NULL`;
export const isNotNull = (value: Expression<any>): Condition => sql<boolean>`${value} IS NOT NULL`;

export const between = <V>(value: Expression<V>, low: Operand<V>, high: Operand<V>): Condition =>
  sql<boolean>`${value} BETWEEN ${low} AND ${high}`;
export const notBetween = <V>(value: Expression<V>, low: Operand<V>, high: Operand<V>): Condition =>
  sql<boolean>`${value} NOT BETWEEN ${low} AND ${high}`;

class InArray extends Expression<boolean> {
  constructor(
    private readonly value: Expression<any>,
    private readonly items: readonly unknown[] | Compilable,
    private readonly negate: boolean,
  ) {
    super();
  }

  compile(params: Params): string {
    const value = this.value.compile(params);
    if (isCompilable(this.items)) return `${value} ${this.negate ? 'NOT IN' : 'IN'} (${this.items.compile(params)})`;
    return inListSql(value, this.items, this.negate, params);
  }
}

/** Matches any of `items`, which may be a query. An empty list matches nothing. */
export const inArray = <V>(value: Expression<V>, items: ReadonlyArray<NonNullable<V>> | Compilable): Condition =>
  new InArray(value, items, false);
export const notInArray = <V>(value: Expression<V>, items: ReadonlyArray<NonNullable<V>> | Compilable): Condition =>
  new InArray(value, items, true);

export const arrayContains = <V>(value: Expression<V>, items: Operand<V>): Condition => sql<boolean>`${value} @> ${items}`;
export const arrayContained = <V>(value: Expression<V>, items: Operand<V>): Condition => sql<boolean>`${value} <@ ${items}`;
export const arrayOverlaps = <V>(value: Expression<V>, items: Operand<V>): Condition => sql<boolean>`${value} && ${items}`;

export const exists = (query: Compilable): Condition => sql<boolean>`EXISTS (${query})`;
export const notExists = (query: Compilable): Condition => sql<boolean>`NOT EXISTS (${query})`;
export const not = (condition: Condition): Condition => sql<boolean>`NOT (${condition})`;

function combine(keyword: string, conditions: ReadonlyArray<Condition | undefined>): Condition | undefined {
  const given = conditions.filter((condition) => condition !== undefined);
  if (given.length < 2) return given[0];
  return given.slice(1).reduce((all, next) => sql<boolean>`${all} ${sql.raw(keyword)} (${next})`, sql<boolean>`(${given[0]})`);
}

/** Skips `undefined`, so optional filters can be written inline. `undefined` when nothing is left. */
export const and = (...conditions: Array<Condition | undefined>) => combine('AND', conditions);
export const or = (...conditions: Array<Condition | undefined>) => combine('OR', conditions);

class Order extends Expression {
  constructor(
    private readonly value: Expression<any>,
    private readonly direction: SortDirection,
    private readonly nulls?: NullsOrder,
  ) {
    super();
  }
  compile(params: Params): string {
    return orderSql(this.value.compile(params), this.direction, this.nulls);
  }
}

export const asc = (value: Expression<any>, nulls?: NullsOrder): Expression => new Order(value, 'asc', nulls);
export const desc = (value: Expression<any>, nulls?: NullsOrder): Expression => new Order(value, 'desc', nulls);

/** Rows, or rows where `value` is not null. Exact up to 2^53. */
export const count = (value?: Expression<any>): Expression<number> =>
  value ? sql<number>`count(${value})::float8` : sql<number>`count(*)::float8`;
export const countDistinct = (value: Expression<any>): Expression<number> => sql<number>`count(DISTINCT ${value})::float8`;
/** A string, so large totals and decimals stay exact. */
export const sum = (value: Expression<any>): Expression<string | null> => sql<string | null>`sum(${value})::text`;
export const avg = (value: Expression<any>): Expression<string | null> => sql<string | null>`avg(${value})::text`;
export const min = <V>(value: Expression<V>): Expression<V | null> => sql<V | null>`min(${value})`;
export const max = <V>(value: Expression<V>): Expression<V | null> => sql<V | null>`max(${value})`;
