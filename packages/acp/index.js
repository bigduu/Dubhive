// Adapted from Dubhive 00c1e6570217fdf05de31caff91d808870ecbb0d,
// src/acp.mjs (ACP v1 stdio transport). See tests/client*.test.js.
import { spawn } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isolationFor, provider, supportsSessionMcp } from './providers.js';
import { advertisedModels } from '../harness-wire.js';
import { sessionHome } from './session-home.js';
import { openCodeProject } from './opencode-project.js';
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
const resumeFailed = () => failure('RESUME', '执行端无法恢复原生会话，未创建新会话。请在本机核对会话记录和工作区。');

function validSessionId(id) {
  return typeof id === 'string' && id && id.trim() === id && [...id].length <= 160 &&
    id.isWellFormed() && !/[\x00-\x1f\x7f]/.test(id);
}

function resumeMethod(capabilities) {
  // Prefer opening without a transcript replay. Never switch methods after
  // an explicit open has been attempted, even if the agent advertises both.
  const resume = capabilities?.sessionCapabilities?.resume;
  if (resume === true || (resume && typeof resume === 'object' && !Array.isArray(resume))) return 'session/resume';
  if (capabilities?.loadSession === true) return 'session/load';
}

const invalidProject = () => failure('PROJECT', '原生项目未绑定或执行端未确认该项目，未发送任务。');

// The extension is negotiated for every new process. Discovering an installed
// launcher does not imply permission to select an account's native project.
function capabilitiesFor(agent, method) {
  const { nativeProject = 'none', model = true } = agent?._meta?.dubhive ?? {};
  if (!['none', 'optional', 'required'].includes(nativeProject) || typeof model !== 'boolean') throw invalid();
  return { resume:!!method, model, nativeProject };
}

function sessionMeta(kind, persistent, mode, projectId) {
  const meta = provider(kind)?.sessionMeta?.(persistent);
  if (projectId === undefined) {
    if (mode === 'required') throw invalidProject();
    return meta;
  }
  if (mode === 'none' || typeof projectId !== 'string' || !projectId.isWellFormed() ||
      !projectId || [...projectId].length > 128 || /[\p{Cc}\s]/u.test(projectId)) throw invalidProject();
  return { ...meta, dubhive:{ projectId } };
}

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
  const kill = async signal => {
    try {
      return grouped ? process.kill(-child.pid, signal) : child.kill(signal);
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      // On macOS an exiting group can reject a signal just before close.
      // Require both the launcher close and a now-absent process group.
      if (process.platform === 'darwin' && error.code === 'EPERM' &&
          await Promise.race([closed, delay(1000, false)])) {
        // Claude's launcher can close before macOS retires the group.
        for (let attempt = 0; attempt < 10; attempt++) {
          try { process.kill(-child.pid, 0); }
          catch (probe) {
            if (probe.code === 'ESRCH') return false;
            if (probe.code !== 'EPERM') break;
          }
          await delay(50);
        }
      }
      throw failure('STOP', '无法确认 ACP 客户端已退出，请手动核对。');
    }
  };
  await Promise.race([closed, delay(250, null, { ref: false })]);
  if (await kill('SIGTERM')) {
    // A launcher may already have exited while its process group is still
    // draining. Racing against the closed launcher would skip this grace time.
    await delay(250);
    if (!grouped || await kill(0)) await kill('SIGKILL');
  }
  child.stdout.destroy();
  child.stdin.destroy();
  if (!await Promise.race([closed, delay(1000, null, { ref: false })])) {
    throw failure('STOP', '无法确认 ACP 客户端已退出，请手动核对。');
  }
}

const probe = Symbol('initialize only');

function validatePrompt(text) {
  if (typeof text !== 'string' || !text.trim() || !text.isWellFormed() || text.includes('\0')) {
    throw failure('CONFIG', '请提供有效的 ACP 任务内容。');
  }
  if (Buffer.byteLength(text) > maxFrame) throw tooLarge();
}

// Account for bytes before decoding. Keep the request that owned the first
// byte so a partial idle update cannot become the next prompt's output.
function frameReader(receive) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let remainder = '', size = 0, owner;
  return (chunk, current) => {
    for (let start = 0; start < chunk.length;) {
      if (!size) owner = current();
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      size += part.length;
      if (size > maxFrame) throw tooLarge();
      remainder += decoder.decode(part, { stream: end === -1 });
      if (end === -1) return;
      if (remainder.trim()) receive(JSON.parse(remainder), owner);
      remainder = '';
      size = 0;
      start = end + 1;
    }
  };
}

