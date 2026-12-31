import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { probeAcp, runAcp } from '../src/acp.mjs';

// Real pipes, no installed agents, external credentials or model calls.
const peer = String.raw`
  import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
  import { createInterface } from 'node:readline';
  const mode = process.argv[1];
  const sessionId = 'fixture:一';
  const send = body => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...body}) + '\n');
  const chunk = (text, fields = {}, sid = sessionId, kind = 'agent_message_chunk') =>
    send({method:'session/update', params:{sessionId:sid,
      update:{sessionUpdate:kind, content:{type:'text', text, ...fields}}}});
  writeFileSync('pid', String(process.pid));
  for await (const line of createInterface({input: process.stdin})) {
    const message = JSON.parse(line);
    appendFileSync('calls', line + '\n');
    const {method, id} = message;
    if (method === 'initialize') {
      if (mode === 'malformed') { process.stdout.write('not json\n'); continue; }
      if (mode === 'oversize') { process.stdout.write('x'.repeat(2100000)); continue; }
      send({id, result:{protocolVersion: mode === 'v2' ? 2 : 1, agentCapabilities:{},
        agentInfo:{name:'fixture',version:'1.2.3'}, authMethods:[{id:'login',name:'Login'}]}});
    } else if (method === 'session/new') {
      if (mode === 'auth') { send({id,error:{code:-32000,message:'private diagnostic'}}); continue; }
      if (mode === 'bad-id') { send({id:id+1,result:{sessionId}}); continue; }
      chunk('before prompt');
      const invalid = { 'no-session':'', 'long-id':'a'.repeat(161), 'padded-id':' a' };
      send({id,result:{sessionId:invalid[mode] ?? sessionId}});
    } else if (method === 'session/prompt') {
      if (mode === 'persist' && !existsSync('saved')) process.exit(3);
      if (mode === 'hang') {
        process.on('SIGTERM', () => {});
        setInterval(() => {}, 10000);
        continue;
      }
      if (mode === 'permission') {
        send({id:'approval',method:'session/request_permission',params:{sessionId,options:[{optionId:'allow'}]}});
        continue;
      }
      if (mode === 'requests') {
        send({id:'fs',method:'fs/read_text_file',params:{sessionId}});
        send({id:'term',method:'terminal/create',params:{sessionId}});
        continue;
      }
      process.stderr.write('private diagnostic');
      chunk('wrong session', {}, 'other');
      chunk('private thought', {}, sessionId, 'agent_thought_chunk');
      chunk('tool output', {}, sessionId, 'tool_call_update');
      chunk('assistant only', {annotations:{audience:['assistant']}});
      chunk('not text', {type:'image'});
      if (mode !== 'empty') {
        chunk('第一行\n');
        chunk('第二行');
      }
      if (mode === 'lost') process.exit(0);
      if (mode === 'long') chunk('a'.repeat(262144));
      send({id,result:{stopReason:['cancelled','max_tokens','refusal'].includes(mode) ? mode : 'end_turn'}});
      chunk('after end_turn');
    } else if (id === 'approval' || id === 'term') {
      chunk('untrusted approval fallback');
      send({id:3,result:{stopReason:'end_turn'}});
    }
  }
`;

function fixture(t, mode) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive acp 工作区-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const client = { command: process.execPath, args: ['--input-type=module', '-e', peer, mode] };
  const calls = () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { dir, client, calls, run: options => runAcp(client, dir, '交付', options) };
}

test('probe only negotiates ACP v1 and exposes no local services', async t => {
  const { client, dir, calls } = fixture(t, 'probe');
  assert.deepEqual(await probeAcp(client, dir), { name: 'fixture', version: '1.2.3' });
  assert.deepEqual(calls().map(m => m.method), ['initialize']);
  assert.equal(calls()[0].params.protocolVersion, 1);
  assert.deepEqual(calls()[0].params.clientCapabilities, {});
});

