import { afterEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configure, enableDiscovery, metadata, scan } from '../apps/cli/local.js';
import { openJournal } from '../apps/cli/journal.js';
import { sessionPool } from '../apps/cli/sessions.js';
import { daemon, execute, setup } from '../apps/cli/service.js';
import { runAcp } from '../packages/acp/index.js';

const peer = join(import.meta.dir, 'client-peer.js');
const cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function until(predicate) {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    assert(Date.now() < deadline, 'Timed out waiting for the scripted peer or CLI');
    await Bun.sleep(15);
  }
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive client-')));
  const home = join(root, 'private'), workspace = join(root, '项目');
  const config = join(root, 'local.json');
  mkdirSync(workspace);
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const job = { id: 'assignment', projectId: 'project', generation: 1, prompt: '任务正文', skills: [], mcp: [], started: false };
  const calls = method => {
    const path = join(workspace, 'calls');
    const lines = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : [];
    return lines.filter(Boolean).map(line => JSON.parse(line)).filter(row => !method || row.method === method);
  };
  const state = { requests: [], job, nextFailure: null };
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const action = new URL(request.url).pathname.slice('/api/client/'.length);
      const body = await request.json();
      state.requests.push({ action, body, authorization: request.headers.get('authorization') });
      if (action === 'register') return Response.json({
        deviceId: 'device', token: 'private-token', projectId: 'project', projectName: '项目名称',
      });
      if (action === 'poll') return Response.json({ job: state.job, ...state.poll });
      if (action === 'start') job.started = true;
      if (state.nextFailure === (body.status ?? action) || (state.holdReceipts && body.status === 'completed')) {
        state.nextFailure = null;
        return Response.json({ error: 'private diagnostic' }, { status: state.failureStatus ?? 503 });
      }
      return Response.json({ ok: true });
    },
  });
  cleanup.push(() => server.stop(true));
  const options = { server: server.url.origin, workspace, name: 'Mac', code: 'single-use', config };
  const mode = value => writeFileSync(join(workspace, 'mode'), value);
  const byAction = action => state.requests.filter(r => r.action === action).map(r => r.body);
  const reports = () => byAction('report');
  let journal;
  function reopen() {
    journal?.close();
    journal = openJournal(home);
    return journal;
  }
  cleanup.push(() => journal?.close());
  return { root, home, workspace, config, options, job, state, calls, mode, byAction, reports, reopen };
}

function localConfig() {
  return {
    harness: { name: 'Local ACP', command: process.execPath, args: [peer, 'scripted'] },
    skills: [{ id: 'text', name: '格式', version: 'v1', text: '本机指引' }],
    mcp: [{ id: 'docs', name: '文档', tools: ['read', 'list'], command: process.execPath, args: ['--fixed'] }],
  };
}

