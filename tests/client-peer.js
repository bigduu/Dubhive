// Scripted peer for the CLI tests. Never evaluates a prompt or calls a model.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const sessionId = crypto.randomUUID();
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const mode = existsSync('mode') ? readFileSync('mode', 'utf8') : 'ok';
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  const { id, method } = message;
  appendFileSync('calls', JSON.stringify({
    ...message, sessionId, argv: process.argv.slice(2), pid: process.pid,
    inherited: Object.keys(process.env).filter(k => k.startsWith('DUBHIVE_')),
  }) + '\n');
  if (method === 'initialize') {
    const name = process.argv[2] === 'acp' ? 'bamboo' : 'fixture';
    send({ id, result: { protocolVersion: 1, agentInfo: { name, version: '1' } } });
  } else if (method === 'session/new') {
    if (mode === 'login') send({ id, error: { code: -32000, message: 'private diagnostic' } });
    else send({ id, result: { sessionId } });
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
    chunk('other session', undefined, 'unrelated');
    chunk('private thought', 'agent_thought_chunk');
    chunk('第一行\n');
    chunk('第二行 ' + sessionId);
    send({ id, result: { stopReason: mode === 'partial' ? 'max_tokens' : 'end_turn' } });
  }
}
