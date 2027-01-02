import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionHome } from '../packages/acp/session-home.js';
import { nativeLauncher, nativeProfile } from '../apps/cli/sessions.js';
import { probeAcp, runAcp } from '../packages/acp/index.js';

// The stand-in writes realistic history files. No installed harness or login
// is required. Only disposable fixture paths are intentionally recorded.
const peer = `
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
const env = process.env;
const kind = process.argv[2];
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    const prior = existsSync(join(env.CODEX_HOME, 'sessions')) || existsSync(join(env.CLAUDE_CONFIG_DIR, 'projects'));
    const dirs = ['CODEX_HOME','CODEX_SQLITE_HOME','CLAUDE_CONFIG_DIR','KIMI_CODE_HOME','KIMI_SHARE_DIR','QODER_HOME',
      'ZCODE_HOME','BAMBOO_DATA_DIR','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME','XDG_CONFIG_HOME','TMPDIR','USERPROFILE'];
    appendFileSync('roots', JSON.stringify({ home: env.HOME, restricted: !(statSync(env.HOME).mode & 0o077), prior,
      scoped: dirs.every(key => env[key] === env.HOME || env[key].startsWith(env.HOME + '/')) }) + '\\n');
    const dir = join(kind === 'claude' ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME, kind === 'claude' ? 'projects' : 'sessions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'history'), 'private');
    console.log(JSON.stringify({ jsonrpc:'2.0', id, result:{ protocolVersion:1 } }));
  } else if (method === 'session/new') {
    if (kind === 'claude' && params?._meta?.claudeCode?.options?.persistSession !== false) process.exit(2);
    console.log(JSON.stringify({ jsonrpc:'2.0', id, result:{ sessionId:'unique' } }));
  } else if (method === 'session/prompt') {
    if (kind === 'error') process.exit(3);
    console.log(JSON.stringify({ jsonrpc:'2.0', method:'session/update', params: { sessionId:'unique',
      update:{ sessionUpdate:'agent_message_chunk', content:{ type:'text', text:'ok' } } } }));
    console.log(JSON.stringify({ jsonrpc:'2.0', id, result:{ stopReason:'end_turn' } }));
  }
}`;

test('ACP probes and concurrent jobs discard private homes on success and peer failure', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-isolation-test-')));
  try {
    const script = join(cwd, 'peer.js');
    writeFileSync(script, peer);
    const client = id => ({ id, command: process.execPath, args: [script, id] });
    await probeAcp(client('custom'), cwd);
    const completed = await Promise.all(['codex', 'codex', 'claude', 'kimi', 'zcode', 'qoder', 'custom'].map(
      id => runAcp(client(id), cwd, 'task')));
    assert(completed.every(row => row.text === 'ok'));
    await assert.rejects(runAcp(client('error'), cwd, 'task'));
    const rows = readFileSync(join(cwd, 'roots'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, 9);
    assert.equal(new Set(rows.map(row => row.home)).size, 9);
    assert(rows.every(row => row.scoped && !row.prior && row.restricted && !existsSync(row.home)));
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('a durable profile keeps native state across peers, and detaches login links and scratch files', async () => {
  const client = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-native-home-')));
  const original = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = client;
    writeFileSync(join(client, 'auth.json'), 'fixture');
    const profile = await nativeProfile(client, {}, join(client, 'workspace'), 'codex');
    const launch = () => sessionHome({ id: 'codex' }, undefined, profile.storage);
    const first = await launch();
    const auth = join(first.env.CODEX_HOME, 'auth.json');
    const saved = join(first.env.CODEX_HOME, 'native-state');
    assert.equal(realpathSync(auth), join(client, 'auth.json'));
    writeFileSync(saved, 'native');
    await first.close();
    assert(!existsSync(auth) && !existsSync(first.env.TMPDIR));
    assert.equal(readFileSync(saved, 'utf8'), 'native');
    const second = await launch();
    assert.equal(second.env.CODEX_HOME, first.env.CODEX_HOME);
    assert.notEqual(second.env.TMPDIR, first.env.TMPDIR);
    assert.equal(realpathSync(auth), join(client, 'auth.json'));
    await second.close();
    assert(!existsSync(auth));
    assert.equal(readFileSync(join(client, 'auth.json'), 'utf8'), 'fixture');
    // A killed ACP process can leave its mount in place. A new account
    // without that file must neither inherit it nor silently overwrite it.
    symlinkSync(join(client, 'auth.json'), auth);
    process.env.CODEX_HOME = join(client, 'other');
    await assert.rejects(launch(), /Unexpected local/);
    process.env.CODEX_HOME = client;
    await (await launch()).close();
    assert(!existsSync(auth));
    writeFileSync(auth, 'vendor-owned');
    await assert.rejects(launch(), /Unexpected local/);
    assert.equal(readFileSync(auth, 'utf8'), 'vendor-owned');
  } finally {
    if (original === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = original;
    rmSync(client, { recursive: true, force: true });
  }
});

test('Bamboo gets a dedicated per-thread native store outside the adapter profile and checkout', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-bamboo-home-')));
  try {
    const args = ['acp', '--isolated'], harness = { id: 'bamboo', args };
    const allocate = last => nativeProfile(home, { last }, join(home, 'workspace'), 'bamboo');
    const first = await allocate();
    assert.equal(first.sessionDir, join(home, 'sessions', first.slot, 'bamboo'));
    assert.equal((await allocate(first)).sessionDir, first.sessionDir);
    assert.notEqual((await allocate()).sessionDir, first.sessionDir);
    assert.deepEqual(nativeLauncher(harness, first.sessionDir).args, [...args, '--session-dir', first.sessionDir]);
    assert.equal(nativeLauncher(harness), harness);
    for (const option of ['--session-dir', '--session-dir=/shared']) {
      assert.throws(() => nativeLauncher({ ...harness, args: [...args, option] }, first.sessionDir), /Client/);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
