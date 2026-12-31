import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { bambooConfig, createBambooHost } from '../src/bamboo.mjs';
import { reconcile } from '../src/dispatch.mjs';
import { openStore } from '../src/store.mjs';

const birth = '2026-12-31T09:23:40.123456789Z';
const otherBirth = '2026-12-31T09:23:40.123456788Z';

// The only HTTP peer is a scripted loopback server. Restart the adapter and
// its SQLite connection independently of the session the peer remembers.
async function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-bamboo-')));
  const workspace = join(dir, '工作区');
  mkdirSync(workspace);
  const f = { calls: [], replies: [], text: '第一轮交付', capabilities: ['http.single_chat_turn.v1'] };
  const violations = [];
  let session, turn;
  const server = createServer(async (req, res) => {
    function reply(status, data, headers = {}) {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(data));
    }
    try {
      const path = req.url.split('?')[0];
      const route = req.method + ' ' + path;
      const headers = req.headers;
      const body = req.method === 'POST' ? await json(req) : null;
      f.calls.push({ route, body, key: headers['idempotency-key'] });
      if (route === 'GET /api/v1/bootstrap') return reply(200, {
        schema_version: 1, server: { product: 'bamboo', version: '2026.12.41' },
        api: { name: 'bamboo.agent', canonical_base_path: '/api/v1', min_version: 1, max_version: 1 },
        capabilities: f.capabilities,
      });
      if (route === 'POST /api/v1/sessions') {
        assert.equal(body.workspace_path, workspace);
        assert.equal(body.permission_mode, 'default');
        session = {
          id: randomUUID(), created_at: birth, kind: 'root', parent_session_id: null,
          workspace_path: workspace, permission_mode: 'default', message_count: 0,
          has_pending_question: false, running_child_count: 0, is_running: false, activity: 'idle',
        };
        if (f.dropCreate) return res.destroy();
        return reply(201, { session });
      }
      if (route.startsWith('GET /api/v1/session-create-operations/')) {
        const create = f.calls.find(call => call.route === 'POST /api/v1/sessions');
        assert.equal(route, 'GET /api/v1/session-create-operations/' + create.key);
        return reply(200, { status: 'succeeded', session });
      }
      if (route === 'GET /api/v1/sessions/' + session?.id) {
        return reply(200, { session: { ...session, ...f.session } });
      }
      if (route === 'POST /api/v1/chat') {
        assert.equal(body.session_id, session.id);
        assert.equal(body.workspace_path, workspace);
        assert.ok(!('message_id' in body));
        assert.equal(headers['bamboo-output-scope'], 'activation-receipt');
        assert.equal(headers['bamboo-session-created-at'], birth);
        turn = { session_id: session.id, status: 'started', run_id: randomUUID(), message_id: randomUUID(), ingress_seq: 1 };
        f.replies.push(turn);
        Object.assign(session, { message_count: 2, activity: 'terminal', last_run_status: 'completed' });
        if (f.dropChat) return res.destroy();
        return reply(202, turn, {
          'Bamboo-Output-Scope': 'activation-receipt', 'Bamboo-Input-Id': turn.message_id,
          'Bamboo-Ingress-Seq': '1', 'Bamboo-Session-Created-At': birth.replace('Z', '+00:00'),
        });
      }
      if (route === 'GET /api/v1/sessions/' + session?.id + '/runs/' + turn?.run_id + '/output') {
        assert.equal(headers['bamboo-session-created-at'], birth);
        if (f.gone) return reply(410, { error: { message: 'Selected run output is no longer retained' } });
        return reply(200, {
          session_id: session.id, run_id: turn.run_id, session_created_at: birth,
          input: { message_id: turn.message_id, ingress_seq: turn.ingress_seq },
          output_scope: 'visible_messages', runner_status: 'completed', output_truncated: false, suspended: false,
          output: { version: 5, terminal: 'complete', history_committed: true,
            messages: [{ id: 'answer', content: f.text, created_at: birth }], ...f.output },
          ...f.snapshot,
        });
      }
      if (route === 'GET /api/v1/sessions/' + session?.id + '/history') {
        assert.ok(req.url.endsWith('?limit=1'));
        return reply(200, { session_id: session.id, messages: [{ id: 'answer', role: 'assistant', phase: 'final_answer', ...f.history }] });
      }
      if (req.method === 'GET' && path.endsWith('/output') && !headers['bamboo-session-created-at']) {
        return reply(400, { error: { type: 'api_error', message: 'Exact output requires one Bamboo-Session-Created-At header' } });
      }
      assert.fail('Unexpected request ' + route);
    } catch (error) {
      violations.push(error.message);
      reply(500, { error: { message: 'fixture contract violation' } });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  f.file = join(dir, 'board.sqlite');
  f.config = bambooConfig('http://127.0.0.1:' + server.address().port, workspace);
  function close() {
    f.host?.close();
    f.store?.close();
  }
  t.after(async () => {
    close();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
    assert.deepEqual(violations, []);
  });
  f.restart = () => {
    close();
    f.store = openStore(f.file, f.config);
    f.host = createBambooHost(f.store);
  };
  f.restart();
  const goal = f.store.createGoal({ operationId: 'goal', title: '上线指南' });
  f.ticket = () => f.store.createTicket({
    operationId: randomUUID(), goalId: goal.id, title: '核对步骤', acceptance: '示例可复现',
  });
  f.dispatch = ticket => f.store.dispatch({
    operationId: randomUUID(), ticketId: ticket.id, version: ticket.version, hostId: 'bamboo',
  });
  f.first = f.dispatch(f.ticket());
  f.tick = async (onError = error => { throw error; }) => {
    await reconcile(f.store, f.host, onError);
    assert.deepEqual(violations, []);
    return f.store.board().assignments.at(-1);
  };
  return f;
}

test('Bamboo binds the exact run before restart and reworks in a fresh session', async t => {
  const f = await fixture(t);
  const running = await f.tick();
  assert.equal(running.status, 'running');
  const [turn] = f.replies;
  assert.equal(running.executionId, turn.run_id);
  assert.deepEqual(running.binding, {
    sessionId: turn.session_id, sessionCreatedAt: birth, runId: turn.run_id,
    messageId: turn.message_id, ingressSeq: turn.ingress_seq,
  });
  const routes = f.calls.map(call => call.route);
  assert.equal(routes[0], 'GET /api/v1/bootstrap');
  assert.match(routes[1], /^GET .*\/output$/);
  assert.deepEqual(routes.slice(-3), [
    'POST /api/v1/sessions', 'GET /api/v1/sessions/' + turn.session_id, 'POST /api/v1/chat',
  ]);
  f.restart();
  const first = await f.tick();
  assert.equal(first.status, 'review');
  assert.equal(first.result.terminated, true);
  assert.equal(first.result.summary, f.text);
  const ticket = f.store.board().tickets[0];
  const note = '补充预期输出';
  const back = f.store.review({ operationId: 'rework', ticketId: ticket.id, version: ticket.version, decision: 'rework', note });
  f.dispatch(back);
  f.text = '第二轮交付\n' + '正文'.repeat(2500);
  await f.tick();
  const next = await f.tick();
  assert.equal(next.result.summary, f.text);
  assert.notEqual(next.result.revision, first.result.revision);
  assert.notEqual(next.binding.sessionId, first.binding.sessionId);
  assert.notEqual(next.executionId, first.executionId);
  assert.deepEqual(f.store.board().assignments[0].result, first.result);
  const writes = f.calls.filter(call => call.body);
  assert.equal(writes.length, 4);
  assert.ok(writes.every(call => call.key));
  assert.equal(new Set(writes.map(call => call.key)).size, 4);
  assert.ok(writes.at(-1).body.message.includes(note));
  assert.ok(writes.at(-1).body.message.includes(first.result.summary));
});

test('unsupported hosts and changed workspaces stop before sending the task', async t => {
  const f = await fixture(t);
  f.capabilities = [];
  assert.equal((await f.tick(() => {})).status, 'queued');
  assert.equal(f.calls.filter(call => call.body).length, 0);
  f.capabilities = ['http.single_chat_turn.v1'];
  f.session = { workspace_path: tmpdir() };
  assert.equal((await f.tick(() => {})).status, 'queued');
  assert.deepEqual(f.calls.filter(call => call.body).map(call => call.route), ['POST /api/v1/sessions']);
});

test('a lost session receipt is recovered by key without creating a second session', async t => {
  const f = await fixture(t);
  f.dropCreate = true;
  assert.equal((await f.tick(() => {})).status, 'queued');
  f.restart();
  assert.equal((await f.tick()).status, 'running');
  assert.equal(f.calls.filter(call => call.route.includes('/session-create-operations/')).length, 1);
  assert.deepEqual(f.calls.filter(call => call.body).map(call => call.route), ['POST /api/v1/sessions', 'POST /api/v1/chat']);
});

test('a lost Chat reply keeps the assignment queued and never repeats the POST', async t => {
  const f = await fixture(t);
  f.dropChat = true;
  const errors = [];
  for (let i = 0; i < 3; i++) {
    const waiting = await f.tick((_, id) => errors.push(id));
    assert.equal(waiting.status, 'queued');
    assert.equal(waiting.binding.sessionId, f.replies[0].session_id);
    assert.equal(waiting.executionId, null);
    f.restart();
  }
  assert.deepEqual(errors, Array(3).fill(f.first.id));
  assert.equal(f.calls.filter(call => call.body).length, 2);
});

test('mismatched or incomplete evidence and pending approvals cannot reach review', async t => {
  const f = await fixture(t);
  const running = await f.tick();
  for (const change of [
    { gone: true }, { snapshot: { session_created_at: otherBirth } }, { snapshot: { suspended: true } },
    { snapshot: { run_id: 'other' } }, { snapshot: { session_id: 'other' } },
    { snapshot: { input: { message_id: 'other', ingress_seq: 1 } } },
    { snapshot: { input: { message_id: running.binding.messageId, ingress_seq: 2 } } },
    { snapshot: { output_truncated: true } }, { output: { history_committed: false } },
    { output: { terminal: 'error' } }, { session: { has_pending_question: true, activity: 'waiting_user' } },
    { session: { running_child_count: 1 } }, { session: { created_at: otherBirth } },
    { session: { permission_mode: 'bypass' } }, { session: { last_run_status: 'error' } },
  ]) {
    Object.assign(f, change);
    assert.deepEqual(await f.tick(() => {}), running, JSON.stringify(change));
    delete f[Object.keys(change)[0]];
  }
  assert.equal((await f.tick()).status, 'review');
  assert.equal(f.replies.length, 1);
});

test('one bound board rejects competing workspace dispatch until termination', async t => {
  const f = await fixture(t);
  const second = f.ticket();
  const peer = openStore(f.file, f.config);
  const command = { operationId: 'peer', ticketId: second.id, version: second.version, hostId: 'bamboo' };
  try {
    assert.throws(() => peer.dispatch(command), { status: 409 });
    await f.tick();
    assert.throws(() => peer.dispatch(command), { status: 409 });
    await f.tick();
    assert.equal(peer.dispatch(command).status, 'queued');
    assert.throws(() => openStore(f.file, { id: 'demo' }));
  } finally {
    peer.close();
  }
});

test('an older host cannot pass an interrupted or superseded reply as the final answer', async t => {
  const f = await fixture(t);
  const running = await f.tick();
  f.snapshot = { suspended: undefined };
  for (const history of [{ id: 'newer-turn' }, { phase: 'commentary' }, { role: 'tool' }]) {
    f.history = history;
    assert.deepEqual(await f.tick(() => {}), running);
  }
  f.history = {};
  assert.equal((await f.tick()).status, 'review');
});
