import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { probeAcp } from '../../packages/acp/index.js';
import { inspectRepository, openCheckout } from './opencode-checkout.js';
import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../packages/resource-wire.js';
import { check, label, nativeHarness, verify } from './local.js';
import { uuid } from './repositories.js';

export const nativeProjectSchema = `CREATE TABLE IF NOT EXISTS native_projects (
  key TEXT PRIMARY KEY, projectId TEXT NOT NULL, harnessId TEXT NOT NULL, nativeId TEXT NOT NULL,
  name TEXT NOT NULL, UNIQUE(harnessId,nativeId), UNIQUE(projectId,harnessId,name));
  CREATE TABLE IF NOT EXISTS native_project_sources (key TEXT PRIMARY KEY, nativeId TEXT UNIQUE NOT NULL, body TEXT NOT NULL)`;
const project = id => uuid(id) && id !== WORKSPACE_ID && id !== WORKSPACE_SCOPE;
const invalid = '原生项目、插件或项目授权已变化，请在 Client 核对。';

// Never expose the plugin's actual project ID, even to the DubHive project admin.
export function projectGrants(db) {
  return db.query('SELECT projectId,harnessId,key,name FROM native_projects ORDER BY rowid').all();
}

export function resolveNativeProject(db, { projectId, harnessId, nativeProjectKey }) {
  check(project(projectId) && uuid(nativeProjectKey) && label(harnessId), invalid);
  const row = db.query('SELECT nativeId FROM native_projects WHERE projectId=? AND harnessId=? AND key=?')
    .get(projectId, harnessId, nativeProjectKey);
  check(row, invalid);
  const source = db.query('SELECT body FROM native_project_sources WHERE key=? AND nativeId=?').get(nativeProjectKey,row.nativeId);
  return {nativeId:row.nativeId, repository:source && JSON.parse(source.body)};
}

function add(db, profile, { project:projectId, plugin:harnessId, native:nativeId, name }, repository) {
  check(project(projectId), '请使用具体的 DubHive 项目 UUID。');
  const plugin = nativeHarness(profile, harnessId);
  check(plugin, '请用 dubhive status 确认插件已就绪并支持原生项目。');
  check(!!repository === !!plugin.projectAdapter, '请按插件要求选择 --repo 或 --native。');
  check(label(nativeId, 128) && nativeId.length <= 128 && !/[\s\p{Cc}]/u.test(nativeId), '请提供有效的原生项目 ID。');
  check(label(name, 100) && !/\p{Cc}/u.test(name) && !name.includes(nativeId),
    '请指定 1–100 字的公开名称，不要包含原生项目 ID。');
  check(projectGrants(db).length < 64, '每个运行时最多登记 64 个原生项目。');
  const key = randomUUID();
  if (repository) check(db.query('INSERT OR IGNORE INTO native_project_sources VALUES (?,?,?)')
    .run(key,nativeId,JSON.stringify(repository)).changes, '此 OpenCode 原生项目已登记，请核对授权列表。');
  const inserted = db.query('INSERT OR IGNORE INTO native_projects VALUES (?,?,?,?,?)')
    .run(key, projectId, harnessId, nativeId, name);
  check(inserted.changes, '此插件已登记同一原生项目或项目内已有同名授权，请先核对授权列表。');
}

// Like repository grants, this table may be edited while the daemon runs.
// Never replace a row in place. Rebinding gets a fresh, opaque grant ID.
function openGrants(home) {
  const missing = '请先登记本机运行时。';
  let db;
  try { db = new Database(join(home, 'client.sqlite'), { readwrite:true, create:false }); }
  catch { check(false, missing); }
  try {
    db.exec('PRAGMA busy_timeout=2500;' + nativeProjectSchema);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function registration(db) {
  const row = db.query('SELECT profile FROM device WHERE singleton=1').get();
  check(row, '请先登记本机运行时。');
  return JSON.parse(row.profile);
}

// Derive the provider ID from a real, disposable session in a private
// snapshot. No prompt, personal account, or caller-supplied ID is involved.
export async function grantRepository(home, options) {
  const db = openGrants(home);
  let tmp;
  try {
    const plugin = nativeHarness(registration(db),options.plugin);
    check(project(options.project) && plugin?.projectAdapter === 'opencode' && !options.native,
      '请指定支持 OpenCode 项目的插件和一个具体项目。');
    verify(plugin.executable,false);
    const repository = await inspectRepository(options.repo);
    const base = await realpath(home);
    check(base !== repository.root && !base.startsWith(repository.root+sep) &&
      !repository.root.startsWith(base+sep), '仓库与 Client 数据目录必须分开。');
    tmp = await mkdtemp(join(base,'probe-'));
    const cwd = await openCheckout(repository,join(tmp,'checkout'),false);
    const info = await probeAcp(plugin,cwd,{verifySession:true,timeoutMs:30000});
    return db.transaction(() => {
      const current = registration(db);
      const active = nativeHarness(current,options.plugin);
      check(active?.pluginVersion === plugin.pluginVersion && active.executable.identity === plugin.executable.identity,invalid);
      add(db,current,{...options,native:info.projectId},repository);
      return projectGrants(db);
    }).immediate();
  } finally {
    db.close();
    if (tmp) await rm(tmp,{recursive:true,force:true});
  }
}

export function nativeProjects(home, action, options) {
  const db = openGrants(home);
  try {
    return db.transaction(() => {
      const profile = registration(db);
      if (action === 'add') add(db,profile,options);
      if (action === 'remove') {
        check(uuid(options.key) && db.query('DELETE FROM native_projects WHERE key=?').run(options.key).changes,
          '请使用本机授权列表中的 --key 撤销原生项目。');
        db.query('DELETE FROM native_project_sources WHERE key=?').run(options.key);
      }
      return projectGrants(db);
    }).immediate();
  } finally { db.close(); }
}
