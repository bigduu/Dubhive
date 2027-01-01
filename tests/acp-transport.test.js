import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acpConversation } from '../packages/acp/index.js';

// Only the local fixture sees its launch environment and synthetic requests.
const peer = String.raw`
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const sid = 'sid-' + process.pid;
const emit = frame => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...frame}) + '\n');
const update = (update, sessionId = sid) => emit({method:'session/update', params:{sessionId, update}});
const chunk = text => ({sessionUpdate:'agent_message_chunk', content:{type:'text', text}});
let count = 0, tail;
for await (const line of createInterface({input:process.stdin})) {
  const {id, method, params} = JSON.parse(line);
  appendFileSync('trace', JSON.stringify({id, method, params, pid:process.pid, home:process.env.HOME, path:process.env.PATH}) + '\n');
  if (method === 'initialize') emit({id, result:{protocolVersion:1}});
  if (method === 'session/new') emit({id, result:{sessionId:sid}});
  if (method !== 'session/prompt') continue;
  if (tail) { process.stdout.write(tail); tail = ''; }
  count++;
  const input = params.prompt[0].text;
  if (input === 'hold') continue;
  if (input === 'invalid') { emit({id:id-1,result:{stopReason:'end_turn'}}); continue; }
  if (input === 'permission') { emit({id:'private',method:'session/request_permission', params:{sessionId:sid}}); continue; }
  if (input === 'exit') process.exit(2);
  if (input === 'group') {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], {stdio:'ignore'});
    appendFileSync('worker', String(child.pid));
  }
  update(chunk('wrong session'), 'unrelated');
  update({...chunk('private'), annotations:{audience:['assistant']}});
  update({...chunk('thought'), sessionUpdate:'agent_thought_chunk'});
  update({sessionUpdate:count === 1 ? 'tool_call' : 'tool_call_update', toolCallId:'t',
    kind:count === 1 ? 'read' : undefined, title:'private args', status:count === 1 ? 'pending' : 'completed'});
  if (input !== 'empty') update(chunk(input === 'long' ? 'x'.repeat(160000) : input === 'large' ? 'x'.repeat(262145) : '回复' + count));
  if (input === 'partial') {
    const stale = Buffer.from(JSON.stringify({jsonrpc:'2.0',method:'session/update',
      params:{sessionId:sid,update:chunk('迟到')}}) + '\n');
    const split = stale.indexOf('迟') + 1;
    tail = stale.subarray(split);
    const done = JSON.stringify({jsonrpc:'2.0',id,result:{sessionId:sid,stopReason:'end_turn'}}) + '\n';
    process.stdout.write(Buffer.concat([Buffer.from(done), stale.subarray(0, split)]));
    continue;
  }
  const usage=input==='metered'?{totalTokens:321,cost:{amount:1.2,currency:'USD'}}:input==='missing'?{totalTokens:-1}:undefined;
  emit({id,result:{sessionId:sid,stopReason:'end_turn',usage}});
  if (input === 'done') process.exit(0);
  update(chunk('late'));
  if (input === 'idle') setTimeout(() => process.exit(0), 30);
  if (input === 'broken') setTimeout(() => process.stdout.write('invalid\n'), 30);
}`;

function fixture() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-chat-')));
  const script = join(cwd, 'peer.js');
  const trace = join(cwd, 'trace');
  writeFileSync(script, peer);
  const mcpServers = [{ name: 'docs', command: 'local', args: [], env: [] }];
  const conversation = acpConversation({ command: process.execPath, args: [script], id: 'custom' },
    cwd, { mcpServers, searchPath: cwd });
  return {
    conversation, cwd, mcpServers,
    calls: () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    async [Symbol.asyncDispose]() {
      try { await conversation.close(); }
      finally { rmSync(cwd, { recursive: true, force: true }); }
    },
  };
}

async function until(check) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    assert(Date.now() < deadline, 'Timed out waiting for the ACP fixture');
    await Bun.sleep(10);
  }
}

