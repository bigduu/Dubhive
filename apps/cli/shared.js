import { randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { privateDirectory } from '../../packages/acp/session-home.js';
import { check, label } from './local.js';
import { WORKSPACE_ID } from '../../packages/resource-wire.js';
import { repositoryFor, uuid } from './repositories.js';

// Control characters cannot occur in validated wire identifiers. Keep all
// pre-existing local keys unchanged, even when a profile is upgraded in place.
export function localKey(bindingId, id) {
  return bindingId ? '\x1f' + bindingId + ':' + id : id;
}

export function wireKey(row) {
  if (!row?.id.startsWith('\x1f')) return row;
  const split = row.id.indexOf(':');
  return { ...row, bindingId: row.id.slice(1, split), id: row.id.slice(split + 1) };
}

export function authorizedJob(profile, job) {
  if (!label(job?.id) || !Number.isSafeInteger(job.generation) || job.generation < 1) return false;
  if (job.projectId === WORKSPACE_ID) return false;
  if (job.bindingId === undefined) return job.projectId === profile.projectId && job.repositoryKey === undefined;
  // Reauthorization to the old project can use a new binding. It must
  // receive the same fresh workspace as a grant to any other project.
  return uuid(job.projectId) && uuid(job.bindingId) && job.bindingId !== profile.deviceId &&
    (job.git ? uuid(job.repositoryKey) : job.repositoryKey === undefined);
}

// Only a local record can select an existing working directory. Distinct
// conversations in the same project do not share files. A native resume uses
// the original directory and fails closed if it was replaced or removed.
export async function sharedProfile(journal, profile, job) {
  if (job.git) {
    const { projectId, workspace, git } = repositoryFor(journal, job);
    return { ...profile, projectId, workspace, git };
  }
  const thread = job.thread ? job.thread.id : job.id;
  const key = localKey(job.bindingId, thread);
  const missing = '共享任务的独立工作目录不可用，请核对 Client 本机数据。';
  check(label(thread), missing);
  const previous = journal.sharedWorkspace(key);
  check(!job.thread?.previousId || previous, missing);
  const slot = previous?.slot ?? randomUUID();
  check(uuid(slot), missing);
  const base = join(await realpath(journal.home), 'workspaces');
  const source = profile.workspace.real;
  check(base !== source && !base.startsWith(join(source, sep)) && !source.startsWith(base + sep),
    '共享任务工作目录与本机登记的工作区重叠。');
  if (!previous) await mkdir(base, { recursive: true, mode: 0o700 });
  await privateDirectory(base);
  const path = join(base, slot);
  if (!previous) await mkdir(path, { mode: 0o700 });
  const identity = await privateDirectory(path);
  if (previous) check(previous.identity === identity, missing);
  else journal.saveSharedWorkspace(key, slot, identity);
  return { ...profile, git: undefined, projectId: job.projectId, workspace: { path, real: path, identity } };
}
