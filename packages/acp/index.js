// Adapted from Dubhive 00c1e6570217fdf05de31caff91d808870ecbb0d,
// src/acp.mjs (ACP v1 stdio transport). See tests/client*.test.js.
import { spawn } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sessionHome } from './session-home.js';
import { toolActivity } from './progress.js';

const maxFrame = 2 * 1024 * 1024;
const maxStream = 32 * 1024 * 1024;
const maxText = 262144;
const grouped = process.platform !== 'win32';

function failure(code, notice) {
  return Object.assign(new Error(notice), { code: 'ACP_' + code, notice });
}

const invalid = () => failure('PROTOCOL', '无法核对 ACP v1 的会话或响应，请检查客户端版本。');
const cancelled = () => failure('CANCELLED', 'ACP 执行已取消，请先核对原会话。');
const timedOut = () => failure('TIMEOUT', 'ACP 响应超时，请核对原客户端的运行状态。');
const disconnected = () => failure('DISCONNECTED', 'ACP 客户端已断开，未收到完整回执。');
const tooLarge = () => failure('LIMIT', 'ACP 消息超过大小限制，未送验。');
const login = () => failure('AUTH', '请先在本机客户端完成登录或更新授权。');

function visible(item) {
  const audience = item?.annotations?.audience;
  return audience == null || (Array.isArray(audience) && audience.includes('user'));
}

function rpcError(error) {
  if (!Number.isInteger(error?.code) || typeof error.message !== 'string') return invalid();
  if (error.code === -32000 || /authenticat|unauthorized|sign[ -]?in|log[ -]?in|api[ _-]?key|登录/i.test(error.message)) {
    return login();
  }
  // Never forward agent diagnostics, arguments or authentication material to the board.
  return failure('RPC', 'ACP 客户端报告错误（' + error.code + '），请在本机核对。');
}

