import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDemoHost } from './demo-host.mjs';
import { createDispatcher } from './dispatch.mjs';
import { createHttpServer } from './http.mjs';
import { openStore } from './store.mjs';

const port = Number(process.env.DUBHIVE_PORT ?? 4317);
const dir = resolve(process.env.DUBHIVE_DATA_DIR || join(homedir(), '.dubhive', 'local-demo'));
mkdirSync(dir, { recursive: true, mode: 0o700 });
const store = openStore(join(dir, 'board.sqlite'));
const host = openDemoHost(join(dir, 'demo-host.sqlite'));
const dispatcher = createDispatcher(store, host);
const server = createHttpServer(store, dispatcher);

server.listen(port, '127.0.0.1', () => {
  dispatcher.wake();
  console.log('Dubhive · 枢巢   http://127.0.0.1:' + server.address().port);
  console.log('本地模拟执行，数据目录 ' + dir);
});

function shutdown() {
  server.close(() => {
    dispatcher.stop();
    host.close();
    store.close();
  });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
