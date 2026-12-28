// pnpm bench: one kind of query at a time, as fast as each client can run it.
// BENCH_DATABASE_URL must point at a scratch database. Creates and drops bench_* tables.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clients, createTables, rotate } from './setup.mjs';
import { median, summarize } from './stats.mjs';

const rounds = Number(process.env.BENCH_ROUNDS ?? 12);
const ms = Number(process.env.BENCH_MS ?? 250);
/** A p99 needs at least this many samples, so slow tests get extra rounds. */
const minSamples = Number(process.env.BENCH_SAMPLES ?? 1000);
const worker = fileURLToPath(new URL('./worker.mjs', import.meta.url));
const tables = await createTables();

const workers = {};
let scenarios;
for (const client of clients) {
  workers[client] = fork(worker, [client], {
    serialization: 'advanced',
    execArgv: client.endsWith('no-codegen') ? ['--disallow-code-generation-from-strings'] : [],
  });
  workers[client].on('exit', (code) => code && process.exit(code));
  [scenarios] = await once(workers[client], 'message');
}
const ask = async (client, scenario, time) => {
  workers[client].send({ scenario, ms: time });
  return (await once(workers[client], 'message'))[0];
};

// A laptop's speed can drift twofold in seconds. Clients therefore take turns in short slices of
// the same scenario, one running at a time, so drift hits all of them alike.
const results = [];
for (const scenario of scenarios.filter((name) => name.includes(process.env.BENCH_SCENARIO ?? ''))) {
  await tables.reset();
  for (const client of clients) await ask(client, scenario, ms * 2);
  const slices = Object.fromEntries(clients.map((client) => [client, []]));
  const samples = (client) => slices[client].reduce((total, slice) => total + slice.times.length, 0);
  for (let round = 0; round < rounds || (round < rounds * 12 && clients.some((c) => samples(c) < minSamples)); round++) {
    for (const client of rotate(clients, round)) slices[client].push(await ask(client, scenario, ms));
  }
  const by = Object.fromEntries(
    clients.map((client) => [
      client,
      {
        ops: Math.round(median(slices[client].map(({ times, elapsed }) => (times.length * 1000) / elapsed))),
        ...summarize(slices[client].map(({ times }) => times)),
      },
    ]),
  );
  results.push({ scenario, by });
  console.log(`\n${scenario}`);
  console.table(by);
}

for (const child of Object.values(workers)) {
  child.send('stop');
  await once(child, 'exit');
}
await tables.close();
console.log(`Latency in milliseconds. Node ${process.version}, PostgreSQL`, tables.server);
if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify({ server: tables.server, results }, null, 1));