test('one process, home and session serve multiple turns with separate binding, text and progress', async () => {
  await using f = fixture();
  const { conversation: chat, calls } = f;
  assert(chat.alive);
  assert.deepEqual(calls(), []);
  const first = [], second = [], bound = [];
  const controller = new AbortController();
  const one = await chat.prompt('first', {
    signal: controller.signal, onProgress: event => first.push(event),
    onSession: sid => bound.push(sid),
  });
  const { home, pid } = calls()[0];
  const sid = 'sid-' + pid;
  assert.equal(one.sessionId, sid);
  assert.equal(one.text, '回复1');
  assert(existsSync(home));
  assert.notEqual(home, f.cwd);
  const two = await chat.prompt('second', {
    async onSession(id) {
      await Bun.sleep(15);
      assert.equal(calls().length, 3);
      controller.abort();
      bound.push(id);
    },
    beforePrompt() { assert.deepEqual(bound, [sid, sid]); return 'local check'; },
    onProgress(event) { second.push(event); throw new Error('progress is best effort'); },
  });
  assert.deepEqual(two, { sessionId: sid, text: '回复2' });
  assert.deepEqual(first, [{ type: 'tool', name: 'read', status: 'pending' }, { type: 'message', text: '回复1' }]);
  assert.deepEqual(second, [{ type: 'message', text: '回复2' }]);
  const rows = calls();
  assert.deepEqual(rows.map(row => row.method), ['initialize', 'session/new', 'session/prompt', 'session/prompt']);
  assert.deepEqual(rows.map(row => row.id), [1, 2, 3, 4]);
  assert(rows.every(row => row.pid === pid && row.home === home && row.path === f.cwd));
  assert.deepEqual(rows[1].params, { cwd: f.cwd, mcpServers: f.mcpServers });
  assert.deepEqual(rows[3].params, { sessionId: sid, prompt: [{ type: 'text', text: 'second\n\nlocal check' }] });
  assert(chat.alive);
  await Promise.all([chat.close(), chat.close()]);
  assert(!chat.alive && !existsSync(home));
  await assert.rejects(chat.prompt('late'), { code: 'ACP_DISCONNECTED' });
  assert.equal(calls().length, 4);
});

test('concurrency is refused without interrupting the active binding and an aborted binding cannot send later', async () => {
  await using f = fixture();
  const chat = f.conversation;
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const active = chat.prompt('ok', { onSession() { entered.resolve(); return gate.promise; } });
  await entered.promise;
  await assert.rejects(chat.prompt('concurrent'), { code: 'ACP_BUSY' });
  gate.resolve();
  await active;
  const controller = new AbortController(), unblock = Promise.withResolvers(), bound = Promise.withResolvers();
  let checks = 0;
  const blocked = chat.prompt('blocked', {
    signal: controller.signal, onSession() { bound.resolve(); return unblock.promise; }, beforePrompt: () => ++checks,
  });
  await bound.promise;
  controller.abort();
  await assert.rejects(blocked, { code: 'ACP_CANCELLED' });
  unblock.resolve();
  await Bun.sleep(10);
  assert.equal(checks, 0);
  assert.deepEqual(f.calls().map(row => row.method), ['initialize', 'session/new', 'session/prompt']);
  assert(!chat.alive && !existsSync(f.calls()[0].home));
});

test('a partial idle frame that completes in the next turn is never published as new text', async () => {
  await using f = fixture();
  await f.conversation.prompt('partial');
  const progress = [];
  const reply = await f.conversation.prompt('next', { onProgress: event => progress.push(event) });
  assert.equal(reply.text, '回复2');
  assert.deepEqual(progress, [{ type: 'message', text: '回复2' }]);
});

test('close during initial profile setup prevents any late launch', async () => {
  await using f = fixture();
  const cancelled = assert.rejects(f.conversation.prompt('first'), { code: 'ACP_CANCELLED' });
  await f.conversation.close();
  await cancelled;
  assert(!f.conversation.alive);
  assert.deepEqual(f.calls(), []);
});

