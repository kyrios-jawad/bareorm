// pnpm bench:load: a mixed workload against an HTTP API, at request rates that do not slow down for a slow client.
// Requests arrive at random moments (a Poisson process) and are timed from the moment they were due,
// so time spent waiting behind other requests counts. BENCH_DATABASE_URL must point at a scratch database.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { Agent, get } from 'node:http';
import { fileURLToPath } from 'node:url';
import { clients, createTables, rotate } from './setup.mjs';
import { seeded, summarize } from './stats.mjs';

const rates = (process.env.BENCH_RATES ?? '500,1000,2000,4000').split(',').map(Number);
const seconds = Number(process.env.BENCH_SECONDS ?? 5);
/** The start of each run brings the client up to speed and is not counted. */
const warmup = 1000;
const rounds = Number(process.env.BENCH_ROUNDS ?? 3);
/** With more requests than this waiting, the client has fallen behind for good and the run stops. */
const maxWaiting = 2000;

/** Share of the traffic that each route gets. */
const MIX = { user: 0.5, users: 0.15, feed: 0.1, profiles: 0.05, rename: 0.1, signup: 0.05, order: 0.05 };

const pick = (random) => {
  let at = random();
  for (const [route, share] of Object.entries(MIX)) if ((at -= share) < 0) return route;
  return 'user';
};

function plan(rate, duration, seed) {
  const random = seeded(seed);
  const requests = [];
  for (let due = 0; (due += (-Math.log(1 - random()) / rate) * 1000) < warmup + duration * 1000; ) {
    requests.push({ due, path: `/${pick(random)}/${1 + Math.floor(random() * 10_000)}` });
  }
  return requests;
}

const send = (agent, port, path) =>
  new Promise((resolve) => {
    get({ agent, host: '127.0.0.1', port, path }, (response) => {
      response.resume().on('end', () => resolve(response.statusCode === 200)).on('error', () => resolve(false));
    }).on('error', () => resolve(false));
  });

async function drive(port, requests) {
  const agent = new Agent({ keepAlive: true, maxSockets: 256 });
  const times = [];
  const running = new Set();
  let failed = 0;
  let next = 0;
  const start = performance.now();
  while (next < requests.length && running.size < maxWaiting) {
    for (const now = performance.now() - start; next < requests.length && requests[next].due <= now; next++) {
      const { due, path } = requests[next];
      const task = send(agent, port, path).then((ok) => {
        if (!ok) failed++;
        else if (due >= warmup) times.push(performance.now() - start - due);
        running.delete(task);
      });
      running.add(task);
    }
    // Timers are too coarse for this; checking on every turn of the event loop keeps arrivals on time.
    await new Promise(setImmediate);
  }
  const overloaded = next < requests.length;
  await Promise.all(running);
  agent.destroy();
  return { times: Float64Array.from(times), failed, overloaded, elapsed: performance.now() - start };
}

const tables = await createTables();
const servers = {};
for (const client of clients) {
  const child = fork(fileURLToPath(new URL('./server.mjs', import.meta.url)), [client]);
  child.on('exit', (code) => code && process.exit(code));
  const [{ port }] = await once(child, 'message');
  servers[client] = { child, port };
}
const usage = async (client) => {
  servers[client].child.send('usage');
  return (await once(servers[client].child, 'message'))[0];
};

for (const client of clients) await drive(servers[client].port, plan(500, 3, 1));
const results = [];
for (const rate of rates) {
  const runs = Object.fromEntries(clients.map((client) => [client, []]));
  for (let round = 0; round < rounds; round++) {
    const requests = plan(rate, seconds, rate + round);
    for (const client of rotate(clients, round)) {
      await tables.reset();
      const before = await usage(client);
      const run = await drive(servers[client].port, requests);
      const after = await usage(client);
      const cpu = (after.cpu.user + after.cpu.system - before.cpu.user - before.cpu.system) / 1000 / run.elapsed;
      runs[client].push({ ...run, cpu, rss: after.rss });
    }
  }
  const by = Object.fromEntries(
    clients.map((client) => {
      const list = runs[client];
      const mean = (key) => list.reduce((total, run) => total + run[key], 0) / list.length;
      return [
        client,
        {
          overloaded: list.some((run) => run.overloaded),
          failed: list.reduce((total, run) => total + run.failed, 0),
          ...summarize(list.map((run) => run.times)),
          p99ByRound: list.map((run) => summarize([run.times]).p99),
          cpu: Math.round(mean('cpu') * 100),
          memory: Math.round(mean('rss') / 1048576),
        },
      ];
    }),
  );
  results.push({ rate, by });
  console.log(`\n${rate} requests per second`);
  console.table(by);
}

for (const { child } of Object.values(servers)) {
  child.send('stop');
  await once(child, 'exit');
}
await tables.close();
console.log(`Latency in milliseconds, CPU in percent of one core, memory in MB. Node ${process.version}, PostgreSQL`, tables.server);
if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify({ server: tables.server, results }, null, 1));
