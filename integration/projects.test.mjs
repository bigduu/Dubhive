import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const binary = fileURLToPath(new URL('../target/debug/dubhive', import.meta.url));
const peer = fileURLToPath(new URL('./acp-peer.mjs', import.meta.url));

async function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive acp 项目-')));
  const config = join(home, 'agents.json');
  const connectionId = 'fixture';
  const agent = { id: connectionId, name: '本机测试执行端', command: process.execPath, args: [peer, home] };
  const configure = enabled => writeFileSync(config, JSON.stringify(enabled ? [agent] : []));
  configure(true);
  const mode = value => writeFileSync(join(home, 'mode'), value);
  const calls = method => readFileSync(join(home, 'peer.jsonl'), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).filter(entry => entry.method === method);
  mode('ok');
  let server, base;
  async function start() {
    server = spawn(binary, [], {
      cwd: home, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: dirname(process.execPath), HOME: home, DUBHIVE_HOME: home,
        DUBHIVE_PORT: '0', DUBHIVE_ACP_CONFIG: config,
      },
    });
    let diagnostic = '';
    server.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1024); });
    base = await new Promise((resolve, reject) => {
      createInterface({ input: server.stdout }).on('line', line => {
        const url = line.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (url) resolve(url[0] + '/api/');
      });
      server.once('error', reject);
      server.once('close', code => reject(new Error('Dubhive exited during startup: ' + code + ' ' + diagnostic)));
      setTimeout(() => reject(new Error('Dubhive startup timed out')), 10000).unref();
    });
  }
  async function stop() {
    if (!server?.pid || server.exitCode != null || server.signalCode != null) return;
    const exit = once(server, 'exit');
    server.kill('SIGTERM');
    const timer = setTimeout(() => server.kill('SIGKILL'), 7000);
    try { assert.deepEqual(await exit, [0, null]); }
    finally { clearTimeout(timer); }
  }
  t.after(async () => {
    try { await stop(); }
    finally { rmSync(home, { recursive: true, force: true }); }
  });
  async function api(path, data, status = 200) {
    const response = await fetch(base + path, {
      method: data ? 'POST' : 'GET', signal: AbortSignal.timeout(5000), redirect: 'error',
      headers: data && { 'Content-Type': 'application/json' },
      body: data && JSON.stringify({ operationId: randomUUID(), ...data }),
    });
    const result = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(result));
    return result;
  }
  await start();
  const project = await api('projects', { name: '交付测试' });
  const post = (path, data, status) => api('projects/' + project.id + '/' + path, data, status);
  const board = () => api('board?project=' + project.id);
  async function waitFor(predicate) {
    const deadline = Date.now() + 15000;
    let state;
    do {
      state = await board();
      if (predicate(state)) return state;
      await delay(100);
    } while (Date.now() < deadline);
    assert.fail('Unexpected board state: ' + JSON.stringify(state));
  }
  await post('connections', { connectionId });
  const ready = await waitFor(b => b.connections[0]?.status === 'connected');
  assert.equal(ready.connections[0].kind, 'acp');
  assert.equal(ready.host.workspace, project.workspace);
  assert.deepEqual(calls('initialize')[0].params.clientCapabilities, {});
  assert.equal(calls('session/new').length, 0);
  const bot = await post('bots', { name: '检查员', instructions: '仅检查格式', connectionId });
  const goal = await post('goals', { title: '准备上线' });
  const ticket = await post('tickets', { goalId: goal.id, title: '核对手册', acceptance: '列出差异' });
  const task = (op, fields, status) => post('tickets/' + ticket.id + '/' + op, fields, status);
  const dispatch = { botId: bot.id, version: ticket.version, knowledgeIds: [] };
  return { home, configure, connectionId, start, stop, mode, calls, project, post, task, dispatch, board, waitFor };
}

test('a scheduled assignment survives restart once, pins selected knowledge and keeps rework separate', async t => {
  const f = await fixture(t);
  const selected = await f.post('knowledge', { title: '规范', content: '预约时版本' });
  await f.post('knowledge', { title: '未勾选', content: '其他资料' });
  const due = Date.now() + 1600;
  const request = {
    ...f.dispatch, knowledgeIds: [selected.id], operationId: randomUUID(), runAt: new Date(due).toISOString(),
  };
  const reservation = await f.task('schedule', request);
  assert.deepEqual(await f.task('schedule', request), reservation);
  await f.post('knowledge', { id: selected.id, title: selected.title, content: '后续版本' });
  await f.stop();
  assert.equal(f.calls('session/prompt').length, 0);
  await delay(Math.max(0, due - Date.now() + 50));
  await f.start();
  const first = await f.waitFor(b => b.tickets[0].status === 'review');
  assert.equal(first.schedules.length, 1);
  assert.equal(first.schedules[0].status, 'dispatched');
  assert.equal(first.assignments.length, 1);
  const [a] = first.assignments;
  assert.equal(a.hostId, 'acp');
  assert.equal(a.executionId, a.binding.runId);
  assert.equal(a.result.terminated, true);
  assert.deepEqual(a.knowledgeIds, [selected.id]);
  assert.equal(a.result.summary, '交付正文 ' + a.binding.sessionId);
  const [call] = f.calls('session/prompt');
  assert.ok(call.at >= due);
  assert.equal(call.cwd, f.project.workspace);
  assert.equal(f.calls('session/new')[0].params.cwd, f.project.workspace);
  assert.equal(call.params.sessionId, a.binding.sessionId);
  const text = call.params.prompt[0].text;
  for (const expected of ['准备上线', '核对手册', '列出差异', '仅检查格式', '预约时版本']) assert.ok(text.includes(expected));
  assert.doesNotMatch(text, /未勾选|其他资料|后续版本/);
  assert.deepEqual(await f.task('schedule', request), reservation);

  const version = first.tickets[0].version;
  const ticket = await f.task('review', { version, decision: 'rework', note: '补充样例' });
  const retry = { ...f.dispatch, version: ticket.version, operationId: randomUUID() };
  const next = await f.task('dispatch', retry);
  assert.deepEqual(await f.task('dispatch', retry), next);
  const second = await f.waitFor(b => b.tickets[0].status === 'review');
  assert.equal(second.assignments.length, 2);
  const [prior, current] = second.assignments;
  assert.equal(prior.status, 'rework');
  assert.deepEqual(prior.result, a.result);
  assert.equal(current.generation, 2);
  assert.notEqual(current.binding.sessionId, a.binding.sessionId);
  assert.notEqual(current.executionId, a.executionId);
  assert.equal(current.result.summary, '交付正文 ' + current.binding.sessionId);
  const prompts = f.calls('session/prompt');
  assert.equal(prompts.length, 2);
  assert.equal(f.calls('session/new').length, 2);
  assert.match(prompts[1].params.prompt[0].text, /补充样例/);
  assert.ok(prompts[1].params.prompt[0].text.includes(prior.result.summary));
  assert.doesNotMatch(prompts[1].params.prompt[0].text, /其他资料|后续版本/);
  await f.task('review', { version, decision: 'accept' }, 409);
  await f.task('review', { version: second.tickets[0].version, decision: 'accept' });
  assert.equal((await f.board()).tickets[0].status, 'accepted');
});

