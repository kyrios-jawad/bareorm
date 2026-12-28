// One client in its own process. The parent sends { scenario, ms } and gets back the time of every operation.
import { newRow, openClient } from './clients.mjs';

const api = await openClient(process.argv[2]);
const anyId = () => 1 + Math.floor(Math.random() * 10_000);
const scenarios = {
  'Find by id': [1, () => api.byId(anyId())],
  'Find by id, 64 at once': [64, () => api.byId(anyId())],
  '100 rows': [1, () => api.page(100)],
  '100 rows, 64 at once': [64, () => api.page(100)],
  '5,000 rows': [1, () => api.page(5000)],
  'List of 100 ids': [1, () => api.inList()],
  'Join, 20 rows': [1, () => api.join(20)],
  'Join, 200 rows': [1, () => api.join(200)],
  '50 users with their posts': [1, () => api.relation()],
  'Insert one row': [1, () => api.insert(newRow(1))],
  'Insert one row, 64 at once': [64, () => api.insert(newRow(1))],
  'Insert 1,000 rows': [1, () => api.bulk()],
  'Update by id': [1, () => api.update(anyId(), 30)],
  'Transaction: read and update': [1, () => api.transaction(anyId())],
};

async function measure([concurrency, run], ms) {
  const times = [];
  const start = performance.now();
  const loop = async () => {
    for (let before = performance.now(); before - start < ms; ) {
      await run();
      const after = performance.now();
      times.push(after - before);
      before = after;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, loop));
  return { times: Float64Array.from(times), elapsed: performance.now() - start };
}

process.on('message', async (message) => {
  if (message === 'stop') {
    await api.close();
    process.exit();
  }
  process.send(await measure(scenarios[message.scenario], message.ms));
});
process.send(Object.keys(scenarios));