test('compiled CLI registers Bamboo, enforces one daemon, and replays only the undelivered receipt', async () => {
  const { root, home, config, workspace, options, calls, state, byAction, reports } = fixture();
  const cli = join(root, 'dubhive'), bamboo = join(root, 'bamboo.js');
  const build = Bun.spawnSync([process.execPath, 'build', join(import.meta.dir, '../apps/cli/index.js'), '--compile', '--outfile', cli]);
  assert.equal(build.exitCode, 0, build.stderr.toString());
  writeFileSync(bamboo, '#!' + process.execPath + '\n' + readFileSync(peer, 'utf8'), { mode: 0o700 });
  writeFileSync(config, JSON.stringify({ skills: localConfig().skills }));
  function launch(...args) {
    const child = Bun.spawn([cli, ...args], {
      cwd: root, stdin: args.includes('--code-stdin') ? 'pipe' : 'ignore', stdout: 'pipe', stderr: 'pipe',
      env: { HOME: root, PATH: '/no/executables', DUBHIVE_CLIENT_HOME: home, DUBHIVE_TEST: 'private' },
    });
    cleanup.push(async () => {
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
    });
    return child;
  }
  async function invoke(...args) {
    const child = launch(...args);
    if (args.includes('--code-stdin')) {
      child.stdin.write('-other\n');
      child.stdin.end();
    }
    const output = await new Response(child.stdout).text() + await new Response(child.stderr).text();
    assert.equal(await child.exited, 0, output);
    assert(!output.includes(root) && !output.includes('private-token') && !output.includes('single-use'));
    return output;
  }
  await invoke('setup', '--server', options.server, '--code', options.code, '--name', 'Mac', '--workspace', workspace,
    '--bamboo', bamboo, '--config', config);
  assert.equal(statSync(join(home, 'client.sqlite')).mode & 0o077, 0);
  assert.deepEqual(byAction('register'), [{
    name: 'Mac', code: options.code, workspace: '项目', harness: 'Bamboo ACP', supportsMcp: false, mcp: [],
    defaultHarnessId: 'bamboo', harnesses: [{ id:'bamboo', name:'Bamboo ACP', status:'ready', supportsMcp:false,
      capabilities:{ model:true, nativeProject:'none', resume:false } }],
    skills: [{ id: 'text', name: '格式', version: 'v1' }],
  }]);
  const alias = join(root, 'alias');
  symlinkSync(workspace, alias, 'dir');
  await invoke('setup', '--profile', 'other', '--server', options.server, '--code-stdin', '--workspace', alias, '--bamboo', bamboo);
  assert.equal(byAction('register').at(-1).code, '-other');
  assert.match(await invoke('--profile', 'other', 'status'), /设备/);
  assert.equal(statSync(join(home, 'profiles', 'other', 'client.sqlite')).mode & 0o077, 0);
  state.holdReceipts = true;
  let child = launch('daemon', 'start');
  await until(() => reports().length >= 2);
  assert.match(await invoke('status'), /回执待确认/);
  const competing = launch('daemon', 'start');
  assert.equal(await competing.exited, 1);

  const other = launch('daemon', 'start', '--profile=other');
  assert.equal(await other.exited, 1);
  assert.match(await new Response(other.stderr).text(), /工作区已被/);
  state.job = null;
  child.kill('SIGTERM');
  await child.exited;
  const attempts = reports().length;
  const polls = byAction('poll').length;
  state.holdReceipts = false;
  child = launch('daemon', 'start');
  await until(() => reports().length > attempts && byAction('poll').length > polls);
  child.kill('SIGTERM');
  assert.equal(await child.exited, 0);
  for (const repeated of reports().slice(2)) assert.deepEqual(reports()[1], repeated);
  const [{ claimId }] = byAction('start');
  const [{ sessionId }] = calls('session/prompt');
  assert.equal(reports()[0].sessionId, sessionId);
  assert.equal(reports()[0].status, 'running');
  assert.equal(reports()[1].summary, '第一行\n第二行 ' + sessionId);
  assert(reports().every(row => row.claimId === claimId));
  assert(calls().every(row => row.inherited.length === 0 && row.argv.join() === 'acp,--isolated'));
  assert.equal(calls('session/prompt').length, 1);
  assert(state.requests.every(r => r.authorization === (r.action === 'register' ? null : 'Bearer private-token')));
  assert.doesNotMatch(await invoke('status'), /回执待确认/);
}, 25000);

test('a lost start receipt reuses the claim, sends local Skill text and only selected MCP argv', async () => {
  const { config, options, workspace, job, calls, state, byAction, reports, reopen } = fixture();
  writeFileSync(config, JSON.stringify(localConfig()));
  let journal = reopen();
  await setup(journal, options);
  const profile = journal.profile();
  assert(!JSON.stringify(byAction('register')).includes('本机指引'));
  assert(!JSON.stringify(byAction('register')).includes(process.execPath));
  job.skills = [{ id: 'text', version: 'v1' }];
  job.mcp = [{ id: 'docs', tools: ['list', 'read'], command: '/remote', args: ['remote'] }];
  job.command = '/remote';
  state.nextFailure = 'start';
  await assert.rejects(execute(journal, profile, job), { status: 503 });
  assert.equal(calls('session/new').length, 0);
  journal = reopen();
  await execute(journal, profile, job);
  await execute(journal, profile, job);
  assert.deepEqual(byAction('start')[0], byAction('start')[1]);
  assert.equal(byAction('start').length, 2);
  assert.deepEqual(calls('session/new')[0].params, {
    cwd: workspace, mcpServers: [{ name: 'docs', command: realpathSync(process.execPath), args: ['--fixed'], env: [] }],
  });
  assert.equal(calls('session/prompt').length, 1);
  assert.match(calls('session/prompt')[0].params.prompt[0].text, /本机指引\n\n任务正文/);
  assert.deepEqual(reports().map(r => r.status), ['running', 'completed']);
});

