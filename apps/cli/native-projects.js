import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { WORKSPACE_ID, WORKSPACE_SCOPE } from '../../packages/resource-wire.js';
import { check, label, nativeHarness } from './local.js';
import { uuid } from './repositories.js';

export const nativeProjectSchema = `CREATE TABLE IF NOT EXISTS native_projects (
  key TEXT PRIMARY KEY, projectId TEXT NOT NULL, harnessId TEXT NOT NULL, nativeId TEXT NOT NULL,
  name TEXT NOT NULL, UNIQUE(harnessId,nativeId), UNIQUE(projectId,harnessId,name))`;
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
  return row.nativeId;
}

function add(db, profile, { project:projectId, plugin:harnessId, native:nativeId, name }) {
  check(project(projectId), '请使用具体的 DubHive 项目 UUID。');
  check(nativeHarness(profile, harnessId), '请用 dubhive status 确认插件已就绪并支持原生项目。');
  check(label(nativeId, 128) && nativeId.length <= 128 && !/[\s\p{Cc}]/u.test(nativeId), '请提供有效的原生项目 ID。');
  check(label(name, 100) && !/\p{Cc}/u.test(name) && !name.includes(nativeId),
    '请指定 1–100 字的公开名称，不要包含原生项目 ID。');
  check(projectGrants(db).length < 64, '每个运行时最多登记 64 个原生项目。');
  const inserted = db.query('INSERT OR IGNORE INTO native_projects VALUES (?,?,?,?,?)')
    .run(randomUUID(), projectId, harnessId, nativeId, name);
  check(inserted.changes, '此插件已登记同一原生项目或项目内已有同名授权，请先核对授权列表。');
}

// Like repository grants, this table may be edited while the daemon runs.
// Never replace a row in place. Rebinding gets a fresh, opaque grant ID.
export function nativeProjects(home, action, options) {
  const missing = '请先登记本机运行时。';
  let db;
  try { db = new Database(join(home, 'client.sqlite'), { readwrite:true, create:false }); }
  catch { check(false, missing); }
  try {
    db.exec('PRAGMA busy_timeout=2500');
    return db.transaction(() => {
      const registration = db.query('SELECT profile FROM device WHERE singleton=1').get();
      check(registration, missing);
      db.exec(nativeProjectSchema);
      if (action === 'add') add(db, JSON.parse(registration.profile), options);
      if (action === 'remove') {
        check(uuid(options.key) && db.query('DELETE FROM native_projects WHERE key=?').run(options.key).changes,
          '请使用本机授权列表中的 --key 撤销原生项目。');
      }
      return projectGrants(db);
    }).immediate();
  } finally { db.close(); }
}