// Give the peer a chance to read cancellation and exit on EOF. On Unix the
// launcher and its children share a private process group, including wrappers.
async function release(child, closed) {
  child.stdin.end();
  if (!child.pid) return;
  const kill = signal => {
    try {
      return grouped ? process.kill(-child.pid, signal) : child.kill(signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw failure('STOP', '无法确认 ACP 客户端已退出，请手动核对。');
    }
  };
  await Promise.race([closed, delay(250, null, { ref: false })]);
  if (kill('SIGTERM')) {
    // A launcher may already have exited while its process group is still
    // draining. Racing against the closed launcher would skip this grace time.
    await delay(250);
    if (!grouped || kill(0)) kill('SIGKILL');
  }
  child.stdout.destroy();
  child.stdin.destroy();
  if (!await Promise.race([closed, delay(1000, null, { ref: false })])) {
    throw failure('STOP', '无法确认 ACP 客户端已退出，请手动核对。');
  }
}

// Only the local client supplies the trusted executable and fixed argv. A workspace
// is a working directory, not a sandbox for the agent's own local permissions.
async function exchange({ command, args = [], id: kind }, workspace, prompt, env, { onSession, onProgress, beforePrompt, signal, timeoutMs, mcpServers = [], verifySession = false } = {}) {
  const probe = prompt === undefined;
  if (typeof workspace !== 'string' || !isAbsolute(workspace) || workspace.includes('\0') ||
      !command || typeof command !== 'string' || command.includes('\0') ||
      !Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0')) ||
      (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647))) {
    throw failure('CONFIG', '请检查本机 ACP 的启动命令、参数和工作区。');
  }
  if (signal?.aborted) throw cancelled();
  let child;
  try {
    child = spawn(command, args, {
      cwd: workspace, env, shell: false, windowsHide: true, detached: grouped, stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch {
    throw failure('START', '无法启动 ACP 客户端，请检查本机安装和工作区。');
  }
  const closed = new Promise(resolve => child.once('close', () => resolve(true)));
  const broken = Promise.withResolvers();
  let stopped = false, pending, sessionId, sequence = 0, total = 0, text = '';
  const tool = toolActivity();
  function publish(event) {
    if (!event || !onProgress) return;
    // A progress listener must never fail the ACP turn.
    try { onProgress(event)?.catch?.(() => {}); } catch {}
  }
  const stop = error => {
    stopped = true;
    broken.reject(error);
  };
  const abort = () => stop(cancelled());
  const timeout = setTimeout(() => stop(timedOut()), timeoutMs ?? 1800000);
  const setup = setTimeout(() => stop(timedOut()), 90000);
  signal?.addEventListener('abort', abort, { once: true });
  child.once('error', () => stop(failure('START', '无法启动 ACP 客户端，请检查本机安装和工作区。')));
  child.stdin.on('error', () => stop(disconnected()));
  child.stdout.on('error', () => stop(disconnected()));
  child.stdout.once('end', () => stop(disconnected()));

  function send(message) {
    const frame = JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n';
    if (Buffer.byteLength(frame) > maxFrame) throw tooLarge();
    child.stdin.write(frame);
  }

  function request(method, params) {
    if (stopped) throw disconnected();
    pending = { ...Promise.withResolvers(), id: ++sequence, method };
    send({ id: pending.id, method, params });
    return pending.promise;
  }

  function receive(frame) {
    if (frame?.jsonrpc !== '2.0') throw invalid();
    const { id, method, params, result, error } = frame;
    if (typeof method === 'string') {
      if (method === 'session/request_permission') {
        if (id != null) send({ id, result: { outcome: { outcome: 'cancelled' } } });
        throw failure('PERMISSION', '客户端请求审批，Dubhive 已取消本次请求。请在本机核对。');
      }
      if (id !== undefined) {
        send({ id, error: { code: -32601, message: 'Method not supported' } });
        return;
      }
      if (method === 'auth/status_update' && params?.state === 'unauthenticated') throw login();
      if (method !== 'session/update' || pending?.method !== 'session/prompt' || params?.sessionId !== sessionId) return;
      const update = params.update;
      if (!visible(update)) return;
      if (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update') {
        publish(tool(update));
        return;
      }
      const content = update?.content;
      if (update?.sessionUpdate !== 'agent_message_chunk' || content?.type !== 'text') return;
      if (!visible(content)) return;
      if (typeof content.text !== 'string') throw invalid();
      text += content.text;
      if (text.length > maxText * 2) throw tooLarge();
      if (content.text) publish({ type: 'message', text: content.text });
      return;
    }
    if (!pending || id !== pending.id || method !== undefined) throw invalid();
    if (error !== undefined) throw rpcError(error);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw invalid();
    pending.resolve(result);
    pending = undefined;
  }

  // Bound incomplete frames too. A peer can split a UTF-8 character across reads.
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let remainder = '';
  child.stdout.on('data', chunk => {
    if (stopped) return;
    try {
      total += chunk.length;
      if (total > maxStream) throw tooLarge();
      const lines = decoder.decode(chunk, { stream: true }).split('\n');
      lines[0] = remainder + lines[0];
      remainder = lines.pop();
      if (remainder.length > maxFrame) throw tooLarge();
      for (const line of lines) {
        if (Buffer.byteLength(line) > maxFrame) throw tooLarge();
        if (line.trim()) receive(JSON.parse(line));
      }
    } catch (error) {
      stop(error.notice ? error : invalid());
    }
  });

  async function run() {
    const init = await request('initialize', {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'dubhive', version: '0.2.0' },
    });
    if (init.protocolVersion !== 1) throw invalid();
    const { name, version } = init.agentInfo ?? {};
    const info = {
      name: typeof name === 'string' && name.trim() ? name.slice(0, 128) : basename(command),
      version: typeof version === 'string' ? version.slice(0, 128) : '',
    };
    if (probe && !verifySession) return info;
    if (mcpServers.length && init.agentInfo?.name?.toLowerCase() === 'bamboo') {
      throw failure('MCP', 'Bamboo ACP 不接受本次任务指定的 MCP 连接。');
    }
    ({ sessionId } = await request('session/new', { cwd: workspace, mcpServers,
      ...(kind === 'claude' && { _meta: { claudeCode: { options: { persistSession: false } } } }),
    }));
    if (typeof sessionId !== 'string' || !sessionId || sessionId.trim() !== sessionId || [...sessionId].length > 160 ||
        !sessionId.isWellFormed() || /[\x00-\x1f\x7f]/.test(sessionId)) throw invalid();
    if (probe) return info; // Explicit local login check. Never prompt or bind a job.
    clearTimeout(setup);
    await onSession?.(sessionId);
    // Local checks run only after the client has durably bound this session.
    if (beforePrompt) prompt += '\n\n' + await beforePrompt();
    const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
    if (result.sessionId !== undefined && result.sessionId !== sessionId) throw invalid();
    if (result.stopReason === 'cancelled') throw cancelled();
    if (result.stopReason !== 'end_turn') throw failure('INCOMPLETE', 'ACP 未正常结束本轮执行，未送验。');
    if (!text.trim() || !text.isWellFormed() || text.includes('\0')) throw failure('OUTPUT', '未收到有效的 ACP 可见正文。');
    if ([...text].length > maxText) throw tooLarge();
    return { sessionId, text };
  }

  try {
    return await Promise.race([broken.promise, run()]);
  } finally {
    stopped = true;
    clearTimeout(setup);
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    try {
      if (pending?.method === 'session/prompt' && child.stdin.writable) {
        send({ method: 'session/cancel', params: { sessionId } });
      }
    } finally {
      await release(child, closed);
    }
  }
}

async function isolated(client, workspace, prompt, options = {}) {
  const profile = await sessionHome(client, options.searchPath ?? client.searchPath)
    .catch(() => { throw failure('ISOLATION', '无法创建隔离的 ACP 会话目录，未启动执行端。'); });
  try { return await exchange(client, workspace, prompt, profile.env, options); }
  finally {
    await profile.close().catch(() => { throw failure('ISOLATION', '未能清理临时 ACP 会话目录，请在本机核对。'); });
  }
}

export async function probeAcp(client, workspace, options = {}) {
  return isolated(client, workspace, undefined, options);
}

export async function runAcp(client, workspace, prompt, options = {}) {
  if (typeof prompt !== 'string' || !prompt.trim() || !prompt.isWellFormed() || prompt.includes('\0')) {
    throw failure('CONFIG', '请提供有效的 ACP 任务内容。');
  }
  if (Buffer.byteLength(prompt) > maxFrame) throw tooLarge();
  return isolated(client, workspace, prompt, options);
}
