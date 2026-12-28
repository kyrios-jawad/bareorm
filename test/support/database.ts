import pg from 'pg';
import { createDatabase, type Database, type DatabaseConnection, type DatabaseOptions } from '../../src/index.js';

/** A scratch database. Each test file works in its own schema, so files can run side by side. */
export const url = process.env.TEST_DATABASE_URL;

export async function scratch(schema: string) {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE; CREATE SCHEMA ${schema}`);
  const open: Database[] = [];
  const pools: pg.Pool[] = [];
  return {
    admin,
    native<R extends Record<string, new (db: any) => object> = {}>(options: DatabaseOptions = {}, repositories?: R) {
      const db = createDatabase(
        { connectionString: url, ...options, parameters: { search_path: schema, ...options.parameters } },
        repositories,
      );
      open.push(db);
      return db;
    },
    viaPg(): DatabaseConnection {
      const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
      pools.push(pool);
      return { query: (sql, params) => pool.query(sql, params), pool };
    },
    async drop() {
      await Promise.all([...open.map((db) => db.close()), ...pools.map((pool) => pool.end())]);
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}
