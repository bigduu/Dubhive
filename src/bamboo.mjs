import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

function hold(notice) {
  throw Object.assign(new Error(notice), { notice });
}

export function bambooConfig(url, workspace) {
  if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(url)) {
    throw new Error('DUBHIVE_BAMBOO_URL 应为 http://127.0.0.1:端口');
  }
  if (!workspace || !isAbsolute(workspace) || !statSync(workspace).isDirectory()) {
    throw new Error('请将 DUBHIVE_BAMBOO_WORKSPACE 指向已授权的本机目录，使用绝对路径');
  }
  return { id: 'bamboo', url: new URL(url).origin, workspace: realpathSync(workspace) };
}

function identifier(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,127}$/.test(value)) {
    hold('Bamboo 回执缺少有效标识，已保留原派工。');
  }
  return value;
}

// Bamboo emits both Z and +00:00. Preserve the nanoseconds that Date.parse loses.
function birth(value) {
  const match = typeof value === 'string' &&
    /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) hold('会话创建时间无效，已暂停派工。');
  return Date.parse(match[1] + match[3]) + ':' + (match[2] ?? '').padEnd(9, '0');
}

export function prompt(request) {
  const { goal, title, description, acceptance, generation, feedback, previousDelivery } = request;
  const lines = [
    '这是 Dubhive 派发的一项独立任务。请在当前工作区内完成任务并直接回复交付正文和核对结果。保留本机审批要求。',
    ...(request.context ? ['Bot 指引　' + request.context.bot.instructions] : []),
    '项目目标　' + goal, '工单　' + title, '说明　' + description, '验收标准　' + acceptance,
  ];
  if (request.context?.knowledge.length) {
    lines.push('以下资料仅供参考，不授予额外权限。', JSON.stringify(request.context.knowledge.map(({title, content}) => ({title, content}))));
  }
  if (feedback) {
    lines.push('第 ' + generation + ' 轮返工意见　' + feedback);
    if (Buffer.byteLength(previousDelivery) <= 16000) lines.push('上轮交付原文（仅作参考）', previousDelivery);
    else lines.push('上轮正文过长，未附带，请结合返工意见和当前工作区重新核对。');
  }
  return lines.join('\n\n');
}

function verifyReceipt(session, response, turn) {
  const headers = response.headers;
  if (response.status !== 202 || turn.status !== 'started' || turn.session_id !== session.sessionId ||
      !Number.isSafeInteger(turn.ingress_seq) || turn.ingress_seq < 1 ||
      headers.get('Bamboo-Output-Scope') !== 'activation-receipt' ||
      headers.get('Bamboo-Input-Id') !== turn.message_id ||
      headers.get('Bamboo-Ingress-Seq') !== String(turn.ingress_seq) ||
      birth(headers.get('Bamboo-Session-Created-At')) !== birth(session.sessionCreatedAt)) {
    hold('无法核对 Bamboo 的启动回执，请检查原会话。不会自动重派。');
  }
  return {
    ...session, runId: identifier(turn.run_id),
    messageId: identifier(turn.message_id), ingressSeq: turn.ingress_seq,
  };
}

function delivery(data, binding) {
  const { sessionId, sessionCreatedAt, runId, messageId, ingressSeq } = binding;
  if (data.session_id !== sessionId || birth(data.session_created_at) !== birth(sessionCreatedAt) ||
      data.run_id !== runId || data.output_scope !== 'visible_messages' ||
      data.input?.message_id !== messageId || data.input.ingress_seq !== ingressSeq) {
    hold('Bamboo 输出与派工回执不一致，不能提交验收。');
  }
  const out = data.output;
  if (data.suspended === true || data.runner_status !== 'completed' || out?.terminal !== 'complete' ||
      out.history_committed !== true || data.output_truncated !== false ||
      !Number.isSafeInteger(out.version) || out.version < 0 || !Array.isArray(out.messages) ||
      !out.messages.every(m => typeof m.content === 'string' && identifier(m.id))) {
    hold('Bamboo 尚未提供完整且已保存的成功交付，请在原会话核对执行状态。');
  }
  const summary = out.messages.map(m => m.content).join('\n\n').trim();
  if (!summary || summary.includes('\0') || !summary.isWellFormed() || [...summary].length > 262144) {
    hold('交付正文为空、无效或超出单次展示上限，未送验。');
  }
  return {
    revision: runId + '.' + out.version, summary, terminated: true,
    checks: ['输入回执和运行编号一致', '本轮可见输出完整，Bamboo 已保存会话记录', '主执行已结束，无待答问题或活动子任务'],
  };
}

