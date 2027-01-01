import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { WORKSPACE_ID } from '../../packages/resource-wire.js';
import { check, configFile, gitConfiguration, publicGit, verify, workspaceRef } from './local.js';

export const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
export const repositorySchema = 'CREATE TABLE IF NOT EXISTS repositories (singleton INTEGER PRIMARY KEY CHECK(singleton=1), grants TEXT NOT NULL)';
const missing = '请先使用 connect 登记本机运行时。';
const invalid = '请为每个仓库提供项目 UUID、工作区绝对路径和 Git 配置。';
const inside = (path, base) => path === base || path.startsWith(join(base, sep));

// No paths, executable metadata, remotes, argv or file lists go on the wire.
export const gitPool = entries => entries.map(({projectId,key,git})=>({projectId,key,git:publicGit(git)}));

export async function approvedRepositories(home, rows) {
  check(Array.isArray(rows) && rows.length <= 64, '配置需包含 repositories 数组，最多 64 项。');
  const root = realpathSync(home);
  const grants = [], aliases = new Set();
  for (const row of rows) {
    check(uuid(row?.projectId) && row.projectId !== WORKSPACE_ID && row.git &&
      Object.keys(row).every(k => ['projectId','workspace','git'].includes(k)), invalid);
    const workspace = workspaceRef(row.workspace);
    const git = await gitConfiguration(row.git, workspace);
    for (const path of [workspace.real, git.identity && git.origin, git.publish?.identity && git.publish.origin]) {
      if (path) check(!inside(root,path) && !['sessions','workspaces'].some(dir => inside(path,join(root,dir))),
        'Git 仓库不能与 Client 会话或工作目录重叠。');
    }
    const alias = row.projectId + ':' + git.repository;
    check(!aliases.has(alias), '同一项目的 Git 仓库别名不能重复。');
    aliases.add(alias);
    grants.push({projectId:row.projectId, workspace, git});
  }
  return grants;
}

export function readRepositories(db) {
  const row = db.query('SELECT grants FROM repositories WHERE singleton=1').get();
  return row ? JSON.parse(row.grants) : [];
}

// Compare fully resolved local permissions (including executable and repo
// identities), not public labels. Removing and re-adding always gets a new key.
export function replaceRepositories(db, grants) {
  const previous = new Map(readRepositories(db).map(({key,...entry}) => [JSON.stringify(entry),key]));
  const next = grants.map(entry=>({...entry,key:previous.get(JSON.stringify(entry)) ?? randomUUID()}));
  db.query('INSERT OR REPLACE INTO repositories VALUES (1,?)').run(JSON.stringify(next));
  return next;
}

// The daemon holds a single-writer lock on the execution journal. This CLI
// command can only replace the local repository allowlist, atomically, after
// all the (possibly slow) local Git/SSH checks succeed.
export async function repositories(home, config) {
  const path = join(home,'client.sqlite');
  const syncing = config !== undefined;
  let db;
  try { db = new Database(path,syncing ? {readwrite:true, create:false} : {readonly:true}); }
  catch { check(false,missing); }
  try {
    db.exec('PRAGMA busy_timeout=2500');
    const registration = db.query("SELECT json_extract(profile,'$.deviceId') id FROM device WHERE singleton=1");
    const device = registration.get()?.id;
    check(device,missing);
    if (!syncing) return db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='repositories'").get()
      ? readRepositories(db) : [];
    const grants = await approvedRepositories(home, configFile(config).repositories);
    db.exec(repositorySchema);
    return db.transaction(() => {
      check(registration.get()?.id===device, '运行时登记已变化，请重新同步。');
      return replaceRepositories(db,grants);
    }).immediate();
  } finally { db.close(); }
}

export function repositoryFor(journal, job) {
  check(uuid(job.repositoryKey) && uuid(job.bindingId), 'Git 仓库授权编号无效。');
  const record = journal.repositories().find(r=>r.key===job.repositoryKey && r.projectId===job.projectId);
  const target = job.git ?? job;
  check(record && record.git.repository === target.repository && (!job.git || record.git.base === target.base),
    'Git 仓库、项目或基线与本机授权不匹配。');
  verify(record.workspace, true);
  return record;
}