test('failed progress requests do not replace, block or retry delivery and unknown receipts', async () => {
  const { config, options, job, state, mode, byAction, reports, reopen } = fixture();
  writeFileSync(config, JSON.stringify(localConfig()));
  const journal = reopen();
  await setup(journal, options);
  for (const id of ['progress', 'partial']) {
    mode(id);
    state.nextFailure = 'progress';
    await execute(journal, journal.profile(), { ...job, id, started: false });
    await until(() => state.nextFailure === null);
  }
  assert.deepEqual(reports().map(r => r.status), ['running', 'completed', 'running', 'unknown']);
  const sent = byAction('progress');
  assert.deepEqual(sent.map(frame => frame.id), ['progress', 'partial']);
  assert(!JSON.stringify(sent).match(/private|other session|任务正文/));
  assert.deepEqual(journal.pending(), []);
});

test('preflight refuses changed bindings, skills, partial MCP, unsupported Bamboo and absent claims', async () => {
  const { config, workspace, options, job, calls, byAction, reports, reopen } = fixture();
  writeFileSync(config, JSON.stringify(localConfig()));
  const journal = reopen();
  await setup(journal, options);
  const profile = journal.profile();
  await assert.rejects(execute(journal, profile, { ...job, projectId: 'other' }), /不匹配/);
  await assert.rejects(execute(journal, profile, { ...job, started: true }), /原领取记录/);
  await execute(journal, profile, { ...job, id: 'skill', skills: [{ id: 'text', version: 'v2' }] });
  await execute(journal, profile, { ...job, id: 'partial', mcp: [{ id: 'docs', tools: ['list'] }] });
  await execute(journal, { ...profile, supportsMcp: false },
    { ...job, id: 'bamboo', mcp: [{ id: 'docs', tools: ['read', 'list'] }] });
  renameSync(workspace, workspace + '-old');
  mkdirSync(workspace);
  await execute(journal, profile, { ...job, id: 'moved' });
  assert.equal(reports().length, 4);
  assert(reports().every(r => r.claimId && r.status === 'not_started' && r.notice));
  assert.equal(byAction('start').length, 0);
  assert.equal(calls().length, 0);
});

test('login failure and explicit refusal release unstarted jobs, a lost running receipt stays unknown', async () => {
  const { config, options, job, mode, calls, state, reports, reopen } = fixture();
  writeFileSync(config, JSON.stringify(localConfig()));
  const journal = reopen();
  await setup(journal, options);
  const profile = journal.profile();
  mode('login');
  await execute(journal, profile, job);
  mode('ok');
  state.nextFailure = 'running';
  await execute(journal, profile, { ...job, id: 'second', started: false });
  state.nextFailure = 'running';
  state.failureStatus = 409;
  await execute(journal, profile, { ...job, id: 'third', started: false });
  assert.deepEqual(reports().map(r => r.status), ['not_started', 'running', 'unknown', 'running', 'not_started']);
  assert.equal(calls('session/prompt').length, 0);
  assert(!JSON.stringify(reports()).includes('private diagnostic'));
});

test('restart after a bound session reports unknown before polling even if access was revoked', async () => {
  const { config, options, job, state, calls, byAction, reports, reopen } = fixture();
  writeFileSync(config, JSON.stringify(localConfig()));
  let journal = reopen();
  await setup(journal, options);
  const { claimId } = journal.claim(job);
  journal.bind(job.id, 'original-session');
  journal = reopen();
  state.job = { ...job, prompt: '', revoked: true, started: true };
  const controller = new AbortController();
  const loop = daemon(journal, journal.profile(), controller.signal);
  try {
    await until(() => byAction('poll').length > 0);
  } finally {
    controller.abort();
    await loop;
  }
  assert.equal(reports()[0].status, 'unknown');
  assert.equal(reports()[0].sessionId, 'original-session');
  assert.equal(reports()[0].claimId, claimId);
  assert.equal(calls('session/new').length, 0);
});

