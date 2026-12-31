import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDemoHost } from './demo-host.mjs';
import { createDispatcher } from './dispatch.mjs';
import { createHttpServer } from './http.mjs';
import { openStore } from './store.mjs';
import { bambooConfig, createBambooHost } from './bamboo.mjs';

const port = Number(process.env.DUBHIVE_PORT ?? 4317);
const { DUBHIVE_BAMBOO_URL: url, DUBHIVE_BAMBOO_WORKSPACE: workspace } = process.env;
const config = url === undefined && workspace === undefined ? { id: 'demo' } : bambooConfig(url, workspace);
const dir = resolve(process.env.DUBHIVE_DATA_DIR || join(homedir(), '.dubhive', 'local-' + config.id));
mkdirSync(dir, { recursive: true, mode: 0o700 });
const store = openStore(join(dir, 'board.sqlite'), config);
const real = config.id === 'bamboo';
const host = real ? createBambooHost(store) : openDemoHost(join(dir, 'demo-host.sqlite'));
const dispatcher = createDispatcher(store, host, real ? 1500 : 500);
const server = createHttpServer(store, dispatcher);

server.listen(port, '127.0.0.1', () => {
  dispatcher.wake();
  console.log('Dubhive · 枢巢   http://127.0.0.1:' + server.address().port);
  console.log(real ? 'Bamboo 本机执行，工作区 ' + config.workspace : '本地模拟执行');
  console.log('数据目录 ' + dir);
});

function shutdown() {
  server.close(async () => {
    await dispatcher.stop();
    host.close();
    store.close();
  });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
