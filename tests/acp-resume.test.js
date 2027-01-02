import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acpConversation, runAcp } from '../packages/acp/index.js';

// The peer records only its own synthetic RPCs. Its replay deliberately
// straddles the open reply and the next prompt in a split UTF-8 frame.
const peer = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const mode = process.argv[2], sessionId = 'original-session';
const encode = frame => JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n';
const emit = frame => process.stdout.write(encode(frame));
const update = text => ({ method: 'session/update', params: { sessionId,
  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
let tail;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  appendFileSync('trace', JSON.stringify({ method, params }) + '\n');
  if (method === 'initialize') {
    const agentCapabilities = mode === 'unsupported' ? {} : mode === 'load' ? { loadSession: true }
      : { sessionCapabilities: { resume: {} }, loadSession: true };
    emit({ id, result: { protocolVersion: 1, agentCapabilities } });
  } else if (method === 'session/new' && mode.startsWith('selector')) {
    emit({id,result:{sessionId,configOptions:[{id:'mode',category:'mode',type:'select'},
      {id:'model',category:'model',type:'select',currentValue:'first'}]}});
  } else if (method === 'session/set_config_option') {
    emit({id,result:{configOptions:[{id:'model',currentValue:mode==='selector' ? params.value : 'wrong'}]}});
  } else if (method === 'session/new') emit({ id, result: { sessionId } });
  else if (method === 'session/set_model') {
    if (mode === 'model') emit({ id, result: {} });
    else emit({ id, error: { code: -32601, message: 'unsupported' } });
  }
  else if (method === 'session/resume' || method === 'session/load') {
    if (mode === 'refuse' || mode === 'login') {
      emit({ id, error: { code: mode === 'login' ? -32000 : -32002, message: 'private peer details' } });
      continue;
    }
    if (mode === 'wrong-id') { emit({ id, result: { sessionId: 'another' } }); continue; }
    if (mode === 'wrong-cwd') { emit({ id, result: { cwd: '/another' } }); continue; }
    emit(update('旧交付'));
    emit({ method: 'session/update', params: { sessionId,
      update: { sessionUpdate: 'tool_call', toolCallId: 'old', kind: 'read', status: 'pending' } } });
    const stale = Buffer.from(encode(update('历史片段')));
    const split = stale.indexOf('历') + 1;
    tail = stale.subarray(split);
    process.stdout.write(Buffer.concat([
      Buffer.from(encode({ id, result: mode === 'load' ? {} : { sessionId } })), stale.subarray(0, split),
    ]));
  } else if (method === 'session/prompt') {
    if (tail) { process.stdout.write(tail); tail = undefined; }
    emit(update('新交付'));
    emit({ id, result: { sessionId, stopReason: 'end_turn' } });
  }
}`;

function fixture(mode, kind = 'custom') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-acp-resume-')));
  const cwd = join(root, 'workspace'), storage = join(root, 'storage');
  const script = join(root, 'peer.js'), log = join(cwd, 'trace');
  mkdirSync(cwd, { mode: 0o700 });
  mkdirSync(storage, { mode: 0o700 });
  writeFileSync(script, peer);
  const client = { id: kind, command: process.execPath, args: [script, mode] };
  const mcpServers = [{ name: 'docs', command: 'local', args: ['--read'], env: [] }];
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  return { cwd, storage, mcpServers, client, calls,
    run: options => runAcp(client, cwd, '本轮要求', { storage, mcpServers, ...options }),
    [Symbol.dispose]() { rmSync(root, { recursive: true, force: true }); },
  };
}

const resumeId = 'original-session';

test('ACP configOptions selects only the model and requires confirmation before prompting',async()=>{
  using f = fixture('selector');
  await f.run({modelId:'second'});
  assert.deepEqual(f.calls()[2],{method:'session/set_config_option',params:{sessionId:resumeId,configId:'model',value:'second'}});
  using unchanged = fixture('selector');
  await unchanged.run({modelId:'first'});
  assert.equal(unchanged.calls()[2].method,'session/prompt');
  using wrong = fixture('selector-wrong');
  await assert.rejects(wrong.run({modelId:'second'}),{code:'ACP_MODEL'});
  assert(!wrong.calls().some(row => row.method==='session/prompt'));
});

test('explicit model is set before prompting, unsupported models never fall back to defaults', async () => {
  using accepted = fixture('model');
  const modelId = 'model-42';
  await accepted.run({ modelId });
  assert.deepEqual(accepted.calls()[2], { method: 'session/set_model', params: { sessionId: resumeId, modelId } });
  assert.equal(accepted.calls()[3].method, 'session/prompt');
  using rejected = fixture('unsupported');
  await assert.rejects(rejected.run({ modelId }), { code: 'ACP_MODEL' });
  assert.equal(rejected.calls().at(-1).method, 'session/set_model');
});

for (const [mode, method] of [['both', 'session/resume'], ['load', 'session/load']]) {
  test('explicit ' + method + ' opens exactly once and excludes replayed messages and tools', async () => {
    using f = fixture(mode);
    const bound = [], progress = [];
    const hooks = {
      onSession: (sid, info) => bound.push({ sid, ...info }),
      onProgress: event => progress.push(event),
    };
    await f.run(hooks);
    const { client, cwd, storage, mcpServers } = f;
    const chat = acpConversation(client, cwd, { storage, resumeId, mcpServers });
    try {
      for (const text of ['跟进', '确认']) {
        assert.deepEqual(await chat.prompt(text, hooks), { sessionId: resumeId, text: '新交付' });
      }
    } finally { await chat.close(); }
    const rows = f.calls();
    assert.deepEqual(rows.map(x => x.method), ['initialize', 'session/new', 'session/prompt',
      'initialize', method, 'session/prompt', 'session/prompt']);
    assert.deepEqual(rows[4].params, { cwd, mcpServers, sessionId: resumeId });
    assert.deepEqual(rows.slice(-2).map(x => x.params), ['跟进', '确认'].map(text =>
      ({ sessionId: resumeId, prompt: [{ type: 'text', text }] })));
    assert.deepEqual(progress, Array(3).fill({ type: 'message', text: '新交付' }));
    assert.deepEqual(bound, Array(3).fill({ sid: resumeId, resumable: true }));
  });
}

test('native reconnect does not fall back to load or new on failure, unsupported capability or binding refusal', async () => {
  for (const mode of ['unsupported', 'wrong-id', 'wrong-cwd', 'refuse', 'login', 'revoked']) {
    using f = fixture(mode);
    let bound = false;
    await assert.rejects(f.run({ resumeId, onSession() { bound = true; throw new Error('revoked'); } }), error => {
      if (mode === 'revoked') return error.message === 'revoked';
      assert.equal(error.code, mode === 'login' ? 'ACP_AUTH' : 'ACP_RESUME');
      return error.notice && !error.notice.includes('private peer details');
    });
    assert.equal(bound, mode === 'revoked');
    assert.deepEqual(f.calls().map(x => x.method), mode === 'unsupported' ? ['initialize'] : ['initialize', 'session/resume']);
  }
});

test('resume requires a local persistent scope and valid identifier before any RPC', async () => {
  using f = fixture('both');
  for (const id of [null, '', ' padded', 'control\nid', 'x'.repeat(161)]) {
    await assert.rejects(f.run({ resumeId: id }), { code: 'ACP_RESUME' });
  }
  await assert.rejects(f.run({ storage: undefined, resumeId }), { code: 'ACP_RESUME' });
  await assert.rejects(f.run({ storage: 'relative', resumeId }), { code: 'ACP_CONFIG' });
  assert.deepEqual(f.calls(), []);
});

test('a disposable Claude session or a peer without load or resume is never marked durable', async () => {
  const bound = [];
  const onSession = (_, info) => bound.push(info.resumable);
  using claude = fixture('both', 'claude');
  await claude.run({ storage: undefined, onSession });
  await claude.run({ onSession });
  using other = fixture('unsupported');
  await other.run({ onSession });
  assert.deepEqual(bound, [false, true, false]);
  assert.deepEqual(claude.calls().filter(x => x.method === 'session/new')
    .map(x => x.params._meta.claudeCode.options.persistSession), [false, true]);
});