test('ACP cancels approvals, discards incomplete turns and releases a cancelled peer', async () => {
  const { workspace, mode, calls } = fixture();
  const run = options => runAcp(localConfig().harness, workspace, 'task', options);
  mode('approve');
  await assert.rejects(run(), { code: 'ACP_PERMISSION' });
  assert.deepEqual(calls().find(c => c.id === 'approval').result, { outcome: { outcome: 'cancelled' } });
  mode('partial');
  await assert.rejects(run(), { code: 'ACP_INCOMPLETE' });
  mode('lost');
  await assert.rejects(run(), { code: 'ACP_DISCONNECTED' });
  mode('wait');
  await assert.rejects(run({ timeoutMs: 600 }), { code: 'ACP_TIMEOUT' });
  const last = calls().at(-1);
  assert.equal(last.method, 'session/cancel');
  assert.throws(() => process.kill(last.pid, 0), { code: 'ESRCH' });
});

test('one client pins a distinct harness per assignment and rejects unavailable or substituted targets', async () => {
  const { root, workspace, options, calls, mode, job, reports, reopen, config } = fixture();
  const journal = reopen();
  const bin = join(root, 'bin');
  mkdirSync(bin);
  for (const name of ['bamboo', 'codex-acp']) {
    writeFileSync(join(bin, name), '#!' + process.execPath + '\n' + readFileSync(peer, 'utf8'), { mode: 0o700 });
  }
  writeFileSync(config, JSON.stringify(localConfig()));
  const profile = { ...await configure(options), projectId: job.projectId, server: options.server };
  const paths = { home: root, path: bin, systemDirs: [] };
  await assert.rejects(enableDiscovery(profile, paths), /单一 Bamboo/);
  const legacy = { ...profile, harness: { name: 'Bamboo ACP', command: join(root, 'older'), args: ['acp'] } };
  const enabled = await enableDiscovery(legacy, paths);
  assert.equal(enabled.harness.name, 'Bamboo ACP');
  assert.deepEqual(enabled.harness.args, ['acp', '--isolated']);
  Object.assign(profile, await scan(profile, paths));
  journal.register(profile);
  assert.equal(profile.defaultHarnessId, 'bamboo');
  const published = metadata(profile);
  assert.equal(published.harnesses.length, 6);
  assert.deepEqual(published.harnesses.slice(0, 2).map(r => r.supportsMcp), [false, true]);
  assert(!JSON.stringify(published).includes(root));
  const dispatch = (id, harnessId, mcp = []) => execute(journal, profile, { ...job, id, harnessId, started: false, mcp });
  const mcp = [{ id: 'docs', tools: ['list', 'read'] }];
  await dispatch('first', 'codex', mcp);
  await dispatch('second', 'bamboo');
  await dispatch('third', 'bamboo', mcp);
  await dispatch('fourth', 'kimi');
  await dispatch('fifth', '/tmp/unregistered');
  assert.deepEqual(reports().map(row => row.status),
    ['running', 'completed', 'running', 'completed', 'not_started', 'not_started', 'not_started']);
  assert.deepEqual(calls('session/new').map(row => row.argv), [[], ['acp', '--isolated']]);
  const replay = { ...job, started: false, id: 'pinned', harnessId: 'codex' };
  journal.claim(replay);
  assert.throws(() => journal.claim({ ...replay, harnessId: 'bamboo' }), /已变更/);
  mode('login');
  await dispatch('login', 'codex');
  assert.equal(journal.profile().harnesses.find(item => item.id === 'codex').status, 'login_required');
  await dispatch('blocked', 'codex');
  assert.equal(calls('session/new').length, 3);
  rmSync(join(bin, 'bamboo'));
  await assert.rejects(enableDiscovery(legacy, paths), /原登记已保留/);
  // The service manager does not necessarily inherit the login shell's PATH.
  const restarted = await scan(profile, { ...paths, path: '' });
  assert.equal(restarted.harnesses[1].status, 'login_required');
  const rescanned = await scan(profile, { ...paths, path: '', verifyId: '' });
  assert.equal(rescanned.defaultHarnessId, 'bamboo');
  assert.equal(rescanned.harness.status, 'missing');
  assert.equal(rescanned.harnesses[1].status, 'ready');
});

