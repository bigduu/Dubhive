import { afterEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openJournal } from '../apps/cli/journal.js';
import { daemon, execute, setup } from '../apps/cli/service.js';
import { sessionPool } from '../apps/cli/sessions.js';
import { localKey } from '../apps/cli/shared.js';
import { WORKSPACE_ID } from '../packages/resource-wire.js';
import { probeAcp } from '../packages/acp/index.js';

const cleanup = [];
test('ACP launch clears inherited checkout paths and uses the job working directory', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-clean-env-')));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, 'probe.mjs');
  writeFileSync(script, `
    import { createInterface } from 'node:readline';
    if (process.env.PWD !== process.cwd() || Object.keys(process.env).some(k =>
      /^(OLDPWD|GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_INDEX_FILE|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_PREFIX)$/i.test(k))) process.exit(2);
    for await (const line of createInterface({input: process.stdin})) {
      const { id, method } = JSON.parse(line);
      if (method === 'initialize') console.log(JSON.stringify({
        jsonrpc: '2.0', id, result: { protocolVersion: 1, agentInfo: { name:'probe', version:'1' } }
      }));
    }
  `);
  const keys = ['PWD', 'OLDPWD', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX'];
  const original = keys.map(k => process.env[k]);
  try {
    for (const key of keys) process.env[key] = '/previous-project';
    assert.equal((await probeAcp({ id:'custom', command:process.execPath, args:[script] }, root)).name, 'probe');
  } finally {
    keys.forEach((k, i) => { if (original[i] === undefined) delete process.env[k]; else process.env[k] = original[i]; });
  }
});
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

// Use the same process-level ACP protocol peer as the existing Client tests.
// All enrollment and report requests are real HTTP to a disposable receiver.
async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-shared-cli-')));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, 'original'), home = join(root, 'client'), config = join(root, 'config.json');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'home-only'), 'source');
  writeFileSync(config, JSON.stringify({
    harness: { id: 'custom', name: 'Local', command: process.execPath, args: [join(import.meta.dir, 'client-peer.js'), 'resumable'] },
    skills: [{ id: 'style', name: '格式', version: '1', text: '局部规则' }],
    mcp: [{ id: 'docs', name: '资料', tools: ['read'], command: process.execPath, args: ['--fixed'] }],
  }));
  const projectId = randomUUID(), requests = [];
  const state = { job: null };
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const action = new URL(request.url).pathname.split('/').at(-1);
      const body = await request.json();
      requests.push({ action, ...body });
      if (action === 'register') return Response.json({
        deviceId: randomUUID(), token: randomUUID(), projectId, projectName: '原项目',
      });
      if (action === 'report' && body.status === 'stopped' && state.stale) return Response.json({}, { status: 409 });
      if (action === 'poll' && body.executing) state.stale = false;
      if (action === 'poll' && body.executing && state.denied) return Response.json({}, { status: 403 });
      if (action === 'poll') return Response.json({ job: state.job });
      if (action === 'report' && body.status === 'completed') {
        if (body.id === state.job?.id) state.job = null;
        if (state.offline) return Response.json({}, { status: 503 });
      }
      return Response.json({ ok: true });
    },
  });
  cleanup.push(() => server.stop(true));
  let journal;
  function reopen() {
    journal?.close();
    return journal = openJournal(home);
  }
  cleanup.push(() => journal.close());
  await setup(reopen(), { server: server.url.origin, workspace, name: 'Machine', code: 'pair', config });
  const profile = journal.profile();
  const job = {
    id: 'first', bindingId: randomUUID(), projectId: randomUUID(), generation: 1, prompt: '任务',
    skills: [{ id: 'style', version: '1' }], mcp: [{ id: 'docs', tools: ['read'] }],
    nativeSessions: true, thread: { id: 'first', previousId: null, ticketId: 'ticket',
      botId: 'bot', botRevision: 1, runId: null, step: null },
  };
  return { root, home, workspace, requests, journal, reopen, profile, state, job };
}

