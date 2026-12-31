import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openStore } from '../src/store.mjs';
import { openDemoHost } from '../src/demo-host.mjs';
import { reconcile } from '../src/dispatch.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dubhive-'));
  let now = 0;
  const open = () => ({
    store: openStore(join(dir, 'board.sqlite')),
    host: openDemoHost(join(dir, 'host.sqlite'), { delayMs: 10, now: () => now }),
  });
  let db = open();
  function close() {
    db.host.close();
    db.store.close();
  }
  t.after(() => {
    close();
    rmSync(dir, { recursive: true, force: true });
  });
  const goal = db.store.createGoal({ operationId: randomUUID(), title: '发布文档' });
  const ticket = db.store.createTicket({
    operationId: randomUUID(), goalId: goal.id, title: '校对示例', description: '步骤一',
    acceptance: '示例可复现',
  });
  const a = db.store.dispatch({
    operationId: randomUUID(), ticketId: ticket.id, version: ticket.version, hostId: 'demo',
  });
  return {
    ...db, a, ticket, advance() { now += 11; },
    restart() { close(); db = open(); return db; },
  };
}

test('lost receipt survives two restarts, the original execution is reviewed once', async t => {
  const f = fixture(t);
  let original;
  const errors = [];
  await reconcile(f.store, {
    submit(request) {
      original = f.host.submit(request);
      throw new Error('reply lost');
    },
  }, error => errors.push(error.message));
  assert.deepEqual(errors, ['reply lost']);
  assert.equal(f.store.board().tickets[0].status, 'queued');

  f.advance();
  let { store, host } = f.restart();
  // Replaying a submit can return an execution that has already finished.
  await reconcile(store, host, assert.fail);
  assert.equal(store.board().assignments[0].executionId, original.executionId);
  assert.equal(store.board().tickets[0].status, 'review');
  ({ store, host } = f.restart());
  assert.equal(await reconcile(store, host, assert.fail), false);
  const board = store.board();
  assert.equal(board.assignments.length, 1);
  assert.equal(board.events.filter(e => e.type === 'assignment.submitted').length, 1);
  assert.equal(board.tickets[0].status, 'review');
});

test('unknown or mismatched executions cannot advance or cause a new submit', async t => {
  const { store, host, advance } = fixture(t);
  await reconcile(store, host, assert.fail);
  advance();
  const [assignment] = store.pending();
  const completed = host.inspect({ principal: 'local', assignmentId: assignment.id });
  for (const snapshot of [
    null, { ...completed, executionId: 'different' }, { ...completed, generation: 9 },
    { ...completed, assignmentId: 'other' }, { ...completed, status: 'unknown' },
    { ...completed, result: { ...completed.result, terminated: false } },
  ]) {
    const errors = [];
    await reconcile(store, {
      submit: assert.fail,
      inspect: () => snapshot,
    }, error => errors.push(error));
    assert.equal(errors.length, 1);
    assert.equal(store.board().tickets[0].status, 'running');
    assert.equal(store.pending()[0].executionId, assignment.executionId);
  }
  await reconcile(store, host, assert.fail);
  assert.equal(store.board().tickets[0].status, 'review');
});

test('one unavailable assignment cannot block delivery of a second ticket', async t => {
  const { store, host, ticket, a, advance } = fixture(t);
  const second = store.createTicket({
    operationId: randomUUID(), goalId: ticket.goalId, title: '另一张', description: '',
    acceptance: '可查看',
  });
  store.dispatch({ operationId: randomUUID(), ticketId: second.id, version: second.version, hostId: 'demo' });
  const partial = {
    submit(request) {
      if (request.assignmentId === a.id) throw new Error('unavailable');
      return host.submit(request);
    },
    inspect: key => host.inspect(key),
  };
  const errors = [];
  await reconcile(store, partial, error => errors.push(error.message));
  advance();
  await reconcile(store, partial, error => errors.push(error.message));
  assert.deepEqual(errors, ['unavailable', 'unavailable']);
  assert.deepEqual(store.board().tickets.map(t => t.status), ['queued', 'review']);
});