function progress(turn, update) {
  if (!visible(update)) return;
  let event;
  if (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update') {
    event = turn.tool(update);
  } else {
    const content = update?.content;
    if (update?.sessionUpdate !== 'agent_message_chunk' || content?.type !== 'text' || !visible(content)) return;
    if (typeof content.text !== 'string') throw invalid();
    if (!content.text) return;
    turn.text += content.text;
    if (turn.text.length > maxText * 2) throw tooLarge();
    event = { type: 'message', text: content.text };
  }
  // A best-effort progress sink cannot fail the execution.
  if (event) try { turn.onProgress?.(event)?.catch?.(() => {}); } catch {}
}

// Only the local client supplies the trusted executable and fixed argv. A
// conversation owns one process, one private home and one ACP session, even
// when its peer disconnects between prompts. It never reconnects implicitly.
export function acpConversation(client, workspace, { mcpServers = [], searchPath, storage, resumeId, modelId } = {}) {
  const { command, args = [], nativeProjectId } = client;
  const kind = isolationFor(client);
  const persistent = storage !== undefined;
  const openCode = client.projectAdapter === 'opencode';
  async function confirmProject(sid) {
    const actual = await openCodeProject(command, (await home).env, workspace, sid);
    if (!actual || (nativeProjectId !== undefined && actual !== nativeProjectId)) throw invalidProject();
    return actual;
  }
  let resumable = false;
  let home, child, closed, closing, pending, sessionId, turn;
  let sequence = 0, total = 0;

  function checkAlive() {
    if (closing) throw disconnected();
  }

  function send(message) {
    const frame = JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n';
    if (Buffer.byteLength(frame) > maxFrame) throw tooLarge();
    child.stdin.write(frame);
  }

  function request(method, params) {
    checkAlive();
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending = { id, method, resolve, reject };
      send({ id, method, params });
    });
  }

  async function dispose() {
    try {
      if (child) {
        try {
          if (pending?.method === 'session/prompt' && child.stdin.writable) {
            send({ method: 'session/cancel', params: { sessionId } });
          }
        } finally {
          pending?.reject(disconnected());
          pending = undefined;
          await release(child, closed);
        }
      }
    } finally {
      // close() can win a race with the very first asynchronous mkdir.
      const profile = await home?.catch(() => {});
      home = child = closed = undefined;
      await profile?.close().catch(() => { throw failure('ISOLATION', '未能清理临时 ACP 会话目录，请在本机核对。'); });
    }
  }

  function stop(error) {
    if (closing) return;
    closing = Promise.resolve().then(dispose);
    // While idle there is no prompt awaiting a cleanup error. Keep the
    // original promise for the owner to check when it calls close().
    closing.catch(() => {});
    turn?.reject(error);
  }

  function close() {
    stop(cancelled());
    return closing;
  }

  function receive(frame, owner) {
    if (closing) return;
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
      if (method === 'session/update' && pending?.method === 'session/prompt' &&
          owner === pending.id && params?.sessionId === sessionId) progress(turn, params.update);
      return;
    }
    if (!pending || owner !== pending.id || id !== pending.id || method !== undefined) throw invalid();
    if (error !== undefined) {
      const reason = rpcError(error);
      if (reason.code === 'ACP_RPC' && ['session/set_model','session/set_config_option'].includes(pending.method)) {
        throw failure('MODEL', '执行端不支持所选模型，请核对模型 ID 与 ACP 版本。');
      }
      if (reason.code === 'ACP_RPC' && (pending.method === 'session/load' || pending.method === 'session/resume')) {
        throw resumeFailed();
      }
      throw reason;
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw invalid();
    pending.resolve(result);
    pending = undefined;
  }

  async function connect(probing, verifySession) {
    if (typeof workspace !== 'string' || !isAbsolute(workspace) || workspace.includes('\0') ||
        !command || typeof command !== 'string' || command.includes('\0') ||
        !Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0')) ||
        !Array.isArray(mcpServers)) {
      throw failure('CONFIG', '请检查本机 ACP 的启动命令、参数和工作区。');
    }
    if (persistent && (typeof storage !== 'string' || !isAbsolute(storage) || storage.includes('\0'))) {
      throw failure('CONFIG', '请核对本机 ACP 会话存储目录。');
    }
    if (resumeId !== undefined && (!persistent || !validSessionId(resumeId))) throw resumeFailed();
    home = sessionHome(client, searchPath ?? client.searchPath, storage);
    const { env, localModel } = await home.catch(() => { throw failure('ISOLATION', '无法创建隔离的 ACP 会话目录，未启动执行端。'); });
    if (localModel && modelId && modelId !== localModel)
      throw failure('MODEL', '此执行端已绑定其他本地模型，请重新检测。');
    // The launching shell may itself be inside a different project's checkout.
    // Do not let its PWD or Git overrides redirect tools out of the assigned cwd.
    for (const key of Object.keys(env)) {
      if (/^(?:OLDPWD|PWD|GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX))$/i.test(key)) delete env[key];
    }
    env.PWD = workspace;
    checkAlive();
    const startError = () => failure('START', '无法启动 ACP 客户端，请检查本机安装和工作区。');
    try {
      child = spawn(command, args, {
        cwd: workspace, env, shell: false, windowsHide: true, detached: grouped, stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch { throw startError(); }
    closed = new Promise(resolve => child.once('close', () => resolve(true)));
    const disconnect = () => stop(disconnected());
    child.once('error', () => stop(startError()));
    child.once('exit', disconnect);
    child.stdin.on('error', disconnect);
    child.stdout.on('error', disconnect);
    child.stdout.once('end', disconnect);
    const read = frameReader(receive);
    child.stdout.on('data', chunk => {
      if (closing) return;
      try {
        total += chunk.length;
        if (total > maxStream) throw tooLarge();
        read(chunk, () => pending?.id);
      } catch (error) {
        stop(error.notice ? error : invalid());
      }
    });

    const init = await request('initialize', {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'dubhive', version: '0.2.0' },
    });
    if (init.protocolVersion !== 1) throw invalid();
    const { name, version } = init.agentInfo ?? {};
    const method = resumeMethod(init.agentCapabilities);
    const capabilities = capabilitiesFor(init.agentCapabilities, method);
    if (openCode) {
      if (name !== 'OpenCode' || !client.pluginVersion || !method || capabilities.nativeProject !== 'none') throw invalidProject();
      Object.assign(capabilities, { nativeProject:'required', projectSource:'git' });
    }
    const info = {
      capabilities,
      name: typeof name === 'string' && name.trim() ? name.slice(0, 128) : basename(command),
      version: typeof version === 'string' ? version.slice(0, 128) : '',
    };
    if (probing && !verifySession) return info;
    if (mcpServers.length && !supportsSessionMcp(kind, name)) {
      throw failure('MCP', '此执行端不接受本次任务指定的 MCP 连接。');
    }
    if (modelId && !localModel && !capabilities.model) throw failure('MODEL', '此执行端不支持指定模型。');
    resumable = persistent && capabilities.resume;
    if (openCode && !probing && !nativeProjectId) throw invalidProject();
    if (openCode && resumeId !== undefined) await confirmProject(resumeId);
    const meta = openCode ? undefined : sessionMeta(kind, persistent, capabilities.nativeProject, nativeProjectId);
    const params = { cwd: workspace, mcpServers, ...(meta && { _meta:meta }) };
    if (resumeId !== undefined && !method)
      throw failure('RESUME', '此执行端未声明原生会话恢复能力，未创建新会话。');
    const result = resumeId === undefined ? await request('session/new', params)
      : await request(method, { ...params, sessionId: resumeId });
    if (!openCode && result._meta?.dubhive?.projectId !== nativeProjectId) throw invalidProject();
    if (resumeId === undefined) {
      sessionId = result.sessionId;
      if (!validSessionId(sessionId) || (result.cwd !== undefined && result.cwd !== workspace)) throw invalid();
    } else {
      if ((result.sessionId !== undefined && result.sessionId !== resumeId) ||
          (result.cwd !== undefined && result.cwd !== workspace)) throw resumeFailed();
      sessionId = resumeId;
      // load can emit history until its reply. Only session/prompt owns live
      // updates. Drain already queued output with no request owning it.
      await delay(0);
    }
    if (openCode && probing) info.projectId = await confirmProject(sessionId);
    if (localModel) {
      if (probing) info.models = [localModel];
      return info;
    }
    // ACP config options supersede set_model. Only send the advertised
    // model selector, never a mode/permission switch supplied by a peer.
    const selector = Array.isArray(result.configOptions) && result.configOptions.find(option =>
      option?.type === 'select' && (option.category === 'model' || !option.category && option.id === 'model'));
    if (probing && client.accountRoot) {
      const choices = selector?.options ?? result.models?.availableModels;
      if (Array.isArray(choices)) info.models = advertisedModels(choices.map(o=>o?.value ?? o?.modelId));
    }
    if (modelId && selector) {
      if (!validSessionId(selector.id)) throw invalid();
      if (selector.currentValue !== modelId) {
        const updated = await request('session/set_config_option',{sessionId,configId:selector.id,value:modelId});
        if (!Array.isArray(updated.configOptions) ||
            !updated.configOptions.some(option=>option?.id===selector.id && option.currentValue===modelId))
          throw failure('MODEL','执行端未确认所选模型，未发送任务。');
      }
    } else if (modelId) await request('session/set_model', { sessionId, modelId });
    return info;
  }

  async function prompt(text, { onSession, onProgress, beforePrompt, signal, timeoutMs, verifySession } = {}) {
    checkAlive();
    if (turn) throw failure('BUSY', 'ACP 会话正在执行上一轮任务，请等待完成。');
    const interrupted = Promise.withResolvers();
    turn = { reject: interrupted.reject, text: '', tool: toolActivity(), onProgress };
    total = 0;
    let timeout, setup;
    const abort = () => stop(cancelled());

    async function run() {
      if (text !== probe) validatePrompt(text);
      if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)) {
        throw failure('CONFIG', '请检查本机 ACP 的超时时间。');
      }
      if (signal?.aborted) throw cancelled();
      signal?.addEventListener('abort', abort, { once: true });
      timeout = setTimeout(() => stop(timedOut()), timeoutMs ?? 1800000);
      if (!child) {
        setup = setTimeout(() => stop(timedOut()), 90000);
        const info = await connect(text === probe, verifySession);
        clearTimeout(setup);
        if (text === probe) return info;
      } else {
        // A caller may submit again in the response's own microtask. Drain
        // queued stdout and EOF while no request owns session updates.
        await delay(0);
      }
      // Bind each new job to the existing session before local checks or
      // delivery. Cancellation during either hook must prevent later sends.
      checkAlive();
      if (openCode) await confirmProject(sessionId);
      checkAlive();
      await onSession?.(sessionId, { resumable });
      checkAlive();
      if (beforePrompt) {
        text += '\n\n' + await beforePrompt();
        validatePrompt(text);
      }
      const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
      if (result.sessionId !== undefined && result.sessionId !== sessionId) throw invalid();
      if (result.stopReason === 'cancelled') throw cancelled();
      if (result.stopReason !== 'end_turn') throw failure('INCOMPLETE', 'ACP 未正常结束本轮执行，未送验。');
      const output = turn.text;
      if (!output.trim() || !output.isWellFormed() || output.includes('\0')) throw failure('OUTPUT', '未收到有效的 ACP 可见正文。');
      if ([...output].length > maxText) throw tooLarge();
      const u = result.usage;
      const usage = Number.isSafeInteger(u?.totalTokens) && u.totalTokens >= 0 ? { totalTokens:u.totalTokens } : null;
      if (usage && Number.isFinite(u.cost?.amount) && u.cost.amount >= 0 && typeof u.cost.currency === 'string' && /^[A-Z]{3}$/.test(u.cost.currency))
        usage.cost = { amount:u.cost.amount, currency:u.cost.currency };
      return { sessionId, text: output, ...(usage && { usage }) };
    }

    try {
      return await Promise.race([interrupted.promise, run()]);
    } catch (error) {
      stop(error);
      await closing;
      throw error;
    } finally {
      clearTimeout(setup);
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      turn = undefined;
      total = 0;
    }
  }

  return { get alive() { return !closing; }, prompt, close };
}

async function once(client, workspace, text, options) {
  const conversation = acpConversation(client, workspace, options);
  try { return await conversation.prompt(text, options); }
  finally { await conversation.close(); }
}

export async function probeAcp(client, workspace, options = {}) {
  return once(client, workspace, probe, options);
}

export async function runAcp(client, workspace, prompt, options = {}) {
  return once(client, workspace, prompt, options);
}
