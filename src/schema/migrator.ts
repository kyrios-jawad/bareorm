import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseConnection } from '../core/connection.js';
import { Shape } from '../driver/query.js';
import { run, transaction } from '../core/execute.js';
import { qualifiedName } from '../core/sql.js';
import { Schema } from './schema.js';

/** One migration file's default export: an object, or a class with these methods. */
export interface Migration {
  up(schema: Schema, db: DatabaseConnection): Promise<void>;
  down?(schema: Schema, db: DatabaseConnection): Promise<void>;
  /** `false` runs outside a transaction, as `CREATE INDEX CONCURRENTLY` requires. */
  transaction?: boolean;
}

export interface MigratorOptions {
  /** Folder of `.js`, `.mjs`, `.ts` or `.mts` files, run in file-name order. Default `migrations`. */
  directory?: string;
  /** Migrations by name, instead of a folder. */
  migrations?: Record<string, Migration>;
  /** Table that records what has run. Default `migrations`. */
  table?: string;
}

export interface MigrationStatus {
  name: string;
  /** `null` when it has not run. */
  batch: number | null;
}

interface Recorded {
  migration: string;
  batch: number;
}

/** Runs migrations in batches, so the last `migrate()` can be rolled back as a unit. */
export class Migrator {
  private readonly schema: Schema;
  private readonly table: string;
  private loaded: Map<string, Migration> | undefined;

  constructor(
    private readonly db: DatabaseConnection,
    private readonly options: MigratorOptions = {},
  ) {
    this.schema = new Schema(db);
    this.table = options.table ?? 'migrations';
  }

  private async load(): Promise<Map<string, Migration>> {
    if (this.loaded) return this.loaded;
    const found = new Map<string, Migration>();
    if (this.options.migrations) {
      for (const name of Object.keys(this.options.migrations).sort()) found.set(name, this.options.migrations[name]!);
    } else {
      const directory = resolve(this.options.directory ?? 'migrations');
      const files = (await readdir(directory)).filter((file) => /\.m?[jt]s$/.test(file) && !/\.d\.m?ts$/.test(file)).sort();
      for (const file of files) {
        const name = file.replace(/\.m?[jt]s$/, '');
        if (found.has(name)) throw new Error(`Two migration files are named "${name}"`);
        const exported = ((await import(pathToFileURL(resolve(directory, file)).href)) as { default?: unknown }).default;
        const migration = (typeof exported === 'function' ? new (exported as new () => Migration)() : exported) as Migration;
        if (typeof migration?.up !== 'function') throw new Error(`Migration "${name}" must default-export an object or class with up()`);
        found.set(name, migration);
      }
    }
    return (this.loaded = found);
  }

  private async record<R>(statement: string, values: unknown[] = []): Promise<R[]> {
    return run<R[]>(this.db, statement.replace('%table', qualifiedName(this.table)), values, Shape.Rows);
  }

  private async hasRun(name: string): Promise<boolean> {
    return (await this.record('SELECT 1 FROM %table WHERE migration = $1', [name])).length > 0;
  }

  /** Held until the transaction ends, so two deploys never run the same migration. */
  private async lock(): Promise<void> {
    await run(this.db, 'SELECT pg_advisory_xact_lock(hashtext($1))', [`bareorm:${this.table}`], Shape.Count);
  }

  private prepare(): Promise<void> {
    return transaction(this.db, async () => {
      await this.lock();
      if (await this.schema.hasTable(this.table)) return;
      await this.schema.create(this.table, (t) => {
        t.string('migration').primary();
        t.integer('batch');
      });
    });
  }

  private applied(): Promise<Recorded[]> {
    return this.record('SELECT migration, batch FROM %table ORDER BY batch, migration');
  }

  /** Runs everything that has not run yet and returns the names that ran. */
  async migrate(): Promise<string[]> {
    const migrations = await this.load();
    await this.prepare();
    const applied = await this.applied();
    const done = new Set(applied.map(({ migration }) => migration));
    const batch = Math.max(0, ...applied.map((record) => record.batch)) + 1;
    const ran: string[] = [];
    for (const [name, migration] of migrations) {
      if (done.has(name)) continue;
      const apply = async () => {
        if (migration.transaction !== false) {
          await this.lock();
          // Another deploy may have run it while this one waited.
          if (await this.hasRun(name)) return;
        }
        await migration.up(this.schema, this.db);
        await this.record('INSERT INTO %table (migration, batch) VALUES ($1, $2)', [name, batch]);
        ran.push(name);
      };
      await this.guard(name, migration, apply);
    }
    return ran;
  }

  /** Undoes the last `batches` runs of {@link migrate}, newest first, and returns the names undone. */
  async rollback(batches = 1): Promise<string[]> {
    if (!Number.isInteger(batches) || batches < 1) throw new Error('Invalid number of batches');
    const migrations = await this.load();
    await this.prepare();
    const applied = (await this.applied()).reverse();
    const targets = [...new Set(applied.map(({ batch }) => batch))].slice(0, batches);
    const undone: string[] = [];
    for (const { migration: name, batch } of applied) {
      if (!targets.includes(batch)) continue;
      const migration = migrations.get(name);
      if (!migration) throw new Error(`Migration "${name}" has run, but its file is missing`);
      if (!migration.down) throw new Error(`Migration "${name}" has no down()`);
      await this.guard(name, migration, async () => {
        if (migration.transaction !== false) {
          await this.lock();
          if (!(await this.hasRun(name))) return;
        }
        await migration.down!(this.schema, this.db);
        await this.record('DELETE FROM %table WHERE migration = $1', [name]);
        undone.push(name);
      });
    }
    return undone;
  }

  /** Undoes every migration. */
  reset(): Promise<string[]> {
    return this.rollback(Number.MAX_SAFE_INTEGER);
  }

  async status(): Promise<MigrationStatus[]> {
    const migrations = await this.load();
    await this.prepare();
    const batches = new Map((await this.applied()).map(({ migration, batch }) => [migration, batch]));
    const names = new Set([...migrations.keys(), ...batches.keys()]);
    return [...names].sort().map((name) => ({ name, batch: batches.get(name) ?? null }));
  }

  private async guard(name: string, migration: Migration, work: () => Promise<void>): Promise<void> {
    try {
      await (migration.transaction === false ? work() : transaction(this.db, work));
    } catch (cause) {
      throw new Error(`Migration "${name}" failed: ${(cause as Error).message}`, { cause });
    }
  }
}
