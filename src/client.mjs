// Local execution client. The parent only selects a registered connection ID.
// Executables and argument lists are read here, never supplied by the web UI.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { bambooConfig, createBambooHost, prompt } from './bamboo.mjs';
import { probeAcp, runAcp } from './acp.mjs';
import { openDemoHost } from './demo-host.mjs';

const home = realpathSync(process.env.DUBHIVE_HOME);
const dir = join(home, 'client');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(dir, 'client.sqlite'));
const shutdown = new AbortController();
db.exec(`
  PRAGMA busy_timeout = 3000;
  PRAGMA synchronous = FULL;
  CREATE TABLE IF NOT EXISTS identity (slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS connections (
    project TEXT NOT NULL, id TEXT NOT NULL, config TEXT NOT NULL,
    PRIMARY KEY(project,id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, request TEXT NOT NULL, phase TEXT NOT NULL,
    binding TEXT, result TEXT, warning TEXT
  ) STRICT;
`);
db.prepare('INSERT OR IGNORE INTO identity VALUES (1,?)').run(randomUUID());
const clientId = db.prepare('SELECT id FROM identity WHERE slot=1').get().id;
const demo = openDemoHost(join(dir, 'demo.sqlite'));
const registry = new Map([['demo', { id: 'demo', name: '本地模拟执行', kind: 'demo' }]]);
const native = process.env.DUBHIVE_BAMBOO_URL;
if (native) {
  const { url } = bambooConfig(native, home);
  registry.set('bamboo', { id: 'bamboo', name: 'Bamboo', kind: 'bamboo', url });
}
if (process.env.DUBHIVE_ACP_CONFIG) {
  const entries = JSON.parse(readFileSync(process.env.DUBHIVE_ACP_CONFIG, 'utf8'));
  for (const { id, name, command, args = [] } of entries) {
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/.test(id) || registry.has(id) ||
        typeof name !== 'string' || !name.trim() || !isAbsolute(command) ||
        !Array.isArray(args) || args.some(a => typeof a !== 'string' || a.includes('\0'))) {
      throw new Error('无效的本机 ACP 连接配置');
    }
    registry.set(id, { id, name, kind: 'acp', command, args });
  }
}

function requireState(value, notice) {
  if (!value) throw Object.assign(new Error(notice), { notice });
}

const journal = {
  read(id) {
    const row = db.prepare('SELECT phase, request, binding, result, warning FROM jobs WHERE id=?').get(id);
    return { ...row, request: JSON.parse(row.request), binding: JSON.parse(row.binding), result: JSON.parse(row.result) };
  },
  move(id, expected, phase, binding = null) {
    const changed = db.prepare('UPDATE jobs SET phase=?,binding=? WHERE id=? AND phase=?')
      .run(phase, binding && JSON.stringify(binding), id, expected);
    requireState(changed.changes, '操作已由另一客户端处理，请重新核对。');
  },
};

function finish(id, result) {
  db.prepare("UPDATE jobs SET phase='completed',result=? WHERE id=? AND phase='running'")
    .run(JSON.stringify(result), id);
}

const active = new Set();
function launchAcp(connection, workspace, request) {
  const id = request.assignmentId;
  journal.move(id, 'ready', 'sending');
  active.add(id);
  const runId = randomUUID();
  const onSession = sessionId => journal.move(id, 'sending', 'running', { sessionId, runId });
  void runAcp(connection, workspace, prompt(request), { onSession, signal: shutdown.signal }).then(({ sessionId, text }) => {
    requireState(journal.read(id).binding?.sessionId === sessionId, 'ACP 会话编号变化。');
    finish(id, {
      revision: runId, summary: text, terminated: true,
      checks: ['已核对 ACP 会话编号', '收到了完整的 end_turn 回执', '请按工单验收标准核对正文'],
    });
  }).catch(error => {
    // The session binding is committed before session/prompt. Only a proven
    // pre-prompt failure releases the reservation for a manual retry.
    db.prepare(`UPDATE jobs SET warning=?, phase=CASE
      WHEN phase='sending' AND binding IS NULL THEN 'not_started' ELSE phase END WHERE id=?`)
      .run(error.notice ?? '未取得 ACP 交付，请核对本机客户端。', id);
  }).finally(() => active.delete(id));
}

function getSnapshot(id) {
  const { phase, request, binding, result, warning } = journal.read(id);
  if (phase === 'not_started') {
    return { observation: { assignmentId: id, generation: request.generation, status: phase, notice: warning }, warning: null };
  }
  const observation = binding?.runId ? {
    assignmentId: id, generation: request.generation, executionId: binding.runId, binding,
    status: phase === 'completed' ? 'completed' : 'running', result,
  } : null;
  return { observation, warning };
}

