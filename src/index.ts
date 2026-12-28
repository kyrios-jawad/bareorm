export { createDatabase, Database } from './database.js';
export type { DatabaseConnection, DatabasePoolClient, DatabaseQueryResult, TransactionOptions } from './core/connection.js';
export { Expression, sql } from './core/sql.js';
export type { NullsOrder, SortDirection } from './core/sql.js';

export type { TypeOptions } from './driver/codec.js';
export type { DatabaseOptions } from './driver/config.js';
export { ConnectionError, DatabaseError } from './driver/errors.js';

export { BaseRepository, RecordNotFoundError } from './repository/base-repository.js';
export type { RelationMap } from './repository/base-repository.js';
export type { PivotKeys, Relation, RelationKeys, RelationTarget } from './repository/relations.js';
export type {
  Aggregates,
  BatchPayload,
  FieldFilter,
  FindManyArgs,
  FindUniqueArgs,
  Include,
  OrderBy,
  Payload,
  Select,
  UpdateData,
  Where,
} from './repository/types.js';

export * from './builder/operators.js';
export type {
  DeleteStatement,
  InsertStatement,
  Selection,
  SelectionRow,
  SelectStatement,
  UpdateStatement,
  WriteResult,
} from './builder/statements.js';
export { alias, table } from './builder/table.js';
export type { Column, Table, TableTarget } from './builder/table.js';

export type { Blueprint, ColumnDefinition, ForeignKey, ReferentialAction } from './schema/blueprint.js';
export { Migrator } from './schema/migrator.js';
export type { Migration, MigrationStatus, MigratorOptions } from './schema/migrator.js';
export { Schema } from './schema/schema.js';
