import type { NullsOrder, SortDirection } from '../core/sql.js';

// ---- filters -----------------------------------------------------------------------------

/** Comparisons on one column, AND'd together. */
export interface FieldFilter<V> {
  equals?: V | null;
  /** A value, `null`, or a nested filter to negate. */
  not?: V | null | FieldFilter<V>;
  in?: ReadonlyArray<NonNullable<V>>;
  notIn?: ReadonlyArray<NonNullable<V>>;
  lt?: V;
  lte?: V;
  gt?: V;
  gte?: V;
  contains?: string;
  startsWith?: string;
  endsWith?: string;
  /** Applies to `equals`, `contains`, `startsWith` and `endsWith`. */
  mode?: 'default' | 'insensitive';
  /** For array columns: the array holds this element. */
  has?: V extends ReadonlyArray<infer E> ? E : never;
}

/** The row type behind a relation: `Post[]` and `Post | null` both give `Post`. */
export type RelatedRow<R> = NonNullable<R> extends ReadonlyArray<infer Row> ? Row : NonNullable<R>;

type RelationFilter<R> =
  NonNullable<R> extends readonly unknown[]
    ? { some?: Where<RelatedRow<R>, any>; none?: Where<RelatedRow<R>, any>; every?: Where<RelatedRow<R>, any> }
    :
        | { is?: Where<RelatedRow<R>, any> | null; isNot?: Where<RelatedRow<R>, any> | null }
        | Where<RelatedRow<R>, any>
        | null;

type IsAny<T> = 0 extends 1 & T ? true : false;
/** Inside a relation filter the related repository's own relations are unknown, so any key is allowed. */
type RelationFilters<Rel> = IsAny<Rel> extends true ? Record<string, any> : { [K in keyof Rel]?: RelationFilter<Rel[K]> };

/** `undefined` entries are ignored; `null` matches NULL. */
export type Where<T, Rel = {}> = { [K in keyof T]?: T[K] | null | FieldFilter<T[K]> } & RelationFilters<Rel> & {
  AND?: Where<T, Rel> | ReadonlyArray<Where<T, Rel>>;
  OR?: ReadonlyArray<Where<T, Rel>>;
  NOT?: Where<T, Rel> | ReadonlyArray<Where<T, Rel>>;
};

// ---- reading -----------------------------------------------------------------------------

export type OrderBy<T> = { [K in keyof T]?: SortDirection | { sort: SortDirection; nulls?: NullsOrder } };

interface ListArgs<T, Rel> {
  where?: Where<T, Rel>;
  orderBy?: OrderBy<T> | ReadonlyArray<OrderBy<T>>;
  /** At most this many rows. Inside `include`, this many per parent. */
  take?: number;
  skip?: number;
}

type CountArg<Rel> = true | { select: { [K in keyof Rel]?: boolean } };

/** Options for a related list or row. Relations nested inside it are not type-checked. */
type RelationArgs<R> = ListArgs<RelatedRow<R>, any> & {
  select?: { [K in keyof RelatedRow<R>]?: boolean } & Record<string, unknown>;
  include?: Record<string, unknown>;
};

export type Include<Rel> = { [K in keyof Rel]?: boolean | RelationArgs<Rel[K]> } & { _count?: CountArg<Rel> };
export type Select<T, Rel> = { [K in keyof T]?: boolean } & Include<Rel>;

export interface Projection<S, I> {
  /** Only these columns and relations. */
  select?: S;
  /** Every column, plus these relations. */
  include?: I;
}

export type FindManyArgs<T, Rel, S, I> = ListArgs<T, Rel> & Projection<S, I>;
export type FindUniqueArgs<T, Rel, S, I> = { where: Where<T, Rel> } & Projection<S, I>;

type Wrap<Related, Row> = Related extends readonly unknown[] ? Row[] : null extends Related ? Row | null : Row;
type RelatedResult<R, A> = A extends { select: infer S }
  ? Wrap<R, { [K in keyof S as S[K] extends false ? never : K]: K extends keyof RelatedRow<R> ? RelatedRow<R>[K] : any }>
  : A extends { include: infer I }
    ? Wrap<R, RelatedRow<R> & { [K in keyof I as I[K] extends false ? never : K]: any }>
    : R;
type CountResult<Rel, A> = { [K in A extends { select: infer S } ? keyof S : keyof Rel]: number };
type Projected<T, Rel, P> = {
  [K in keyof P as P[K] extends false | undefined ? never : K]: K extends '_count'
    ? CountResult<Rel, P[K]>
    : K extends keyof Rel
      ? RelatedResult<Rel[K], P[K]>
      : K extends keyof T
        ? T[K]
        : never;
};

/** The row a query with this `select` and `include` returns. */
export type Payload<T, Rel, S, I> = [S] extends [undefined]
  ? [I] extends [undefined]
    ? T
    : T & Projected<T, Rel, I>
  : Projected<T, Rel, S>;

// ---- writing -----------------------------------------------------------------------------

type NumericUpdate = { increment: number } | { decrement: number } | { multiply: number } | { divide: number };

/** New values. Numbers also take `{ increment: 1 }` and similar, computed by the database. */
export type UpdateData<T> = {
  [K in keyof T]?: T[K] | { set: T[K] } | (NonNullable<T[K]> extends number | bigint | string ? NumericUpdate : never);
};

/** Result of a write that returns no rows. */
export interface BatchPayload {
  count: number;
}

// ---- aggregating -------------------------------------------------------------------------

type Flags<T> = { [K in keyof T]?: true };
export interface Aggregates<T> {
  _count?: true;
  _sum?: Flags<T>;
  _avg?: Flags<T>;
  _min?: Flags<T>;
  _max?: Flags<T>;
}

export type AggregateResult<T, A> = {
  [F in keyof A & keyof Aggregates<T>]: F extends '_count'
    ? number
    : { [K in keyof A[F]]: F extends '_sum' | '_avg' ? number | null : K extends keyof T ? T[K] | null : never };
};
