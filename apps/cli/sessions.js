import { provider, isolationFor } from '../../packages/acp/providers.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { check, label } from './local.js';
import { localKey } from './shared.js';

const mismatch = '未能核对原会话、最近一轮交付或当前执行权限，已停止续接。';

// A thread is a chain of turns, scoped to a particular authorization and
// execution environment. An ACP session id alone cannot authorize a prompt.
export function threadBinding(journal, profile, job, { harness, mcpServers }) {
  if (job.thread === undefined) return;
  const { id, previousId, ticketId, botId, botRevision, runId, step } = job.thread ?? {};
  check(label(id) && label(ticketId) && label(botId) && Number.isSafeInteger(botRevision) && botRevision > 0 &&
    ((runId === null && step === null) || (label(runId) && Number.isSafeInteger(step) && step >= 0)) &&
    (!job.git || job.git.runId === runId) && (job.instruction === undefined ||
      (typeof job.instruction === 'string' && job.instruction.trim() && job.instruction.isWellFormed() &&
      !job.instruction.includes('\0') && [...job.instruction].length <= 4000)), mismatch);
  const scope = createHash('sha256').update(JSON.stringify([
    profile.projectId, profile.deviceId, profile.workspace, ticketId, botId, botRevision, runId, step,
    harness.id, harness.command, harness.args, harness.cli?.real, job.skills, job.mcp, mcpServers,
    profile.git?.repository, profile.git?.base, job.git?.mode, profile.git?.files,
    ...(job.pluginRevision !== undefined ? [{ pluginRevision:job.pluginRevision }] : []),
    ...(job.modelProfileId ? [{modelProfileId:job.modelProfileId}] : []),
    ...(harness.accountRoot ? [{ accountIdentity:harness.accountIdentity }] : []),
    ...(harness.pluginVersion ? [{ version:harness.pluginVersion, isolation:isolationFor(harness) }] : []),
    ...(harness.projectAdapter ? [harness.projectAdapter, harness.repository] : []),
    ...(job.repositoryKey ? [job.bindingId, job.repositoryKey] : []),
    ...(job.nativeProjectKey ? [{ key:job.nativeProjectKey, project:harness.nativeProjectId }] : []),
  ])).digest('hex');
  const key = localKey(job.bindingId, id);
  const last = journal.previous(key);
  if (previousId === null) check(id === job.id && !last, mismatch);
  else check(label(previousId) && last?.id === localKey(job.bindingId, previousId) && last.generation < job.generation &&
    last.scope === scope && last.sessionId && last.status === 'completed' && last.acknowledged, mismatch);
  if (last) check(job.nativeSessions === true && last.nativeId === last.sessionId && last.slot,
    '原会话没有本机持久化记录。请保留历史，另行派工。');
  // A discovery refresh can authorize a new executable at the same path.
  // Its new process may restore the thread, but cannot adopt an old peer.
  const launcher = JSON.stringify([harness.executable.identity, harness.cli?.identity, harness.searchPath]);
  return { id: key, scope, launcher, last, instruction: job.instruction, accountIdentity:harness.accountIdentity };
}

// Only local SQLite chooses a slot. Neither an ACP id nor a server-provided
// thread id can select a path. The profile is a sibling of the Git checkout.
export async function nativeProfile(home, turn, workspace, kind) {
  const slot = turn.last?.slot ?? randomUUID();
  const missing = '原生会话存储缺失或目录已变化，未启动新会话。请在原 Client 核对。';
  check(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(slot), missing);
  let created;
  try {
    const base = join(await realpath(home), 'sessions');
    check(base !== workspace && !base.startsWith(workspace + sep), '请将 Client 的数据目录放在工作区之外。');
    if (!turn.last) await mkdir(base, { mode: 0o700, recursive: true });
    await privateDirectory(base);
    const dir = join(base, slot), storage = join(dir, 'profile');
    const folder = provider(kind)?.sessionDir;
    const sessionDir = folder && join(dir, folder);
    const identityOf = async () => (await Promise.all([dir, storage, sessionDir].filter(Boolean).map(privateDirectory))).join('/');
    if (!turn.last) {
      await mkdir(dir, { mode: 0o700 });
      created = dir;
      await mkdir(storage, { mode: 0o700 });
      if (sessionDir) await mkdir(sessionDir, { mode: 0o700 });
    }
    const identity = await identityOf();
    check(!turn.last || identity === turn.last.identity, missing);
    // Only unused, newly created slots may be discarded after setup failure.
    async function discard() {
      if (created && await identityOf() === identity) {
        await rm(created, { recursive: true, force: true });
      }
    }
    return { slot, identity, storage, sessionDir, checkout: join(dir, 'checkout'), discard };
  } catch (error) {
    check(false, error.notice ?? (turn.last ? missing : '无法创建私有会话目录，请核对 Client 数据目录权限。'));
  }
}

export function nativeLauncher(client, dir) {
  const args = dir && provider(isolationFor(client))?.sessionArgs?.(client.args, dir, check);
  return args ? { ...client, args } : client;
}

export async function disposeSession(entry) {
  try { await entry.peer?.close(); }
  finally { await entry.directory?.close(); }
}

// The daemon executes one turn at a time. Only idle peers live in the pool.
// Removing a lease before checkout prevents expiry while Git or QA is busy.
export function sessionPool({ limit = 4, idleMs = 30 * 60 * 1000, log = console.error } = {}) {
  const idle = new Map(), closing = new Map();
  function take(id) {
    const entry = idle.get(id);
    if (entry) {
      idle.delete(id);
      clearTimeout(entry.timer);
    }
    return entry;
  }
  function retire(entry) {
    const done = disposeSession(entry)
      .catch(() => log('隔离会话清理未完成，请在本机核对。'))
      .finally(() => closing.delete(entry.threadId));
    closing.set(entry.threadId, done);
    return done;
  }
  return {
    async acquire({ id, scope, launcher, last }) {
      // Expiry removes the peer from idle before asynchronous process
      // cleanup. Never open its storage while that close is still draining.
      await closing.get(id);
      const entry = take(id);
      if (!entry) return;
      if (entry.peer.alive && entry.scope === scope && entry.launcher === launcher && entry.assignmentId === last?.id &&
          entry.sessionId === last?.sessionId) return entry;
      await retire(entry);
    },
    async release(turn, entry) {
      entry.threadId = turn?.id ?? entry.threadId;
      if (!turn || !entry.peer?.alive || !limit) return retire(entry);
      // Retaining a peer is optional. Failure to clear a delivered checkout
      // must never invalidate its durable Git receipt or leave a dirty lease.
      try { await entry.directory?.clear(); }
      catch {
        log('无法清空临时工作区，已放弃保留本次 ACP 进程。');
        return retire(entry);
      }
      if (idle.has(turn.id)) await retire(take(turn.id));
      while (idle.size >= limit) await retire(take(idle.keys().next().value));
      const timer = setTimeout(() => retire(take(turn.id)), idleMs);
      timer.unref?.();
      idle.set(turn.id, { ...entry, scope: turn.scope, launcher: turn.launcher, accountIdentity:turn.accountIdentity, timer });
    },
    async retireAccount(identity) {
      if (!identity) return;
      for (const [id,entry] of idle) if (entry.accountIdentity===identity) await retire(take(id));
    },
    async close() {
      for (const id of idle.keys()) retire(take(id));
      await Promise.all(closing.values());
    },
  };
}