test('a failed session/new sends no prompt and releases the project for an explicit retry', async t => {
  const f = await fixture(t);
  f.mode('login');
  const request = { ...f.dispatch, operationId: randomUUID() };
  const original = await f.task('dispatch', request);
  const failed = await f.waitFor(b => b.assignments[0]?.status === 'failed');
  assert.equal(failed.tickets[0].status, 'backlog');
  assert.match(failed.assignments[0].warning, /登录|授权/);
  assert.equal(failed.assignments[0].result, null);
  assert.equal(f.calls('session/new').length, 1);
  assert.equal(f.calls('session/prompt').length, 0);
  f.mode('ok');
  assert.deepEqual(await f.task('dispatch', request), original);
  await f.task('dispatch', { ...f.dispatch, version: failed.tickets[0].version });
  const review = await f.waitFor(b => b.tickets[0].status === 'review');
  assert.deepEqual(review.assignments.map(a => a.status), ['failed', 'review']);
  assert.equal(review.assignments[1].generation, 2);
  assert.equal(f.calls('session/new').length, 2);
  assert.equal(f.calls('session/prompt').length, 1);
});

test('shutdown cancels an active ACP prompt and restart never duplicates it', async t => {
  const f = await fixture(t);
  f.mode('wait');
  await f.task('dispatch', f.dispatch);
  const running = await f.waitFor(b => b.assignments[0]?.status === 'running');
  const [call] = f.calls('session/prompt');
  assert.equal(call.params.sessionId, running.assignments[0].binding.sessionId);
  await f.stop();
  assert.throws(() => process.kill(call.pid, 0), { code: 'ESRCH' });
  assert.equal(f.calls('session/cancel')[0]?.params.sessionId, call.params.sessionId);
  await f.start();
  const held = await f.waitFor(b => b.assignments[0]?.warning);
  assert.equal(held.assignments[0].status, 'running');
  assert.equal(held.assignments[0].result, null);
  assert.equal(f.calls('session/prompt').length, 1);
});

test('a replacement client journal cannot take over an existing platform', async t => {
  const f = await fixture(t);
  await f.stop();
  const client = join(f.home, 'client');
  const saved = join(f.home, 'original-client');
  renameSync(client, saved);
  await assert.rejects(f.start(), /执行记录与平台不匹配/);
  assert.equal(f.calls('initialize').length, 1);
  assert.equal(f.calls('session/new').length, 0);

  // Restore the original journal, keeping the rejected one entirely separate.
  renameSync(client, join(f.home, 'replacement-client'));
  renameSync(saved, client);
  await f.start();
  await f.waitFor(b => b.connections[0].status === 'connected');
  await f.task('dispatch', f.dispatch);
  await f.waitFor(b => b.tickets[0].status === 'review');
  assert.equal(f.calls('session/prompt').length, 1);
});

test('a removed connection holds an overdue schedule until the user reconnects it', async t => {
  const f = await fixture(t);
  const due = Date.now() + 1600;
  const reservation = await f.task('schedule', { ...f.dispatch, runAt: new Date(due).toISOString() });
  await f.stop();
  await delay(Math.max(0, due - Date.now() + 50));
  for (const configured of [false, true]) {
    f.configure(configured);
    await f.start();
    await delay(1100); // Allow due work to run through a full scheduler tick.
    const held = await f.board();
    assert.equal(held.availableConnections.some(c => c.id === f.connectionId), configured);
    assert.equal(held.connections[0].status, 'offline');
    assert.equal(held.schedules[0].status, 'scheduled');
    assert.deepEqual(held.assignments, []);
    assert.equal(f.calls('session/new').length, 0);
    if (!configured) await f.stop();
  }
  await f.post('connections', { connectionId: f.connectionId });
  const review = await f.waitFor(b => b.tickets[0].status === 'review');
  assert.equal(review.schedules[0].id, reservation.id);
  assert.equal(review.schedules[0].status, 'dispatched');
  assert.equal(review.assignments.length, 1);
  assert.equal(f.calls('session/prompt').length, 1);
});