async function sync(project, connection, workspace, assignment) {
  const { id, request } = assignment;
  requireState(request.assignmentId === id && request.generation === assignment.generation &&
    request.context.connectionId === connection.id && assignment.hostId === connection.kind &&
    request.principal === 'local', '派工与连接不一致。');
  // A lost client database must never allow a running job to be submitted again.
  if (assignment.status === 'queued') {
    db.prepare("INSERT INTO jobs(id,project,request,phase) VALUES (?,?,?,'ready') ON CONFLICT DO NOTHING")
      .run(id, project, JSON.stringify(request));
  }
  requireState(db.prepare('SELECT 1 FROM jobs WHERE id=? AND project=?').get(id, project), '找不到原派工，请核对客户端。');
  const { phase, binding, request: saved } = journal.read(id);
  requireState(isDeepStrictEqual(saved, request), '同一派工的请求已变化。');
  if (assignment.status === 'running') {
    requireState(assignment.executionId === binding?.runId, '运行编号与客户端回执不一致。');
  }
  if (phase === 'completed' || phase === 'not_started') return getSnapshot(id);
  if (connection.kind === 'acp') {
    if (phase === 'ready') launchAcp(connection, workspace, saved);
    const state = getSnapshot(id);
    if (!active.has(id) && !state.warning) state.warning = '客户端已重启，无法确认原 ACP 进程。请核对原任务，不会自动重派。';
    return state;
  }
  const bamboo = connection.kind === 'bamboo';
  const adapter = bamboo ? createBambooHost({ host: bambooConfig(connection.url, workspace), journal }) : demo;
  if (phase !== 'running') {
    if (bamboo) {
      try { await adapter.submit(saved); }
      catch (error) {
        const session = journal.read(id).binding?.sessionId;
        if (session) return { warning: (error.notice ?? 'Bamboo 的启动状态未知，请核对原会话。') + ' 会话 ' + session };
        throw error;
      }
    } else {
      const { context, previousDelivery, ...sample } = saved;
      const { executionId } = demo.submit(sample);
      journal.move(id, 'ready', 'running', { runId: executionId, sessionId: id });
    }
  } else {
    const result = await adapter.inspect({ principal: 'local', assignmentId: id });
    requireState(result?.executionId === binding.runId && result.generation === request.generation &&
      result.assignmentId === id, '本机执行与原派工不一致。');
    if (result.status === 'completed') finish(id, result.result);
  }
  return getSnapshot(id);
}

async function handle({ op, projectId, connectionId, assignment }) {
  if (op === 'catalog') return { clientId, connections: Array.from(registry.values(), ({ id, name, kind }) => ({ id, name, kind })) };
  const connection = registry.get(connectionId);
  requireState(connection && /^[a-f0-9-]{36}$/.test(projectId), '连接或项目不存在。');
  const workspace = join(home, 'projects', projectId, 'workspace');
  requireState(realpathSync(workspace) === workspace, '工作区路径已发生变化。');
  const config = JSON.stringify(connection);
  const saved = db.prepare('SELECT config FROM connections WHERE project=? AND id=?').get(projectId, connectionId);
  requireState(!saved || config === saved.config, '本机配置已更改，请使用新的连接编号。');
  if (op === 'connect') {
    let detail = '本机演练，不会执行真实任务。';
    if (connection.kind === 'bamboo') {
      await createBambooHost({ host: bambooConfig(connection.url, workspace), journal }).compatible();
      detail = 'Bamboo 支持按运行编号读取交付。';
    } else if (connection.kind === 'acp') {
      try { accessSync(connection.command, constants.X_OK); }
      catch { return { error: '此客户端未安装可用的 ACP 入口。' }; }
      await probeAcp(connection, workspace, { signal: shutdown.signal });
      detail = 'ACP 握手成功。模型登录与任务权限在本机执行时核对。';
    }
    db.prepare('INSERT OR IGNORE INTO connections VALUES (?,?,?)').run(projectId, connectionId, config);
    return { detail };
  }
  requireState(saved && op === 'sync', '请先连接所选主机。');
  return sync(projectId, connection, workspace, assignment);
}

// One pending operation per registration or assignment. Slow handshakes and
// HTTP requests must not block another project's dispatch, review or shutdown.
const pending = new Map();
async function poll(message) {
  if (message.op === 'catalog') return handle(message);
  const key = JSON.stringify([message.op, message.projectId, message.connectionId, message.assignment?.id]);
  if (!pending.has(key)) {
    const operation = handle(message).catch(error => ({ error: error.notice ?? '本机客户端暂时不可用，请核对连接。' }));
    pending.set(key, operation);
  }
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), 15); });
  const response = await Promise.race([pending.get(key), timeout]);
  clearTimeout(timer);
  if (!response) return { pending: true };
  pending.delete(key);
  return response;
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
function stop() {
  if (shutdown.signal.aborted) return;
  shutdown.abort();
  input.close();
  process.stdin.destroy();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.stdin.on('end', stop);
process.stdout.on('error', stop);
for await (const line of input) {
  if (shutdown.signal.aborted) break;
  let response;
  try { response = await poll(JSON.parse(line)); }
  catch (error) { response = { error: error.notice ?? '本机客户端暂时不可用，请核对连接。' }; }
  if (!shutdown.signal.aborted) process.stdout.write(JSON.stringify(response) + '\n');
}
stop();
