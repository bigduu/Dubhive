// A test-only ACP peer. Record requests in the harness's private directory.
// Never evaluate a prompt or invoke a model.
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const home = process.argv[2];
const sessionId = randomUUID();
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
let turn;
let watchdog;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const mode = readFileSync(join(home, 'mode'), 'utf8');
  const row = { method, params, pid: process.pid, cwd: process.cwd(), sessionId, at: Date.now() };
  appendFileSync(join(home, 'peer.jsonl'), JSON.stringify(row) + '\n');
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentInfo: { name: 'fixture', version: '1' }, agentCapabilities: {} } });
  } else if (method === 'session/new') {
    if (mode === 'login') send({ id, error: { code: -32000, message: 'Authentication required' } });
    else send({ id, result: { sessionId } });
  } else if (method === 'session/prompt') {
    turn = id;
    if (mode === 'wait') {
      // Keep running on an unexpected EOF to expose uncollected agents.
      watchdog = setTimeout(() => process.exit(1), 15000);
      continue;
    }
    const update = (sessionUpdate, text) => send({ method: 'session/update', params: {
      sessionId, update: { sessionUpdate, content: { type: 'text', text } },
    } });
    update('agent_thought_chunk', 'internal-only');
    update('agent_message_chunk', '交付正文 ');
    update('agent_message_chunk', sessionId);
    send({ id, result: { stopReason: 'end_turn' } });
  } else if (method === 'session/cancel') {
    clearTimeout(watchdog);
    send({ id: turn, result: { stopReason: 'cancelled' } });
  }
}