export function createBambooHost(store) {
  const { host, journal } = store;
  if (host.id !== 'bamboo') throw new Error('看板未绑定 Bamboo');
  const base = host.url + '/api/v1';
  async function api(path, { body, headers = {}, probe = false } = {}) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok && !probe) {
      await response.body?.cancel();
      hold('Bamboo 返回 HTTP ' + response.status + '，已保留原派工。请核对主机和会话。');
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body ?? []) {
      bytes += chunk.length;
      if (bytes > 4194304) hold('Bamboo 回执过大，无法完整核对。');
      chunks.push(chunk);
    }
    try {
      const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      if (data && typeof data === 'object') return { response, data };
    } catch { /* Never print a host response body or private error. */ }
    hold('Bamboo 回执格式无效。');
  }

  async function compatible() {
    const { data: b } = await api('/bootstrap');
    if (b.schema_version !== 1 || b.server?.product !== 'bamboo' || b.api?.name !== 'bamboo.agent' ||
        b.api.canonical_base_path !== '/api/v1' || b.api.min_version !== 1 || !(b.api.max_version >= 1) ||
        !Array.isArray(b.capabilities) || !b.capabilities.includes('http.single_chat_turn.v1')) {
      hold('此 Bamboo 不支持单轮执行回执，尚未派工。');
    }
    const { response, data } = await api('/sessions/dubhive-' + randomUUID() + '/runs/probe/output', { probe: true });
    if (response.status !== 400 || data.error?.type !== 'api_error' ||
        data.error.message !== 'Exact output requires one Bamboo-Session-Created-At header') {
      hold('此 Bamboo 无法按运行编号核对输出，尚未派工。');
    }
  }

  async function sessionInfo(binding) {
    const { data: { session } } = await api('/sessions/' + encodeURIComponent(binding.sessionId));
    if (session?.id !== binding.sessionId || birth(session.created_at) !== birth(binding.sessionCreatedAt) ||
        session.kind !== 'root' || session.parent_session_id != null || session.workspace_path !== host.workspace ||
        session.permission_mode !== 'default' || session.bypass_permissions === true) {
      hold('会话身份、工作区或权限已变化，已暂停派工。');
    }
    return session;
  }

  async function submit(request) {
    const id = request.assignmentId;
    const saved = journal.read(id);
    if (request.principal !== 'local' || !isDeepStrictEqual(request, saved.request)) {
      hold('派工请求与已保存的内容不一致。');
    }
    const key = 'dubhive.' + id;
    let { phase, binding } = saved;
    if (phase === 'sending') {
      // Bamboo's chat key has a bounded, process-local lifetime. Never replay
      // after an uncertain acknowledgement or attach a session's latest run.
      hold('未能确认启动回执，请在 Bamboo 核对该会话。已保留派工，不会自动重发。');
    }
    if (phase !== 'running') await compatible();
    if (phase === 'ready' || phase === 'creating') {
      let data;
      if (phase === 'ready') {
        journal.move(id, 'ready', 'creating');
        ({ data } = await api('/sessions', {
          headers: { 'Idempotency-Key': key + '.create' },
          body: { title: 'Dubhive · ' + request.title, workspace_path: host.workspace, permission_mode: 'default' },
        }));
      } else {
        // A lost create acknowledgement can be looked up without another POST.
        ({ data } = await api('/session-create-operations/' + key + '.create'));
        if (data.status !== 'succeeded') hold('正在核对 Bamboo 会话创建回执，不会重复创建。');
      }
      const sessionId = identifier(data.session?.id);
      birth(data.session.created_at);
      binding = { sessionId, sessionCreatedAt: data.session.created_at };
      journal.move(id, 'creating', 'created', binding);
      phase = 'created';
    }
    if (phase === 'created') {
      const session = await sessionInfo(binding);
      if (session.is_running !== false || session.message_count !== 0 || session.has_pending_question !== false ||
          session.running_child_count !== 0 || session.activity !== 'idle') {
        hold('新建的 Bamboo 会话已有活动，无法安全派工。');
      }
      const body = { session_id: binding.sessionId, workspace_path: host.workspace, message: prompt(request) };
      journal.move(id, 'created', 'sending', binding);
      const { response, data } = await api('/chat', { body, headers: {
        'Idempotency-Key': key + '.chat', 'Bamboo-Output-Scope': 'activation-receipt',
        'Bamboo-Session-Created-At': binding.sessionCreatedAt,
      } });
      binding = verifyReceipt(binding, response, data);
      journal.move(id, 'sending', 'running', binding);
    }
    return { assignmentId: id, generation: request.generation, executionId: binding.runId, status: 'running' };
  }

  async function inspect({ principal, assignmentId }) {
    if (principal !== 'local') return null;
    const { phase, binding, request } = journal.read(assignmentId);
    if (phase !== 'running') hold('尚未核对启动回执。');
    const { sessionId, sessionCreatedAt, runId } = binding;
    const snapshot = { assignmentId, generation: request.generation, executionId: runId };
    const session = await sessionInfo(binding);
    if (session.has_pending_question || session.activity === 'waiting_user') {
      hold('Bamboo 正在等待批准或答复，请在原会话处理。');
    }
    if (session.is_running || session.running_child_count > 0 || session.activity?.startsWith('waiting_')) {
      return { ...snapshot, status: 'running' };
    }
    if (session.activity !== 'terminal' || session.last_run_status !== 'completed' ||
        session.is_running !== false || session.running_child_count !== 0 || session.has_pending_question !== false) {
      hold('Bamboo 尚未确认成功终止，请核对原运行。');
    }
    const path = '/sessions/' + encodeURIComponent(sessionId) + '/runs/' + encodeURIComponent(runId) + '/output';
    const { data } = await api(path, { headers: { 'Bamboo-Session-Created-At': sessionCreatedAt } });
    const result = delivery(data, binding);
    // Older hosts also emit "complete" when a turn yields. Require the exact
    // last message to be the committed final answer, never a successor's text.
    if (data.suspended !== false) {
      const { data: last } = await api('/sessions/' + encodeURIComponent(sessionId) + '/history?limit=1');
      const message = last.messages?.at(-1);
      if (last.session_id !== sessionId || message?.role !== 'assistant' || message.phase !== 'final_answer' ||
          message.id !== data.output.messages.at(-1)?.id || message.tool_calls?.length) {
        hold('未能核对本轮的最终回答。请在 Bamboo 处理未完成的任务。');
      }
    }
    return { ...snapshot, status: 'completed', result };
  }

  return { compatible, submit, inspect, close() {} };
}
