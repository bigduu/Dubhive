import { afterEach, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { HARNESS_IDS } from '../packages/harness-wire.js';
import { discoverHarnesses } from '../apps/cli/discovery.js';

const cleanup = [];
afterEach(() => {
  for (const root of cleanup.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-discovery-')));
  cleanup.push(root);
  const home = join(root, 'home'), workspace = join(root, 'repo'), bin = join(root, 'trusted');
  const adapters = join(home, '.local/share/dubhive/adapters/node_modules/.bin');
  for (const directory of [home, workspace, bin]) mkdirSync(directory);
  const trace = join(root, 'trace');
  function peer(name, directory = bin, mode = 'ready') {
    const file = join(directory, name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, [
      '#!' + process.execPath,
      "import { appendFileSync } from 'node:fs';",
      "import { createInterface } from 'node:readline';",
      'const mode = ' + JSON.stringify(mode) + ';',
      'for await (const line of createInterface({ input: process.stdin })) {',
      '  const { method, id } = JSON.parse(line);',
      '  appendFileSync(' + JSON.stringify(trace) + ', JSON.stringify({ method, cwd: process.cwd(), argv: process.argv.slice(1) }) + "\\n");',
      '  if (mode === "hang") continue;',
      '  const privateText = "private secret token in diagnostics";',
      '  console.error(privateText);',
      '  const agentInfo = { name: "fixture", version: mode === "malformed" ? privateText : "1.2.3" };',
      '  const reply = mode === "auth" || (mode === "deferred" && method === "session/new") ? { error: { code: -32000, message: privateText } } :',
      '    { result: { protocolVersion: mode === "invalid" ? 42 : 1, agentInfo } };',
      '  console.log(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));',
      '}',
    ].join('\n'), { mode: 0o700 });
    return file;
  }
  const calls = () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const discover = (extra = {}) => discoverHarnesses(workspace, {
    home, path: bin, systemDirs: [], timeoutMs: 4500, ...extra,
  });
  return { peer, calls, discover, home, adapters, workspace, bin };
}

test('discovery only initializes six fixed ACP commands in disposable directories', async () => {
  const { peer, calls, discover, home, adapters, workspace } = fixture();
  peer('codex-acp', undefined, 'invalid');
  const commands = [
    [peer('bamboo'), 'acp', '--isolated'], [peer('codex-acp', adapters)], [peer('claude-agent-acp', adapters)],
    [peer('qodercli'), '--acp'], [peer('zcode-acp')], [peer('kimi', join(home, '.kimi-code/bin')), 'acp'],
  ];
  const result = await discover();
  assert.deepEqual(result.map(row => row.id), HARNESS_IDS.filter(id => id !== 'custom'));
  assert.deepEqual(result.map(row => [row.command, ...row.args]), commands);
  assert.equal(calls().length, 6);
  for (const row of result) {
    assert.equal(row.status, 'ready');
    assert.equal(row.supportsMcp, row.id !== 'bamboo');
    assert.equal(row.version, '1.2.3');
    assert.deepEqual(row.agent, { name: 'fixture', version: '1.2.3' });
    assert(row.searchPath.split(delimiter).includes(dirname(row.command)));
    const call = calls().find(record => record.argv[0] === row.command);
    assert.equal(call.method, 'initialize');
    assert.deepEqual(call.argv.slice(1), row.args);
    assert(!call.cwd.startsWith(workspace) && !existsSync(call.cwd));
  }
}, 10000);

test('raw Codex, Claude and ZCode are not ACP servers and skipped providers never launch', async () => {
  const { peer, calls, discover } = fixture();
  for (const name of ['codex', 'claude', 'zcode', 'bamboo']) peer(name);
  const rows = await discover({ skipIds: ['bamboo'] });
  assert.deepEqual(rows.map(({ id, status }) => [id, status]), [
    ['codex', 'missing_adapter'], ['claude', 'missing_adapter'], ['qoder', 'missing'],
    ['zcode', 'missing_adapter'], ['kimi', 'missing'],
  ]);
  assert(rows.every(row => row.supportsMcp === false && !row.command && !row.agent && !row.searchPath));
  assert.deepEqual(calls(), []);
});

test.skipIf(process.platform !== 'darwin')('a desktop-only ZCode installation is never run as an ACP adapter', async () => {
  const { peer, home, calls, discover } = fixture();
  peer('zcode.cjs', join(home, 'Applications/ZCode.app/Contents/Resources/glm'));
  const rows = await discover();
  assert.equal(rows.find(row => row.id === 'zcode').status, 'missing_adapter');
  assert.deepEqual(calls(), []);
});

test('login failures and malformed responses stay isolated from other probes and the board', async () => {
  const { peer, discover, calls } = fixture();
  peer('bamboo', undefined, 'auth');
  peer('codex-acp', undefined, 'invalid');
  peer('claude-code-acp');
  peer('qoder', undefined, 'malformed');
  peer('kimi', undefined, 'invalid');
  const rows = await discover();
  assert.deepEqual(rows.map(row => row.status), ['login_required', 'unavailable', 'ready', 'ready', 'missing', 'unavailable']);
  assert.deepEqual(rows[3].args, ['--acp']);
  assert(!rows[3].version);
  assert(!JSON.stringify(rows).includes('private secret'));
  for (const row of rows.filter(row => row.status !== 'ready')) {
    assert.deepEqual(Object.keys(row).sort(), ['id', 'name', 'status', 'supportsMcp']);
  }
  assert(calls().every(row => row.method === 'initialize' && !existsSync(row.cwd)));
}, 10000);

test('an unresponsive peer is bounded by its own initialization deadline', async () => {
  const { peer, discover, calls } = fixture();
  peer('codex-acp', undefined, 'hang');
  const rows = await discover({ timeoutMs: 250 });
  assert.equal(rows[1].status, 'unavailable');
  assert(calls().every(row => !existsSync(row.cwd)));
});

test('relative paths, repository executables and links into the workspace are ignored', async () => {
  const { peer, discover, calls, workspace, bin } = fixture();
  const injected = join(workspace, '.tools');
  peer('bamboo', injected);
  const unsafe = peer('codex-acp', workspace);
  symlinkSync(unsafe, join(bin, 'codex-acp'));
  const nested = join(dirname(workspace), 'unrelated/node_modules/.bin');
  peer('kimi', nested);
  peer('qoder', bin);
  const path = ['', '.', './relative', process.cwd(), workspace, injected, nested, bin].join(delimiter);
  const rows = await discover({ path });
  assert.deepEqual(rows.filter(row => row.status === 'ready').map(row => row.id), ['qoder']);
  assert.equal(rows[3].searchPath, bin);
  assert.equal(calls().length, 1);
  const restarted = await discover({ path, gitRoot: workspace });
  assert.deepEqual(restarted, rows);
  assert.equal(calls().length, 2);
});

test('only an explicit local verification opens a session, without prompting the model', async () => {
  const { peer, discover, calls } = fixture();
  peer('kimi', undefined, 'deferred');
  peer('bamboo');
  const getKimi = rows => rows.find(row => row.id === 'kimi');
  assert.equal(getKimi(await discover()).status, 'ready');
  assert(calls().every(call => call.method === 'initialize'));
  assert.equal(getKimi(await discover({ verifyId: 'kimi' })).status, 'login_required');
  assert.deepEqual(calls().filter(call => call.method !== 'initialize').map(call => call.method), ['session/new']);
});
