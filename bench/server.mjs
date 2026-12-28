// A small JSON API on one client, for the load test.
import { createServer } from 'node:http';
import { newRow, openClient } from './clients.mjs';

const api = await openClient(process.argv[2]);
const routes = {
  user: (id) => api.byId(id),
  users: () => api.page(20),
  feed: () => api.join(20),
  profiles: () => api.relation(),
  rename: (id) => api.update(id, 30),
  signup: (id) => api.insert(newRow(id)),
  order: (id) => api.transaction(id),
};
const server = createServer(async (request, response) => {
  const [, route, id] = request.url.split('/');
  try {
    const body = JSON.stringify((await routes[route](Number(id))) ?? {});
    response.writeHead(200, { 'content-type': 'application/json' }).end(body);
  } catch (error) {
    response.writeHead(500).end(String(error));
  }
});
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));

process.on('message', async (message) => {
  if (message === 'usage') process.send({ cpu: process.cpuUsage(), rss: process.memoryUsage.rss() });
  if (message === 'stop') {
    server.closeAllConnections();
    server.close();
    await api.close();
    process.exit();
  }
});