test('a failed second binding never writes another prompt or silently reopens', async () => {
  await using f = fixture();
  const chat = f.conversation;
  const { sessionId } = await chat.prompt('first');
  const refusal = new Error('job was revoked');
  await assert.rejects(chat.prompt('revoked', { onSession(sid) { assert.equal(sid, sessionId); throw refusal; } }), refusal);
  await assert.rejects(chat.prompt('retry'), { code: 'ACP_DISCONNECTED' });
  assert.equal(f.calls().length, 3);
  assert(!chat.alive && !existsSync(f.calls()[0].home));
});

test('each prompt has a fresh output budget and a single oversized turn discards the connection', async () => {
  await using f = fixture();
  const chat = f.conversation;
  for (let i = 0; i < 2; i++) assert.equal((await chat.prompt('long')).text.length, 160000);
  await assert.rejects(chat.prompt('large'), { code: 'ACP_LIMIT' });
  assert(!chat.alive && !existsSync(f.calls()[0].home));
});

test('idle EOF and invalid idle frames retire the process and remove its home without another call', async () => {
  for (const mode of ['idle', 'broken', 'done']) {
    await using f = fixture();
    assert.equal((await f.conversation.prompt(mode)).text, '回复1');
    const { home } = f.calls()[0];
    await until(() => !f.conversation.alive && !existsSync(home));
    await assert.rejects(f.conversation.prompt('retry'), { code: 'ACP_DISCONNECTED' });
    assert.equal(f.calls().length, 3);
  }
});

test('timeout, abort or close during a subsequent prompt cancels only the active session', async () => {
  for (const mode of ['timeout', 'abort', 'close']) {
    await using f = fixture();
    const chat = f.conversation;
    const { sessionId } = await chat.prompt('first');
    const controller = new AbortController();
    const turn = chat.prompt('hold', { signal: controller.signal, timeoutMs: mode === 'timeout' ? 300 : 3000 });
    const failed = assert.rejects(turn, { code: mode === 'timeout' ? 'ACP_TIMEOUT' : 'ACP_CANCELLED' });
    await until(() => f.calls().length === 4);
    if (mode === 'abort') controller.abort();
    if (mode === 'close') await chat.close();
    await failed;
    const rows = f.calls();
    assert.equal(rows.length, 5);
    assert.equal(rows.at(-1).method, 'session/cancel');
    assert.equal(rows.at(-1).params.sessionId, sessionId);
    assert(!chat.alive && !existsSync(rows[0].home));
    assert.throws(() => process.kill(rows[0].pid, 0), { code: 'ESRCH' });
  }
});

test('malformed, empty, interrupted and permission turns cannot reuse prior success', async () => {
  for (const [mode, code] of [['invalid', 'ACP_PROTOCOL'], ['empty', 'ACP_OUTPUT'], ['exit', 'ACP_DISCONNECTED'], ['permission', 'ACP_PERMISSION']]) {
    await using f = fixture();
    await f.conversation.prompt('first');
    await assert.rejects(f.conversation.prompt(mode), { code });
    assert(!f.conversation.alive && !existsSync(f.calls()[0].home));
    await assert.rejects(f.conversation.prompt('again'), { code: 'ACP_DISCONNECTED' });
    assert.equal(f.calls().filter(row => row.method === 'session/new').length, 1);
  }
});

test('close before use is inert and final shutdown retires Unix launcher children', async () => {
  await using unused = fixture();
  await unused.conversation.close();
  await assert.rejects(unused.conversation.prompt('ignored'), { code: 'ACP_DISCONNECTED' });
  assert.deepEqual(unused.calls(), []);
  if (process.platform === 'win32') return;
  await using f = fixture();
  await f.conversation.prompt('group');
  const pid = Number(readFileSync(join(f.cwd, 'worker'), 'utf8'));
  await f.conversation.close();
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('ACP accepts reported turn costs and leaves missing usage unknown', async()=>{
  await using f=fixture()
  const metered=await f.conversation.prompt('metered')
  assert.deepEqual(metered.usage,{totalTokens:321,cost:{amount:1.2,currency:'USD'}})
  assert.equal((await f.conversation.prompt('missing')).usage,undefined)
})