function resumableConfig() {
  const config = localConfig();
  config.harness.args[1] = 'resumable';
  return JSON.stringify(config);
}

test('only the latest authorized turn reuses a peer, a daemon restart reopens the same native session', async () => {
  const { config, options, job, calls, byAction, reports, reopen } = fixture();
  writeFileSync(config, resumableConfig());
  let journal = reopen();
  await setup(journal, options);
  const profile = journal.profile();
  const sessions = sessionPool();
  cleanup.push(() => sessions.close());
  const thread = { id: job.id, previousId: null, ticketId: 'ticket', botId: 'bot', botRevision: 1, runId: null, step: null };
  const start = { ...job, thread, nativeSessions: true, skills: [{ id: 'text', version: 'v1' }] };
  const next = (id, previousId, generation, instruction) => ({ ...start, id, generation, instruction,
    prompt: instruction, thread: { ...thread, previousId } });
  const send = task => execute(journal, profile, task, undefined, sessions);
  await send(start);
  const first = journal.previous(thread.id);
  const follow = next('next', job.id, 2, '补上遗漏的检查');
  await send(follow);
  await send(follow);
  const running = () => reports().filter(r => r.status === 'running');
  assert.deepEqual(running().map(r => r.sessionMode), ['new', 'resumed']);
  assert(byAction('start').every(row => row.sessions && row.nativeSessions));
  assert(running().every(row => row.resumable));
  assert.match(calls('session/prompt')[0].params.prompt[0].text, /本机指引/);
  assert.equal(calls('session/new').length, 1);
  assert.equal(calls('session/prompt').length, 2);
  assert.equal(calls('session/prompt')[1].params.prompt[0].text, follow.prompt);
  assert.equal(journal.previous(thread.id).sessionId, first.sessionId);
  const third = next('third', 'next', 3, '请整理检查结果');
  const mutations = [
    { previousId: job.id }, { botRevision: 2 }, { botId: 'other' }, { ticketId: 'other' },
    { runId: 'another', step: 0 }, { id: 'foreign' }, { previousId: null },
  ];
  for (const [i, change] of mutations.entries()) {
    await send({ ...third, id: 'tamper' + i, thread: { ...third.thread, ...change } });
    assert.equal(reports().at(-1).status, 'not_started');
  }
  await send({ ...third, id: 'resources', skills: [] });
  assert.equal(reports().at(-1).status, 'not_started');
  assert.equal(calls('session/prompt').length, 2);
  await sessions.close();
  journal = reopen();
  await send(third);
  assert.equal(calls('session/new').length, 1);
  assert.equal(calls('session/resume').length, 1);
  assert.equal(calls('session/resume')[0].params.sessionId, first.sessionId);
  assert.notEqual(calls('session/new')[0].pid, calls('session/resume')[0].pid);
  assert.equal(running().at(-1).sessionMode, 'loaded');
  assert.equal(running().at(-1).sessionId, first.sessionId);
  assert.equal(calls('session/prompt').at(-1).params.prompt[0].text, third.instruction);
  await send(next('fourth', third.id, 4, '再继续'));
  assert.equal(running().at(-1).sessionMode, 'resumed');
  assert.equal(calls('session/new').length, 1);
});

test('an unacknowledged turn cannot be branched or replaced during receipt replay', async () => {
  const { config, options, job, calls, state, reports, reopen } = fixture();
  writeFileSync(config, JSON.stringify(localConfig()));
  const journal = reopen();
  await setup(journal, options);
  const profile = journal.profile();
  const thread = { id: job.id, previousId: null, ticketId: 'ticket', botId: 'bot', botRevision: 1, runId: null, step: null };
  state.nextFailure = 'completed';
  await assert.rejects(execute(journal, profile, { ...job, thread }), { status: 503 });
  await execute(journal, profile, { ...job, id: 'next', started: false, generation: 2,
    thread: { ...thread, previousId: thread.id } });
  assert.equal(reports().at(-1).status, 'not_started');
  assert.equal(journal.pending().length, 1);
  assert.equal(calls('session/prompt').length, 1);
});

