import type { SelectQuery } from '../core/select.js';
import { columnOf, type NullsOrder, orderSql, type SortDirection } from '../core/sql.js';

const RELATION_ARGS = ['where', 'orderBy', 'take', 'skip', 'select', 'include'];
type Args = Record<string, any>;

/** Rejects unknown options, so a misspelt or missing `where` can never widen a query. */
export function checkArgs(method: string, args: object, allowed: readonly string[]): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw new Error(`${method}() has no option "${key}"; expected ${allowed.join(', ')}`);
  }
}

export function applyOrder(query: SelectQuery, orderBy: object | readonly object[]): void {
  for (const order of Array.isArray(orderBy) ? orderBy : [orderBy]) {
    for (const [column, value] of Object.entries(order)) {
      if (value === undefined) continue;
      const { sort, nulls } = (typeof value === 'string' ? { sort: value } : value) as { sort: SortDirection; nulls?: NullsOrder };
      query.orders.push(() => orderSql(columnOf(query.ref, column), sort, nulls));
    }
  }
}

function applyRelations(query: SelectQuery, entries: Array<[string, any]>): void {
  for (const [name, value] of entries) {
    if (value === true) query.include(name);
    else {
      checkArgs(name, value, RELATION_ARGS);
      query.include(name, (related) => applyArgs(related, value));
    }
  }
}

function applyCount(query: SelectQuery, value: true | { select: Record<string, boolean> }): void {
  const names = value === true ? Object.keys(query.relations()) : Object.keys(value.select).filter((name) => value.select[name]);
  query.countRelations(names);
}

/** `select` and `include`. */
export function applyProjection(query: SelectQuery, { select, include }: Args): void {
  if (select && include) throw new Error('Use select or include, not both');
  const relations = query.relations();
  const chosen = Object.entries((select ?? include ?? {}) as Args).filter(([, value]) => value);
  if (select) {
    query.columns = chosen.map(([name]) => name).filter((name) => name !== '_count' && !Object.hasOwn(relations, name));
    if (!query.columns.length) throw new Error('select needs at least one column');
  }
  applyRelations(
    query,
    chosen.filter(([name]) => name !== '_count' && (include || Object.hasOwn(relations, name))),
  );
  const count = chosen.find(([name]) => name === '_count');
  if (count) applyCount(query, count[1]);
}

export function applyArgs(query: SelectQuery, args: Args): void {
  if (args.where) query.wheres.push(args.where);
  if (args.orderBy) applyOrder(query, args.orderBy);
  query.take = args.take;
  query.skip = args.skip;
  applyProjection(query, args);
}
