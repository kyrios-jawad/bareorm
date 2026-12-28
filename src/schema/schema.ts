import type { DatabaseConnection } from '../core/connection.js';
import { Shape } from '../driver/query.js';
import { run } from '../core/execute.js';
import { identifier, qualifiedName } from '../core/sql.js';
import { Blueprint } from './blueprint.js';

/** Creates and changes tables. Statements run in the active transaction, if there is one. */
export class Schema {
  constructor(private readonly db: DatabaseConnection) {}

  private async execute(statements: readonly string[]): Promise<void> {
    for (const sql of statements) await run(this.db, sql, [], Shape.Count);
  }

  /** Creates a table: `schema.create('users', (t) => { t.id(); t.string('email').unique(); })`. */
  create(table: string, define: (table: Blueprint) => void): Promise<void> {
    return this.build(table, define, (blueprint) => blueprint.toCreateSQL(false));
  }

  createIfNotExists(table: string, define: (table: Blueprint) => void): Promise<void> {
    return this.build(table, define, (blueprint) => blueprint.toCreateSQL(true));
  }

  /** Changes an existing table. */
  table(table: string, define: (table: Blueprint) => void): Promise<void> {
    return this.build(table, define, (blueprint) => blueprint.toAlterSQL());
  }

  private async build(
    table: string,
    define: (table: Blueprint) => void,
    compile: (blueprint: Blueprint) => string[],
  ): Promise<void> {
    const blueprint = new Blueprint(table);
    define(blueprint);
    await this.execute(compile(blueprint));
  }

  drop(table: string): Promise<void> {
    return this.execute([`DROP TABLE ${qualifiedName(table)}`]);
  }

  dropIfExists(table: string): Promise<void> {
    return this.execute([`DROP TABLE IF EXISTS ${qualifiedName(table)}`]);
  }

  /** `to` is a bare name; the table stays in its schema. */
  rename(from: string, to: string): Promise<void> {
    return this.execute([`ALTER TABLE ${qualifiedName(from)} RENAME TO ${identifier(to)}`]);
  }

  async hasTable(table: string): Promise<boolean> {
    const row = await run<{ found: boolean }>(
      this.db,
      'SELECT to_regclass($1) IS NOT NULL AS found',
      [qualifiedName(table)],
      Shape.First,
    );
    return row.found;
  }

  async hasColumn(table: string, column: string): Promise<boolean> {
    const row = await run<{ found: boolean }>(
      this.db,
      'SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = to_regclass($1) AND attname = $2 AND attnum > 0 AND NOT attisdropped) AS found',
      [qualifiedName(table), column],
      Shape.First,
    );
    return row.found;
  }

  /** Any other DDL. */
  raw(sql: string): Promise<void> {
    return this.execute([sql]);
  }
}
