const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CAST = /^[A-Za-z_][A-Za-z0-9_]*(\[\])?$/;

/** Words PostgreSQL will not accept as a bare column or table name. */
const RESERVED = new Set(
  ('all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate collation column ' +
    'concurrently constraint create cross current_catalog current_date current_role current_schema current_time ' +
    'current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign freeze ' +
    'from full grant group having ilike in initially inner intersect into is isnull join lateral leading left like limit ' +
    'localtime localtimestamp natural not notnull null offset on only or order outer overlaps placing primary references ' +
    'returning right select session_user similar some symmetric system_user table tablesample then to trailing true union ' +
    'unique user using variadic verbose when where window with').split(' '),
);

const quoted = new Map<string, string>();

/** Validates a name, and quotes it only when PostgreSQL needs that (capitals or a reserved word). */
export function identifier(name: string): string {
  const known = quoted.get(name);
  if (known !== undefined) return known;
  if (typeof name !== 'string' || !IDENT.test(name)) throw new Error('Invalid SQL identifier');
  const text = /[A-Z]/.test(name) || RESERVED.has(name) ? `"${name}"` : name;
  if (quoted.size > 10_000) quoted.clear();
  quoted.set(name, text);
  return text;
}

/** `name` or `schema.name`. */
export function qualifiedName(name: string): string {
  const dot = name.indexOf('.');
  return dot < 0 ? identifier(name) : `${identifier(name.slice(0, dot))}.${identifier(name.slice(dot + 1))}`;
}

export const columnOf = (table: string, column: string) => `${identifier(table)}.${identifier(column)}`;

/** The table name without its schema, which is how SQL refers to its columns. */
export const baseName = (table: string) => table.slice(table.indexOf('.') + 1);

/** `table`, renamed when `as` differs from its own name. */
export function tableSql(table: string, as: string): string {
  return qualifiedName(table) + (as === baseName(table) ? '' : ` AS ${identifier(as)}`);
}

export function identifierList(columns: readonly string[]): string {
  return columns.map((column) => (column === '*' ? '*' : identifier(column))).join(', ');
}

export function functionArgs(count: number, casts?: readonly string[]): string {
  return Array.from({ length: count }, (_, index) => {
    const cast = casts?.[index];
    if (!cast) return `$${index + 1}`;
    if (!CAST.test(cast)) throw new Error('Invalid SQL cast');
    return `$${index + 1}::${cast}`;
  }).join(', ');
}

/** Collects bound values while SQL is assembled left to right. */
export class Params {
  readonly values: unknown[] = [];

  /** `arrays` binds `IN` lists as one array, so every list length shares a prepared statement. */
  constructor(readonly arrays = false) {}

  bind(value: unknown): string {
    return `$${this.values.push(value)}`;
  }
}

/** Anything that can be written into a statement. */
export interface Compilable {
  compile(params: Params): string;
}

export function isCompilable(value: unknown): value is Compilable {
  return typeof (value as Compilable | null | undefined)?.compile === 'function';
}

/** The value itself when it is SQL, or a placeholder for it. */
export const operand = (value: unknown, params: Params) => (isCompilable(value) ? value.compile(params) : params.bind(value));

/** A piece of SQL that evaluates to a `T`: a column, a condition, or text written with {@link sql}. */
export abstract class Expression<T = unknown> implements Compilable {
  /** Type only. */
  declare readonly $type: T;
  abstract compile(params: Params): string;
}

class Template<T> extends Expression<T> {
  constructor(
    private readonly strings: readonly string[],
    private readonly values: readonly unknown[],
  ) {
    super();
  }

  compile(params: Params): string {
    return this.strings.reduce((text, part, i) => text + operand(this.values[i - 1], params) + part);
  }
}

/**
 * SQL text. Interpolated values are bound, never pasted in: sql`lower(${users.name}) = ${name}`.
 * Columns, conditions and queries are inserted as SQL.
 */
export function sql<T = any>(strings: TemplateStringsArray, ...values: unknown[]): Expression<T> {
  return new Template<T>(strings, values);
}

/** Text inserted exactly as given. Never pass user input. */
sql.raw = <T = any>(text: string): Expression<T> => new Template<T>([text], []);

const isScalar = (value: unknown) => typeof value !== 'object' || value instanceof Date;

/** `column IN (...)`. An empty list matches nothing; negated, everything. */
export function inListSql(column: string, items: readonly unknown[], negate: boolean, params: Params): string {
  if (items.length === 0) return negate ? 'TRUE' : 'FALSE';
  if (params.arrays && items.every(isScalar)) return `${column} ${negate ? '<> ALL' : '= ANY'}(${params.bind(items)})`;
  return `${column} ${negate ? 'NOT IN' : 'IN'} (${items.map((item) => params.bind(item)).join(', ')})`;
}

/** `column = value, …` for an UPDATE. */
export function assignmentsSql(entries: ReadonlyArray<readonly [string, unknown]>, params: Params): string {
  if (!entries.length) throw new Error('No valid fields to update');
  return entries.map(([column, value]) => `${identifier(column)} = ${operand(value, params)}`).join(', ');
}

export function paginationSql(limit: number | undefined, offset: number | undefined, params: Params): string {
  let text = '';
  for (const [keyword, count] of [['LIMIT', limit], ['OFFSET', offset]] as const) {
    if (count == null) continue;
    if (!Number.isInteger(count) || count < 0) throw new Error(`Invalid ${keyword.toLowerCase()}`);
    text += ` ${keyword} ${params.bind(count)}`;
  }
  return text;
}

export type SortDirection = 'asc' | 'desc';
export type NullsOrder = 'first' | 'last';

export function orderSql(column: string, direction: SortDirection, nulls?: NullsOrder): string {
  if (direction !== 'asc' && direction !== 'desc') throw new Error('Invalid order direction');
  if (nulls !== undefined && nulls !== 'first' && nulls !== 'last') throw new Error('Invalid nulls order');
  return `${column} ${direction.toUpperCase()}${nulls ? ` NULLS ${nulls.toUpperCase()}` : ''}`;
}
