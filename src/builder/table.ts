import type { DatabaseConnection } from '../core/connection.js';
import { baseName, columnOf, Expression, identifier } from '../core/sql.js';
import { metaOf, type RepositoryClass, type RepositoryMeta, type RepositoryOf } from '../repository/relations.js';

const TABLE = Symbol('bareorm.table');

/** A column of `Row`. Use it in conditions, selections and `sql` text. */
export class Column<V = unknown, Row = unknown> extends Expression<V> {
  /** Type only. */
  declare readonly $row: Row;

  constructor(
    private readonly table: string,
    readonly name: string,
  ) {
    super();
  }

  compile(): string {
    return columnOf(this.table, this.name);
  }
}

/** A table whose properties are its columns: `users.email`. */
export type Table<T> = { readonly [K in keyof T & string]-?: Column<T[K], T> } & RepositoryOf<T>;

/** Where a statement can point: a {@link table}, or a repository class or instance. */
export type TableTarget<T> = RepositoryOf<T> | RepositoryClass<T>;

/** A resolved target: its repository, if any, and the name it goes by in this statement. */
export type TableSource = RepositoryMeta & { as: string };

type Described = { [TABLE]?: { target: string | TableTarget<any>; as: string | undefined } };

function describe<T>(target: string | TableTarget<T>, as?: string): Table<T> {
  let name = as;
  const columns = new Map<string, Column>();
  return new Proxy({} as Table<T>, {
    get(_, key) {
      if (key === TABLE) return { target, as };
      if (typeof key !== 'string' || key.startsWith('$')) return undefined;
      let column = columns.get(key);
      if (!column) {
        // Read on first use, so tables can be declared before the classes they refer to.
        name ??= baseName(typeof target === 'string' ? target : metaOf(target).table);
        columns.set(key, (column = new Column(name, key)));
      }
      return column;
    },
  });
}

/** `table<User>('users')`, or `table(UserRepository)` to take the name and row type from a repository. */
export function table<T>(target: string | TableTarget<T>): Table<T> {
  return describe(target);
}

/** The same table under another name, for joining it to itself. */
export function alias<T>(source: Table<T>, name: string): Table<T> {
  identifier(name);
  return describe((source as Described)[TABLE]!.target as TableTarget<T>, name);
}

export function resolveTable(source: TableTarget<any>, db: DatabaseConnection): TableSource {
  const described = typeof source === 'object' ? (source as Described)[TABLE] : undefined;
  const target = described?.target ?? source;
  const meta: RepositoryMeta =
    typeof target === 'string' ? { db, table: target, primaryKey: 'id', relations: {} } : metaOf(target, db);
  return { ...meta, as: described?.as ?? baseName(meta.table) };
}
