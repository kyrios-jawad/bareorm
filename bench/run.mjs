// pnpm bench: BENCH_DATABASE_URL must point at a scratch database. Creates and drops bench_* tables.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const url = process.env.BENCH_DATABASE_URL;
if (!url) throw new Error('Set BENCH_DATABASE_URL to a scratch PostgreSQL database');
// Prisma has its own dependencies and generated clients: `pnpm bench:prisma` sets them up.
const prisma = [
  ['prisma7', './prisma7/generated/client.ts'],
  ['prisma8', './prisma8/contract.json'],
].flatMap(([name, file]) => (existsSync(new URL(file, import.meta.url)) ? [name] : []));
const contenders =
  process.env.BENCH_ONLY?.split(',') ??
  ['postgresjs', 'drizzle', ...prisma, 'bareorm'];
const slices = Number(process.env.BENCH_SLICES ?? 9);
const ms = Number(process.env.BENCH_MS ?? 60);
const worker = fileURLToPath(new URL('./worker.mjs', import.meta.url));

const client = postgres(url, { max: 1, onnotice: () => {} });
const drop = 'DROP TABLE IF EXISTS bench_posts, bench_users, bench_writes';
const columns = 'id serial PRIMARY KEY, name text, email text, age int, active boolean, created_at timestamptz';
await client.unsafe(`${drop};
  CREATE TABLE bench_users (${columns});
  CREATE TABLE bench_writes (${columns});
  CREATE TABLE bench_posts (id serial PRIMARY KEY, user_id int REFERENCES bench_users, title text, body text);
  INSERT INTO bench_users (name, email, age, active, created_at)
    SELECT 'Person ' || i, 'person' || i || '@example.com', 18 + i % 60, true, now() - i * interval '1 minute' FROM generate_series(1, 10000) i;
  INSERT INTO bench_posts (user_id, title, body)
    SELECT 1 + (i - 1) / 5, 'Post number ' || i, repeat('lorem ipsum ', 10) FROM generate_series(1, 50000) i;
  CREATE INDEX ON bench_posts (user_id);`);
await client.unsafe('VACUUM ANALYZE');

// A laptop's speed can drift twofold in seconds. Contenders therefore take turns in short slices of
// the same scenario, one running at a time, so drift hits all of them alike.
const workers = {};
let scenarios;
for (const contender of contenders) {
  workers[contender] = fork(worker, [contender], {
    execArgv: contender.endsWith('no-codegen') ? ['--disallow-code-generation-from-strings'] : [],
  });
  workers[contender].on('exit', (code) => code && process.exit(code));
  [scenarios] = await once(workers[contender], 'message');
}
const ask = async (contender, scenario, time) => {
  workers[contender].send({ scenario, ms: time });
  return (await once(workers[contender], 'message'))[0];
};
const samples = {};
for (const scenario of scenarios.filter((name) => name.includes(process.env.BENCH_SCENARIO ?? ''))) {
  samples[scenario] = Object.fromEntries(contenders.map((c) => [c, []]));
  await client.unsafe('TRUNCATE bench_writes');
  for (const contender of contenders) await ask(contender, scenario, ms * 2);
  for (let slice = 0; slice < slices; slice++) {
    const order = contenders.map((_, i) => contenders[(i + slice) % contenders.length]);
    for (const contender of order) samples[scenario][contender].push(await ask(contender, scenario, ms));
  }
}
for (const child of Object.values(workers)) {
  child.send('stop');
  await once(child, 'exit');
}
await client.unsafe(drop);
await client.end();

if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify(samples));

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
console.log(`Operations per second, median of ${slices} slices. Node ${process.version}.\n`);
console.log(`| Scenario | ${contenders.join(' | ')} |\n| --- |${' ---: |'.repeat(contenders.length)}`);
for (const [name, by] of Object.entries(samples)) {
  console.log(`| ${name} | ${contenders.map((c) => Math.round(median(by[c])).toLocaleString('en-US')).join(' | ')} |`);
}
