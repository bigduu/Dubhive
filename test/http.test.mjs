import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { openStore } from '../src/store.mjs';
import { openDemoHost } from '../src/demo-host.mjs';
import { createDispatcher } from '../src/dispatch.mjs';
import { createHttpServer } from '../src/http.mjs';

async function app(t) {
  const store = openStore(':memory:');
  const host = openDemoHost(':memory:', { delayMs: 10 });
  const dispatcher = createDispatcher(store, host, 5);
  const server = createHttpServer(store, dispatcher);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await dispatcher.stop();
    host.close();
    store.close();
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  async function post(path, data, expected = 200) {
    const response = await fetch(url + path, {
      method: 'POST', body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', Origin: url },
    });
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    if (expected >= 400) assert.ok(body.error);
    return body;
  }
  async function board() {
    const response = await fetch(url + '/api/board');
    assert.equal(response.status, 200);
    return response.json();
  }
  async function delivery() {
    for (let retry = 0; retry < 100; retry++) {
      const snapshot = await board();
      if (snapshot.tickets[0].status === 'review') return snapshot;
      await delay(10);
    }
    assert.fail('delivery did not reach review');
  }
  return { url, post, board, delivery };
}

test('the board dispatches one immutable request per attempt and reviews the right delivery', async t => {
  const { board, post, delivery } = await app(t);
  assert.deepEqual(await board(), { host: { id: 'demo' }, tickets: [], goals: [], events: [], assignments: [] });
  const goal = await post('/api/goals', { operationId: 'g', title: '帮助中心' });
  const ticket = await post('/api/tickets', {
    operationId: 't', title: '发布示例', goalId: goal.id, acceptance: '逐步验证',
  });
  const route = '/api/tickets/' + ticket.id;
  const first = { operationId: 'dispatch', version: ticket.version, hostId: 'demo' };
  const receipt = await post(route + '/dispatch', first);
  const one = await delivery();
  assert.equal(one.assignments[0].result.terminated, true);
  assert.match(one.assignments[0].result.summary, /模拟/);
  assert.deepEqual(await post(route + '/dispatch', first), receipt);
  await post(route + '/dispatch', { ...first, operationId: 'duplicate' }, 409);

  const changes = { operationId: 'review', version: one.tickets[0].version, decision: 'rework' };
  await post(route + '/review', changes, 400);
  const reopened = await post(route + '/review', { ...changes, note: '补充前置条件' });
  assert.equal(reopened.status, 'backlog');
  await post(route + '/dispatch', { ...first, operationId: 'second', version: reopened.version });
  const two = await delivery();
  assert.equal(two.assignments[0].review.note, '补充前置条件');
  assert.deepEqual(two.assignments[0].result, one.assignments[0].result);
  assert.equal(two.assignments[1].generation, 2);
  assert.notEqual(two.assignments[1].executionId, two.assignments[0].executionId);
  assert.notEqual(two.assignments[1].result.revision, two.assignments[0].result.revision);

  const accept = { operationId: 'accept', version: two.tickets[0].version, decision: 'accept' };
  await post(route + '/review', { ...accept, version: changes.version }, 409);
  const done = await post(route + '/review', accept);
  assert.equal(done.status, 'accepted');
  assert.deepEqual(await post(route + '/review', accept), done);
  await post(route + '/review', { ...accept, note: '改动意见' }, 409);
  assert.deepEqual((await board()).assignments.map(a => a.status), ['rework', 'accepted']);
});

test('only board commands and public UI files are exposed', async t => {
  const { url, board, post } = await app(t);
  for (const path of ['/', '/app.js', '/styles.css']) {
    const response = await fetch(url + path);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).length > 0);
  }
  for (const path of ['/src/store.mjs', '/board.sqlite', '/api/host', '/api/board/private']) {
    assert.equal((await fetch(url + path)).status, 404);
  }
  await post('/api/goals', { operationId: 'g', title: '目标', status: 'accepted' }, 400);
  await post('/api/goals', [], 400);
  await post('/api/goals', { title: 'A'.repeat(70000) }, 413);
  await post('/api/tickets/test/submit', { terminated: true }, 404);
  const method = 'POST';
  const headers = { 'Content-Type': 'application/json' };
  const path = url + '/api/goals';
  assert.equal((await fetch(path, { method, headers, body: '{' })).status, 400);
  assert.equal((await fetch(path, { method, body: '{}' })).status, 415);
  const other = { ...headers, Origin: 'http://localhost:9999' };
  const body = JSON.stringify({ operationId: 'g', title: '目标' });
  assert.equal((await fetch(path, { method, headers: other, body })).status, 403);
  assert.equal((await board()).goals.length, 0);
});