test('the daemon releases idle peers on eviction, expiry and shutdown', async () => {
  const sessions = sessionPool({ limit: 1, idleMs: 25 });
  const closed = [];
  const store = id => sessions.release({ id, scope: 's' }, { assignmentId: id, sessionId: id,
    peer: { alive: true, async close() { closed.push(id); } },
    directory: { async clear() {}, async close() { closed.push(id + '.git'); } } });
  await store('evicted');
  await store('expired');
  assert.deepEqual(closed, ['evicted', 'evicted.git']);
  await until(() => closed.includes('expired.git'));
  await store('shutdown');
  await sessions.close();
  assert.deepEqual(closed, ['evicted', 'evicted.git', 'expired', 'expired.git', 'shutdown', 'shutdown.git']);
});

test('a broken checkout lease and a replaced launcher both retire the idle peer', async () => {
  const retired = [], notices = [];
  const sessions = sessionPool({ log: message => notices.push(message) });
  const turn = { id: 'thread', scope: 'scope', launcher: 'v1', last: { id: 'old', sessionId: 'sid' } };
  const entry = id => ({
    assignmentId: 'old', sessionId: 'sid',
    peer: { alive: true, async close() { retired.push(id); } },
  });
  await sessions.release(turn, { ...entry('dirty'), directory: {
    async clear() { throw new Error('private diagnostic'); }, async close() { retired.push('dir'); },
  } });
  assert.equal(await sessions.acquire(turn), undefined);
  assert.deepEqual(retired, ['dirty', 'dir']);
  assert.equal(notices.length, 1);
  assert(!notices[0].includes('private diagnostic'));
  await sessions.release(turn, entry('old'));
  assert.equal(await sessions.acquire({ ...turn, launcher: 'v2' }), undefined);
  assert.equal(retired.at(-1), 'old');
  await sessions.close();
});

test('peer death during preparation restores once before binding, never after binding', async () => {
  const { config, options, job, calls, mode, reports, reopen } = fixture();
  writeFileSync(config, resumableConfig());
  const journal = reopen();
  await setup(journal, options);
  const profile = journal.profile(), pool = sessionPool();
  cleanup.push(() => pool.close());
  const thread = { id: job.id, previousId: null, ticketId: 'ticket', botId: 'bot', botRevision: 1, runId: null, step: null };
  const send = (id, previousId, generation) => execute(journal, profile, {
    ...job, id, generation, started: false, nativeSessions: true, thread: { ...thread, previousId },
  }, undefined, pool);
  await send(job.id, null, 1);
  const acquire = pool.acquire;
  pool.acquire = async turn => {
    const entry = await acquire(turn);
    await entry.peer.close();
    return entry;
  };
  await send('second', job.id, 2);
  assert.equal(reports().at(-2).sessionMode, 'loaded');
  assert.equal(reports().at(-1).status, 'completed');
  mode('lost');
  await send('third', 'second', 3);
  assert.equal(reports().at(-2).sessionMode, 'loaded');
  assert.equal(reports().at(-1).status, 'unknown');
  assert.equal(calls('session/new').length, 1);
  assert.equal(calls('session/resume').length, 2);
  assert.equal(calls('session/prompt').length, 3);
});