const follow = job => ({ ...job, generation: job.generation + 1, id: randomUUID(),
  thread: { ...job.thread, previousId: job.id } });
const calls = cwd => readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

test('shared assignment identifiers, working files, providers and cold resumes stay local to each binding', async () => {
  const { home, workspace, requests, reopen, journal, profile, job } = await fixture();
  const pool = sessionPool();
  cleanup.push(() => pool.close());
  const second = { ...job, bindingId: randomUUID() };
  const other = { ...job, bindingId: randomUUID(), projectId: randomUUID() };
  const rebound = { ...job, bindingId: randomUUID(), projectId: profile.projectId };
  const source = { ...job, bindingId: undefined, projectId: profile.projectId };
  const spaces = new Set(), sessions = new Set();
  for (const task of [source, job, second, other, rebound]) {
    await execute(journal, profile, task, undefined, pool);
    const key = localKey(task.bindingId, task.id);
    const last = journal.previous(key);
    assert.equal(last.status, 'completed');
    sessions.add(last.sessionId);
    if (!task.bindingId) continue;
    const { slot } = journal.sharedWorkspace(key);
    const cwd = join(home, 'workspaces', slot);
    spaces.add(cwd);
    assert.equal(statSync(cwd).mode & 0o077, 0);
    assert(!existsSync(join(cwd, 'home-only')));
    const rows = calls(cwd);
    const opened = rows.find(row => row.method === 'session/new');
    assert.equal(opened.params.cwd, cwd);
    assert.deepEqual(opened.params.mcpServers.map(server => server.name), ['docs']);
    assert.match(rows.find(row => row.method === 'session/prompt').params.prompt[0].text, /局部规则/);
  }
  assert.equal(spaces.size, 4);
  assert.equal(sessions.size, 5);
  assert.equal(calls(workspace).filter(row => row.method === 'session/new').length, 1);
  const native = journal.previous(localKey(job.bindingId, job.id));
  const next = follow(job);
  await execute(journal, profile, next, undefined, pool);
  assert.equal(requests.at(-1).sessionId, native.sessionId);
  assert.equal(requests.at(-1).bindingId, job.bindingId);
  await pool.close();
  const cold = reopen();
  await execute(cold, cold.profile(), follow(next));
  assert.equal(requests.at(-1).sessionId, native.sessionId);
  assert.equal(requests.filter(row => row.sessionMode === 'loaded').length, 1);
  const resumed = calls([...spaces][0]).filter(row => row.method === 'session/resume');
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0].params.cwd, [...spaces][0]);
  assert.deepEqual(cold.profile(), profile);
  assert.equal(JSON.stringify(requests).includes(home), false);
}, 15000);

test('shared jobs reject unapproved Git access and borrowed or replaced workspaces', async () => {
  const { root, home, workspace, requests, journal, profile, job } = await fixture();
  for (const patch of [{ bindingId: undefined }, { bindingId: '../other' }, { projectId: WORKSPACE_ID },
    { bindingId: profile.deviceId },
    { projectId: 'other' }, { git: { mode: 'write' } }, { id: localKey(job.bindingId, job.id) }]) {
    await assert.rejects(execute(journal, profile, { ...job, ...patch }), /不匹配/);
  }
  await assert.rejects(execute(journal, { ...profile, git: {} }, { ...job, git: { mode: 'write' } }), /不匹配/);
  await assert.rejects(execute(journal, { ...profile, projectId: WORKSPACE_ID },
    { ...job, projectId: WORKSPACE_ID, bindingId: undefined }), /不匹配/);
  await execute(journal, profile, job);
  await assert.rejects(execute(journal, profile, { ...follow(job), projectId: randomUUID() }), /共享授权/);
  await execute(journal, profile, { ...follow(job), bindingId: randomUUID() });
  assert.equal(requests.at(-1).status, 'not_started');
  const { slot } = journal.sharedWorkspace(localKey(job.bindingId, job.id));
  const cwd = join(home, 'workspaces', slot);
  renameSync(cwd, join(root, 'moved'));
  symlinkSync(workspace, cwd, 'dir');
  await execute(journal, profile, follow(job));
  assert.equal(requests.at(-1).status, 'not_started');
  assert.equal(requests.filter(row => row.action === 'start').length, 1);
  assert.equal(calls(workspace).some(row => row.method === 'session/prompt'), false);
});

