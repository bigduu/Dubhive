// Scripted peer for the CLI tests. Never evaluates a prompt or calls a model.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const projects = process.argv[2] === 'native-project';
const durable = projects || process.argv[2] === 'resumable' || process.argv[5] === 'resumable';
const saved = process.env.HOME + '/native-session';
const sessionId = durable && existsSync(saved) ? readFileSync(saved, 'utf8') : crypto.randomUUID();
// Delivery tests keep scripted replies and traces outside the clean checkout.
const delivery = process.argv[2] === 'delivery';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const mode = existsSync('mode') ? readFileSync('mode', 'utf8') : 'ok';
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  const { id, method } = message;
  appendFileSync(delivery ? process.argv[3] : 'calls', JSON.stringify({
    ...message, sessionId, argv: process.argv.slice(2), pid: process.pid,
    inherited: Object.keys(process.env).filter(k => k.startsWith('DUBHIVE_')),
  }) + '\n');
  if (method === 'initialize') {
    const name = process.argv[2] === 'acp' ? 'bamboo' : 'fixture';
    send({ id, result: { protocolVersion: 1, agentInfo: { name, version: '1' },
      ...(durable && { agentCapabilities: { sessionCapabilities: { resume: {} },
        ...(projects && { _meta: { dubhive: { nativeProject:'required', model:false } } }) } }) } });
  } else if (method === 'session/new') {
    if (durable) writeFileSync(saved, sessionId, { flag: 'wx', mode: 0o600 });
    if (mode === 'login') send({ id, error: { code: -32000, message: 'private diagnostic' } });
    else send({ id, result: { sessionId, ...(projects && { _meta:message.params._meta }) } });
  } else if (method === 'session/resume') {
    if (durable && sessionId === message.params.sessionId && message.params.cwd === process.cwd()) {
      send({ id, result: projects ? { _meta:message.params._meta } : {} });
    } else send({ id, error: { code: -32002, message: 'session not found' } });
  } else if (method === 'session/prompt') {
    if (mode === 'lost') process.exit(0);
    if (mode === 'wait') continue;
    if (mode === 'approve') {
      send({ id: 'approval', method: 'session/request_permission', params: { sessionId } });
      continue;
    }
    const chunk = (text, sessionUpdate = 'agent_message_chunk', sid = sessionId) => send({
      method: 'session/update', params: { sessionId: sid, update: { sessionUpdate, content: { type: 'text', text } } },
    });
    if (delivery) {
      chunk(readFileSync(process.argv[4], 'utf8'));
      send({ id, result: { stopReason: 'end_turn' } });
      continue;
    }
    chunk('other session', undefined, 'unrelated');
    chunk('private thought', 'agent_thought_chunk');
    if (mode === 'progress') {
      const update = (data, sid = sessionId) => send({ method: 'session/update', params: { sessionId: sid, update: data } });
      chunk('private input', 'user_message_chunk');
      update({ sessionUpdate: 'agent_message_chunk', content: {
        type: 'text', text: 'private text', annotations: { audience: ['assistant'] },
      } });
      update({ sessionUpdate: 'tool_call', toolCallId: 'private id', kind: 'execute', title: 'private command',
        status: 'in_progress', rawInput: { args: ['private args'] }, _meta: { token: 'private token' } });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'private id', status: 'completed',
        rawOutput: 'private output', content: [{ text: 'private result' }] });
      update({ sessionUpdate: 'tool_call', toolCallId: 'thought', kind: 'think', status: 'pending' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'thought', status: 'completed' });
      update({ sessionUpdate: 'tool_call', toolCallId: 'wrong', kind: 'delete', status: 'completed' }, 'another');
      chunk('第一段');
      chunk('公开文字');
      if (existsSync('pause')) {
        while (!existsSync('resume')) await new Promise(resolve => setTimeout(resolve, 20));
        for (let n = 0; n < 20; n++) update({ sessionUpdate: 'tool_call', toolCallId: String(n), kind: 'read' });
        for (let n = 0; n < 300; n++) chunk('📋更新第' + n + '条内容');
        while (!existsSync('finish')) await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    chunk('第一行\n');
    chunk('第二行 ' + sessionId);
    send({ id, result: { stopReason: mode === 'partial' ? 'max_tokens' : 'end_turn' } });
  }
}