test('persist the session before prompting and collect only visible text for this turn', async t => {
  const { dir, client, calls } = fixture(t, 'persist');
  const prompt = '任务\n$(touch unexpected)';
  const result = await runAcp(client, dir, prompt, { async onSession(id) {
    assert.equal(id, 'fixture:一');
    await delay(10);
    writeFileSync(join(dir, 'saved'), id);
  } });
  assert.deepEqual(result, { sessionId: 'fixture:一', text: '第一行\n第二行' });
  assert.equal(existsSync(join(dir, 'unexpected')), false);
  const messages = calls();
  assert.ok(messages.every(m => m.jsonrpc === '2.0'));
  assert.deepEqual(messages.map(m => m.method), ['initialize', 'session/new', 'session/prompt']);
  assert.deepEqual(messages[1].params, { cwd: dir, mcpServers: [] });
  assert.deepEqual(messages[2].params, { sessionId: result.sessionId, prompt: [{ type: 'text', text: prompt }] });
});

test('a failed session binding never sends a prompt', async t => {
  const { run, calls } = fixture(t, 'persist');
  await assert.rejects(run({ onSession: async () => { throw new Error('storage unavailable'); } }), /storage unavailable/);
  assert.deepEqual(calls().map(m => m.method), ['initialize', 'session/new']);
});

test('permission requests are cancelled and cannot be reported as a delivery', async t => {
  const { run, calls } = fixture(t, 'permission');
  await assert.rejects(run(), { code: 'ACP_PERMISSION' });
  const [answer, cancel] = calls().slice(3);
  assert.equal(answer.id, 'approval');
  assert.deepEqual(answer.result, { outcome: { outcome: 'cancelled' } });
  assert.equal(cancel.method, 'session/cancel');
  assert.deepEqual(cancel.params, { sessionId: 'fixture:一' });
});

test('unsupported file and terminal requests receive no capabilities', async t => {
  const { run, calls } = fixture(t, 'requests');
  await run();
  assert.deepEqual(calls().slice(3).map(m => [m.id, m.error.code]), [['fs', -32601], ['term', -32601]]);
});

test('protocol, authentication, output and stop errors never return partial results or diagnostics', async t => {
  for (const [mode, code] of Object.entries({
    malformed: 'PROTOCOL', v2: 'PROTOCOL', 'bad-id': 'PROTOCOL', 'no-session': 'PROTOCOL', auth: 'AUTH',
    'long-id': 'PROTOCOL', 'padded-id': 'PROTOCOL',
    cancelled: 'CANCELLED', max_tokens: 'INCOMPLETE', refusal: 'INCOMPLETE', lost: 'DISCONNECTED',
    empty: 'OUTPUT', long: 'LIMIT', oversize: 'LIMIT',
  })) {
    const { run } = fixture(t, mode);
    await assert.rejects(run(), error => {
      assert.equal(error.code, 'ACP_' + code, mode);
      assert.equal(error.notice, error.message);
      assert.doesNotMatch(error.message, /private diagnostic/);
      return true;
    }, mode);
  }
});

test('timeout sends cancel and reaps an agent that ignores EOF and SIGTERM', async t => {
  const { run, dir, calls } = fixture(t, 'hang');
  await assert.rejects(run({ timeoutMs: 600 }), { code: 'ACP_TIMEOUT' });
  assert.equal(calls().at(-1).method, 'session/cancel');
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('aborting during binding prevents a late prompt, even after the callback resolves', async t => {
  const { run, calls } = fixture(t, 'persist');
  const controller = new AbortController();
  const saved = Promise.withResolvers();
  await assert.rejects(run({ signal: controller.signal, onSession() {
    controller.abort();
    return saved.promise;
  } }), { code: 'ACP_CANCELLED' });
  saved.resolve();
  await delay(0);
  assert.deepEqual(calls().map(m => m.method), ['initialize', 'session/new']);
});

test('invalid launch and workspace are rejected before creating a session', async t => {
  const { client, dir } = fixture(t, 'probe');
  await assert.rejects(probeAcp(client, 'relative'), { code: 'ACP_CONFIG' });
  await assert.rejects(probeAcp({ command: join(dir, 'missing') }, dir), { code: 'ACP_START' });
});