test('explicit loss of the physical registration interrupts the active session and keeps its binding on the receipt', async () => {
  const { home, requests, state, journal, profile, job } = await fixture();
  await execute(journal, profile, job);
  const { slot } = journal.sharedWorkspace(localKey(job.bindingId, job.id));
  const cwd = join(home, 'workspaces', slot);
  writeFileSync(join(cwd, 'mode'), 'wait');
  state.job = follow(job);
  const controller = new AbortController();
  await daemon(journal, profile, AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]), {
    wait: async () => {
      if (calls(cwd).filter(row => row.method === 'session/prompt').length === 2) state.denied = true;
      if (requests.some(r => r.status === 'stopped')) controller.abort();
      await Bun.sleep(20);
    },
  });
  assert(controller.signal.aborted);
  const stopped = requests.find(r => r.status === 'stopped');
  assert.equal(stopped.id, state.job.id);
  assert.equal(stopped.bindingId, job.bindingId);
  assert.deepEqual(journal.pending(), []);
}, 10000);

test('pending stop synchronizes the original grant before retrying a refused receipt', async () => {
  const { journal, job, reopen, requests, state } = await fixture();
  const { id, generation, bindingId } = job;
  const receipt = { id, generation, bindingId, claimId: journal.claim(job).claimId, status: 'stopped' };
  journal.finish(receipt);
  state.stale = true;
  const cold = reopen(), controller = new AbortController();
  await daemon(cold, cold.profile(), AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]), {
    log: message => assert.fail(message),
    wait: async () => controller.abort(),
  });
  const calls = requests.filter(r => ['poll', 'report'].includes(r.action));
  assert.deepEqual(calls.map(r => r.action), ['report', 'poll', 'report', 'poll']);
  assert.deepEqual(calls[1].executing, { id, generation, bindingId });
  assert.deepEqual(calls[1].nativeProjects, []);
  assert.deepEqual(calls[2], { action: 'report', ...receipt });
  assert.deepEqual(cold.pending(), []);
});

test('shared heartbeat, progress, interruption and durable report replay retain the original binding', async () => {
  const { requests, state, journal, profile, job, reopen } = await fixture();
  const interrupted = { ...job, id: 'interrupted', bindingId: randomUUID() };
  const claim = journal.claim(interrupted);
  journal.bind(claim.id, 'bound-session');
  state.offline = true;
  await assert.rejects(execute(journal, profile, job), { status: 503 });
  const pending = journal.pending()[0];
  assert.equal(pending.bindingId, job.bindingId);
  const cold = reopen();
  state.offline = false;
  state.job = follow(job);
  const controller = new AbortController();
  await daemon(cold, cold.profile(), AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]), {
    wait: async () => {
      if (state.job === null) controller.abort();
      await Bun.sleep(12);
    },
  });
  assert(controller.signal.aborted);
  assert.deepEqual(cold.pending(), []);
  const receipts = requests.filter(r => r.action === 'report' && r.id === job.id && r.status === 'completed');
  assert.equal(receipts.length, 2);
  assert.deepEqual(receipts[0], receipts[1]);
  const unknown = requests.find(r => r.status === 'unknown');
  assert.equal(unknown.bindingId, interrupted.bindingId);
  assert.equal(unknown.id, interrupted.id);
  assert.equal(unknown.sessionId, 'bound-session');
  const polls = requests.filter(r => r.action === 'poll');
  assert(polls.length && polls.every(r => r.sharedProjects === true && r.sameProjectBindings === true));
  assert(polls.some(r => r.executing?.bindingId === job.bindingId));
  for (const action of ['start', 'progress', 'report']) {
    const rows = requests.filter(r => r.action === action && r.id !== interrupted.id);
    assert(rows.length && rows.every(r => r.bindingId === job.bindingId));
  }
}, 10000);