test('idle timeout retires the process but not the local session, or the next prompt', async () => {
  const { config, options, job, calls, reports, reopen, home } = fixture();
  writeFileSync(config, resumableConfig());
  const journal = reopen();
  await setup(journal, options);
  const profile = journal.profile(), pool = sessionPool({ idleMs: 30 });
  cleanup.push(() => pool.close());
  const thread = { id: job.id, previousId: null, ticketId: 'ticket', botId: 'bot', botRevision: 1, runId: null, step: null };
  const first = { ...job, thread, nativeSessions: true };
  await execute(journal, profile, first, undefined, pool);
  const saved = journal.previous(thread.id);
  const root = join(home, 'sessions', saved.slot);
  assert.equal(statSync(root).mode & 0o077, 0);
  const pid = calls('session/new')[0].pid;
  await until(() => {
    try { process.kill(pid, 0); return false; }
    catch (error) { return error.code === 'ESRCH'; }
  });
  assert.equal(readFileSync(join(root, 'profile', 'native-session'), 'utf8'), saved.sessionId);
  await execute(journal, profile, { ...first, id: 'repair', generation: 3, prompt: '最新反馈',
    thread: { ...thread, previousId: first.id } }, undefined, pool);
  assert.equal(reports().at(-2).sessionMode, 'loaded');
  assert.equal(reports().at(-1).sessionId, saved.sessionId);
  assert.equal(calls('session/prompt').at(-1).params.prompt[0].text, '最新反馈');
  assert.equal(calls('session/new').length, 1);
  assert.equal(calls('session/resume').length, 1);
  assert(!JSON.stringify(reports()).includes(saved.slot));
});

for (const reason of ['missing', 'symlink', 'corrupt', 'unsupported', 'legacy']) {
  test('cold ' + reason + ' storage cannot silently start another conversation', async () => {
    const { config, options, job, calls, reports, reopen, home, root } = fixture();
    writeFileSync(config, reason === 'unsupported' ? JSON.stringify(localConfig()) : resumableConfig());
    const journal = reopen();
    await setup(journal, options);
    const profile = journal.profile();
    const thread = { id: job.id, previousId: null, ticketId: 'ticket', botId: 'bot', botRevision: 1, runId: null, step: null };
    const start = { ...job, thread, nativeSessions: reason !== 'legacy' };
    await execute(journal, profile, start);
    const saved = journal.previous(job.id);
    if (reason !== 'legacy') {
      const storage = join(home, 'sessions', saved.slot, 'profile');
      if (reason === 'missing') rmSync(storage, { recursive: true });
      if (reason === 'symlink') {
        renameSync(storage, join(root, 'other'));
        symlinkSync(join(root, 'other'), storage);
      }
      if (reason === 'corrupt') writeFileSync(join(storage, 'native-session'), 'wrong-sid');
    }
    await execute(journal, profile, { ...start, id: 'next', generation: 2, nativeSessions: true,
      thread: { ...thread, previousId: job.id }, prompt: '不应发送' });
    assert.equal(reports().at(-1).status, 'not_started');
    assert.equal(calls('session/new').length, 1);
    assert.equal(calls('session/prompt').length, 1);
    assert.equal(calls('session/resume').length, reason === 'corrupt' ? 1 : 0);
    assert.equal(journal.previous(job.id).id, start.id);
  });
}

test('remote discovery runs once with no server-supplied options and acknowledges the next idle poll', async () => {
  const { config, options, state, byAction, reopen } = fixture();
  writeFileSync(config, JSON.stringify(localConfig()));
  const journal = reopen();
  await setup(journal, options);
  const profile = journal.profile();
  const bamboo = { id: 'bamboo', name: 'Bamboo', status: 'ready', supportsMcp: false };
  journal.updateHarnesses(profile, { harnesses: [bamboo], defaultHarnessId: bamboo.id });
  const refreshId = crypto.randomUUID();
  state.job = null;
  state.poll = { refreshId, command: 'ignored', verifyId: 'ignored' };
  const controller = new AbortController();
  const calls = [];
  await daemon(journal, profile, controller.signal, {
    discover: async (...args) => {
      calls.push(args);
      return { harnesses: [{ ...bamboo, version: '2.1' }] };
    },
    wait: async () => { if (byAction('poll').length === 3) controller.abort(); },
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [profile]);
  const [first, next] = byAction('poll');
  assert.equal(first.supportsRefresh, true);
  assert.equal(first.refreshed, undefined);
  assert.equal(next.refreshed, refreshId);
  const restarted = reopen().profile();
  assert.equal(restarted.refreshed, refreshId);
  assert.equal(restarted.harnesses[0].version, '2.1');
  assert.equal(next.harnesses[0].version, '2.1');
});
