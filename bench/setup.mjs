import { existsSync } from 'node:fs';
import postgres from 'postgres';

const url = process.env.BENCH_DATABASE_URL;
if (!url) throw new Error('Set BENCH_DATABASE_URL to a scratch PostgreSQL database');

// Prisma has its own dependencies and generated clients: `pnpm bench:prisma` sets them up.
const prisma = [
  ['prisma7', './prisma7/generated/client.ts'],
  ['prisma8', './prisma8/contract.json'],
].flatMap(([name, file]) => (existsSync(new URL(file, import.meta.url)) ? [name] : []));

export const clients = process.env.BENCH_ONLY?.split(',') ?? ['bareorm', 'postgresjs', 'drizzle', ...prisma];

/** Every client takes each position in the order equally often. */
export const rotate = (list, by) => list.map((_, i) => list[(i + by) % list.length]);

const drop = 'DROP TABLE IF EXISTS bench_posts, bench_users, bench_writes';
const columns = 'id serial PRIMARY KEY, name text, email text, age int, active boolean, created_at timestamptz';

/** Creates and fills the tables. */
export async function createTables() {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  await sql.unsafe(`${drop};
    CREATE TABLE bench_users (${columns});
    CREATE TABLE bench_writes (${columns});
    CREATE TABLE bench_posts (id serial PRIMARY KEY, user_id int REFERENCES bench_users, title text, body text);
    INSERT INTO bench_users (name, email, age, active, created_at)
      SELECT 'Person ' || i, 'person' || i || '@example.com', 18 + i % 60, true, now() - i * interval '1 minute' FROM generate_series(1, 10000) i;
    INSERT INTO bench_posts (user_id, title, body)
      SELECT 1 + (i - 1) / 5, 'Post number ' || i, repeat('lorem ipsum ', 10) FROM generate_series(1, 50000) i;
    CREATE INDEX ON bench_posts (user_id);`);
  await sql.unsafe('VACUUM ANALYZE');
  const [server] = await sql`SELECT current_setting('server_version') AS version, current_setting('fsync') AS fsync,
    current_setting('synchronous_commit') AS synchronous_commit`;
  return {
    server,
    /** Clears what the last test wrote, so no client works on a table bloated by another. */
    reset: () => sql.unsafe('TRUNCATE bench_writes; CHECKPOINT').then(() => sql.unsafe('VACUUM bench_users')),
    close: async () => {
      await sql.unsafe(drop);
      await sql.end();
    },
  };
}
