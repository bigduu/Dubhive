import { setTimeout as delay } from 'node:timers/promises';
import { runAcp } from '../../packages/acp/index.js';
import { check, configure, label, metadata, preflight } from './local.js';
import { progressReporter } from './progress.js';

function serverOrigin(server) {
  if (URL.canParse(server)) {
    const url = new URL(server);
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    if (!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash &&
        (url.protocol === 'https:' || (local && url.protocol === 'http:'))) return url.origin;
  }
  check(false, '请指定 HTTPS 服务地址或回环地址，例如 http://127.0.0.1:3000。');
}

async function post({ server, token }, action, body, signal) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const timeout = AbortSignal.timeout(action === 'progress' ? 1500 : 10000);
  const response = await fetch(server + '/api/client/' + action, {
    method: 'POST', headers, body: JSON.stringify(body), redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    const notice = action === 'register' ? '配对失败，请检查配置或重新生成配对码。'
      : [401, 403].includes(response.status) ? '服务端未授权本次操作，请在项目内核对。'
      : '服务端拒绝本次请求，状态码 ' + response.status + '。';
    throw Object.assign(new Error(notice), { notice, status: response.status });
  }
  const data = await response.json();
  check(data && typeof data === 'object' && (['register', 'poll'].includes(action) || data.ok === true),
    '未收到有效的服务端回执。');
  return data;
}

export async function setup(journal, options) {
  const server = serverOrigin(options.server);
  check(label(options.code, 100), '请提供项目的一次性配对码。');
  const local = await configure(options);
  const registration = await post({ server }, 'register', { code: options.code, ...metadata(local) });
  const { token, deviceId, projectId, projectName } = registration;
  check(label(token, 512) && label(deviceId) && label(projectId) && label(projectName),
    '服务端未返回完整的注册信息。');
  journal.register({ ...local, server, token, deviceId, projectId, projectName });
}

async function deliver(journal, profile, receipt, signal) {
  try {
    await post(profile, 'report', receipt, signal);
  } catch (error) {
    // A cancelled queue item may disappear during local preflight. Never drop
    // a receipt if the model might have seen a prompt.
    if (receipt.status !== 'not_started' || ![404, 409].includes(error.status)) throw error;
  }
  journal.acknowledge(receipt.id);
}

export async function execute(journal, profile, job, signal) {
  check(job?.projectId === profile.projectId && label(job.id) && Number.isSafeInteger(job.generation) && job.generation > 0,
    '派工身份或项目与本机登记不匹配。');
  const claim = journal.claim(job);
  if (claim.receipt) return;
  const { id, generation, claimId } = claim;
  const key = { id, generation, claimId };
  const finish = async outcome => {
    const receipt = { ...key, ...outcome };
    journal.finish(receipt);
    await deliver(journal, profile, receipt, signal);
  };
  if (claim.sessionId) {
    return finish({ sessionId: claim.sessionId, status: 'unknown', notice: '原会话已绑定，不能再次派工。' });
  }
  let selected;
  try {
    check(!job.revoked, '本次派工授权已撤销。');
    selected = preflight(profile, job);
  } catch (error) {
    return finish({ status: 'not_started', notice: error.notice ?? '无法核对本机执行条件。' });
  }
  // Retry a lost start acknowledgement with the same durable claim. An HTTP
  // failure here must not be treated as an ACP failure or release the job.
  await post(profile, 'start', key, signal);
  let sessionId, refused = false;
  const progress = progressReporter(batch => post(profile, 'progress', { ...key, sessionId, ...batch }, signal));
  try {
    preflight(profile, job);
    const { text } = await runAcp(profile.harness, profile.workspace.real, selected.prompt, {
      signal, mcpServers: selected.mcpServers, onProgress: progress.add,
      async onSession(sid) {
        journal.bind(id, sid);
        sessionId = sid;
        try {
          await post(profile, 'report', { ...key, sessionId, status: 'running' }, signal);
        } catch (error) {
          // An explicit refusal precedes both the server binding and the ACP
          // prompt. A lost response could mean the server already bound it.
          refused = error.status === 409;
          throw error;
        }
        preflight(profile, job);
      },
    });
    return finish({ sessionId, status: 'completed', summary: text });
  } catch (error) {
    if (refused) return finish({ status: 'not_started', notice: '服务端拒绝绑定执行会话，任务尚未发送。' });
    const notice = error.notice ?? '本机或服务端回执不完整，请核对执行状态。';
    return finish(sessionId ? { sessionId, status: 'unknown', notice } : { status: 'not_started', notice });
  } finally {
    progress.stop();
  }
}

export async function daemon(journal, profile, signal) {
  for (const row of journal.interrupted()) {
    journal.finish({ ...row, status: 'unknown', notice: 'Client 在执行中断开，请核对原会话。' });
  }
  let active, previous;
  function warn(error) {
    const notice = error.notice || '暂时无法连接服务端或读取本机记录，将自动重试。';
    if (notice !== previous && !signal.aborted) console.error(notice);
    previous = notice;
  }
  while (!signal.aborted) {
    try {
      const available = !active;
      if (available) {
        for (const receipt of journal.pending()) await deliver(journal, profile, receipt, signal);
      }
      const { job } = await post(profile, 'poll', {}, signal);
      journal.heartbeat();
      if (available && job && !signal.aborted) {
        active = execute(journal, profile, job, signal).catch(warn).finally(() => { active = undefined; });
      }
    } catch (error) {
      warn(error);
    }
    await delay(1500, null, { signal }).catch(() => {});
  }
  await active;
}
