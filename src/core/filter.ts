import type { Relation } from '../repository/relations.js';
import { baseName, columnOf, Expression, identifier, inListSql, isCompilable, operand, type Params } from './sql.js';

const OPERATORS = new Set([
  'equals', 'not', 'in', 'notIn', 'lt', 'lte', 'gt', 'gte', 'contains', 'startsWith', 'endsWith', 'mode', 'has',
]);

export interface FilterScope {
  /** Name the columns belong to, or none to leave them unqualified. */
  ref: string | undefined;
  /** The name relations start from. */
  from: string;
  relations: Record<string, Relation<any>>;
}

const list = <V>(value: V | readonly V[]): readonly V[] => (Array.isArray(value) ? value : [value as V]);
const escapeLike = (text: unknown) => String(text).replace(/[\\%_]/g, '\\$&');

function isOperators(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => OPERATORS.has(key));
}

function operatorsSql(column: string, ops: Record<string, unknown>, params: Params): string {
  const out: string[] = [];
  if (ops.mode !== undefined && ops.mode !== 'insensitive' && ops.mode !== 'default') throw new Error('Invalid filter mode');
  const insensitive = ops.mode === 'insensitive';
  const like = (pattern: string) => out.push(`${column} ${insensitive ? 'ILIKE' : 'LIKE'} ${params.bind(pattern)}`);
  for (const [name, value] of Object.entries(ops)) {
    if (value === undefined || name === 'mode') continue;
    if (value === null && name !== 'equals' && name !== 'not') throw new Error(`Filter "${name}" cannot be null`);
    switch (name) {
      case 'equals':
        if (value === null) out.push(`${column} IS NULL`);
        else if (insensitive) out.push(`LOWER(${column}) = LOWER(${operand(value, params)})`);
        else out.push(`${column} = ${operand(value, params)}`);
        break;
      case 'not':
        if (value === null) out.push(`${column} IS NOT NULL`);
        else if (isOperators(value)) {
          const inner = operatorsSql(column, insensitive ? { mode: 'insensitive', ...value } : value, params);
          if (inner) out.push(`NOT (${inner})`);
        } else out.push(`${column} <> ${operand(value, params)}`);
        break;
      case 'lt':
        out.push(`${column} < ${operand(value, params)}`);
        break;
      case 'lte':
        out.push(`${column} <= ${operand(value, params)}`);
        break;
      case 'gt':
        out.push(`${column} > ${operand(value, params)}`);
        break;
      case 'gte':
        out.push(`${column} >= ${operand(value, params)}`);
        break;
      case 'contains':
        like(`%${escapeLike(value)}%`);
        break;
      case 'startsWith':
        like(`${escapeLike(value)}%`);
        break;
      case 'endsWith':
        like(`%${escapeLike(value)}`);
        break;
      case 'has':
        out.push(`${params.bind(value)} = ANY(${column})`);
        break;
      case 'in':
      case 'notIn': {
        if (!Array.isArray(value)) throw new Error(`Filter "${name}" needs an array`);
        out.push(inListSql(column, value, name === 'notIn', params));
        break;
      }
    }
  }
  return out.join(' AND ');
}

function relationSql(name: string, value: unknown, scope: FilterScope, params: Params): string {
  const relation = scope.relations[name]!;
  const exists = (keyword: string, where?: unknown, negate = false) =>
    `${keyword} (${relation.subquery('1', scope.from, name, params, where as object | undefined, negate)})`;
  if (value === null) return exists('NOT EXISTS');
  if (typeof value !== 'object') throw new Error(`Filter on relation "${name}" must be an object`);
  const many = relation.kind === 'hasMany' || relation.kind === 'belongsToMany';
  const allowed = many ? ['some', 'none', 'every'] : ['is', 'isNot'];
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (!entries.length) return '';
  if (!entries.every(([key]) => allowed.includes(key))) {
    if (many) throw new Error(`Filter on relation "${name}" needs some, none or every`);
    return exists('EXISTS', value);
  }
  return entries
    .map(([key, where]) => {
      switch (key) {
        case 'none':
          return exists('NOT EXISTS', where);
        case 'every':
          return exists('NOT EXISTS', where, true);
        case 'is':
          return where === null ? exists('NOT EXISTS') : exists('EXISTS', where);
        case 'isNot':
          return where === null ? exists('EXISTS') : exists('NOT EXISTS', where);
        default:
          return exists('EXISTS', where);
      }
    })
    .join(' AND ');
}

/**
 * Prisma-style filter: `undefined` is ignored, `null` matches NULL, objects are operators, and
 * relation names filter by related rows. Empty when nothing was asked for.
 */
export function filterSql(where: object, scope: FilterScope, params: Params): string {
  const out: string[] = [];
  for (const [key, value] of Object.entries(where)) {
    if (value === undefined) continue;
    if (key === 'AND' || key === 'NOT') {
      for (const part of list(value)) {
        const sql = filterSql(part, scope, params);
        if (sql) out.push(key === 'NOT' ? `NOT (${sql})` : `(${sql})`);
      }
    } else if (key === 'OR') {
      const groups = list(value);
      if (!groups.length) out.push('FALSE');
      const parts = groups.map((part) => filterSql(part, scope, params)).filter(Boolean);
      if (parts.length) out.push(`(${parts.map((part) => `(${part})`).join(' OR ')})`);
    } else if (Object.hasOwn(scope.relations, key)) {
      const sql = relationSql(key, value, scope, params);
      if (sql) out.push(sql);
    } else {
      const column = scope.ref ? columnOf(scope.ref, key) : identifier(key);
      if (value === null) out.push(`${column} IS NULL`);
      else if (isCompilable(value)) out.push(`${column} = ${value.compile(params)}`);
      else if (isOperators(value)) {
        const sql = operatorsSql(column, value, params);
        if (sql) out.push(sql);
      } else out.push(`${column} = ${params.bind(value)}`);
    }
  }
  return out.join(' AND ');
}

const UPDATES: Record<string, string> = { increment: '+', decrement: '-', multiply: '*', divide: '/' };

/** `{ increment: 1 }` and friends become SQL, so concurrent updates never lose a write. */
export function updateValue(table: string, column: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const keys = Object.keys(value);
  if (keys.length !== 1) return value;
  const amount = (value as Record<string, unknown>)[keys[0]!];
  if (keys[0] === 'set') return amount;
  const operator = UPDATES[keys[0]!];
  if (!operator || (typeof amount !== 'number' && typeof amount !== 'bigint')) return value;
  return new Arithmetic(columnOf(baseName(table), column), operator, amount);
}

class Arithmetic extends Expression {
  constructor(
    private readonly column: string,
    private readonly operator: string,
    private readonly amount: unknown,
  ) {
    super();
  }
  compile(params: Params): string {
    return `${this.column} ${this.operator} ${params.bind(this.amount)}`;
  }
}
