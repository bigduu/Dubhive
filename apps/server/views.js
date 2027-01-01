import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, field, id } from './data.js'

const edits = ['name', 'visibility', 'definition', 'sharedProjects']

function encode(db, value) {
  check(value && typeof value === 'object' && !Array.isArray(value), '视图定义必须是 JSON 对象。')
  let text
  try { text = JSON.stringify(value) } catch { check(false, '视图定义层级过多。') }
  check(Buffer.byteLength(text) <= 65536, '视图定义不能超过 64 KiB。')
  check(db.query('SELECT json_valid(?) AS valid').get(text).valid, '视图定义层级过多。')
  return text
}

// References to a specific entity cannot be shared with a wider audience.
// Filters like "unassigned" or "no project" resolve locally on every board.
const entityKeys = new Set(['project','assignee','creator','bot','workflow','goal','parent','leadId'])
function portable(node,depth=0) {
  if (!node) return true
  if (depth>4) return false
  if (Array.isArray(node.nodes)) return node.nodes.every(child=>portable(child,depth+1))
  return !entityKeys.has(node.key) || (Array.isArray(node.values) && node.values.every(v=>v==='without'))
}

export function createViews(db, access) {
  db.exec(`CREATE TABLE IF NOT EXISTS saved_views (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, projectId TEXT REFERENCES access_projects,
    ownerId TEXT NOT NULL REFERENCES access_users, name TEXT NOT NULL,
    visibility TEXT NOT NULL CHECK(visibility IN ('private','shared','workspace')),
    revision INTEGER NOT NULL, definition TEXT NOT NULL CHECK(json_type(definition)='object'),
    CHECK((scope='board' AND projectId IS NOT NULL AND visibility!='workspace') OR
      (scope IN ('projects','issues') AND projectId IS NULL AND visibility!='shared'))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS view_audience (
    viewId TEXT NOT NULL REFERENCES saved_views ON DELETE CASCADE,
    project TEXT NOT NULL REFERENCES access_projects, PRIMARY KEY(viewId,project)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS views_owner ON saved_views(ownerId);
  CREATE INDEX IF NOT EXISTS views_shared ON saved_views(projectId) WHERE visibility='shared'`)

  // Project access also gates the author's own views. Definitions are opaque:
  // no saved filter can broaden the set of entities returned on the board.
  // Workspace views share a portable filter over each viewer's own board.
  // A fixed audience must instead be able to open every named project.
  const audience = db.query('SELECT project FROM view_audience WHERE viewId=? ORDER BY project')
  function expose(row) {
    if (row && !row.projectId) {
      const sharedProjects = audience.all(row.id).map(item=>item.project)
      if (sharedProjects.length) return {...row,visibility:'shared',sharedProjects}
    }
    return row
  }
  const visible = `(ownerId=?1 OR visibility IN ('shared','workspace') OR (
    EXISTS(SELECT 1 FROM view_audience a WHERE a.viewId=saved_views.id)
    AND NOT EXISTS(SELECT 1 FROM view_audience a WHERE a.viewId=saved_views.id
      AND NOT EXISTS(SELECT 1 FROM access_effective_roles r WHERE r.userId=?1 AND r.projectId=a.project))
    )) AND (projectId IS NULL OR projectId IN (
    SELECT projectId FROM access_effective_roles WHERE userId=?1))`
  const list = db.query(`SELECT * FROM saved_views WHERE ${visible} ORDER BY rowid`)
  const read = db.query(`SELECT * FROM saved_views WHERE id=?2 AND ${visible}`)

  function snapshot(userId) {
    return list.all(userId).map(expose).map(row => ({ ...row, definition: JSON.parse(row.definition), canEdit: row.ownerId === userId }))
  }

  function unshareDeparted() {
    const stale = db.query(`SELECT DISTINCT v.id FROM saved_views v JOIN view_audience a ON a.viewId=v.id
      WHERE NOT EXISTS (SELECT 1 FROM access_effective_roles r WHERE r.projectId=a.project
        AND r.userId=v.ownerId AND r.role='owner')`).all()
    for (const {id} of stale) {
      db.query('DELETE FROM view_audience WHERE viewId=?').run(id)
      db.query('UPDATE saved_views SET revision=revision+1 WHERE id=?').run(id)
    }
    db.exec(`UPDATE saved_views SET visibility='private',revision=revision+1
      WHERE visibility='workspace' AND NOT EXISTS
        (SELECT 1 FROM access_users u WHERE u.id=saved_views.ownerId AND NOT u.disabled AND NOT u.guest)
      OR visibility='shared' AND NOT EXISTS (
        SELECT 1 FROM access_effective_roles r WHERE r.projectId=saved_views.projectId
          AND r.userId=saved_views.ownerId AND r.role='owner')`)
  }

  function command(user, key, remove, input, event) {
    check(user, '请先登录。', 401)
    const previous = key && expose(read.get(user.id, key))
    const keys = Object.keys(input)
    if (key) {
      check(previous, '找不到该视图。', 404)
      check(previous.ownerId === user.id, '只有视图创建者可以修改或删除。', 403)
      check(Number.isSafeInteger(input.revision) && input.revision > 0, '视图版本无效。')
      current(previous.revision, input.revision)
      check(remove ? keys.length === 1 : keys.length > 1 && keys.every(k => k === 'revision' || edits.includes(k)),
        '请选择要更新的视图字段。')
    } else {
      check(keys.every(k => k === 'scope' || k === 'projectId' || edits.includes(k)), '视图字段无效。')
      check(['board', 'issues', 'projects'].includes(input.scope), '视图范围无效。')
      if (input.scope === 'board') {
        check(typeof input.projectId === 'string' && input.projectId, '请选择项目。')
        check(input.projectId !== WORKSPACE_SCOPE && access.allowed(user.id, input.projectId, 'view'), '找不到该项目。', 404)
      } else check(input.projectId == null, '跨项目视图不能绑定项目。')
    }

    const viewId = key ?? id()
    const revision = (previous?.revision ?? 0) + 1
    const { projectId = null, visibility = 'private' } = { ...previous, ...input }
    const portfolio = !projectId && visibility==='shared'
    const targets = portfolio ? input.sharedProjects ?? previous?.sharedProjects : []
    check(portfolio || input.sharedProjects===undefined,'请先选择跨项目共享。')
    if (portfolio) {
      check(Array.isArray(targets) && targets.length>=2 && targets.length<=100 &&
        targets.every(t=>typeof t==='string') && new Set(targets).size===targets.length,
        '请选择 2 到 100 个不同项目。')
      for (const p of targets) check(access.allowed(user.id,p,'manage'),'只能共享自己管理的项目。',403)
    }
    if (portfolio || previous?.sharedProjects) {
      event.projects = [...new Set([...targets,...previous?.sharedProjects??[]])]
      if (previous) db.query('DELETE FROM view_audience WHERE viewId=?').run(viewId)
    } else if (visibility === 'shared' || previous?.visibility === 'shared') {
      check(access.allowed(user.id, projectId, 'manage'), '只有项目管理员可以共享视图。', 403)
      Object.assign(event, { project: projectId, action: 'views' })
    }
    if (remove) {
      db.query('DELETE FROM saved_views WHERE id=?').run(viewId)
    } else {
      check(['private', 'shared','workspace'].includes(visibility), '请选择视图可见范围。')
      const name = field(input.name === undefined ? previous?.name : input.name, '视图名称', 80)
      const definition = previous && input.definition === undefined ? previous.definition : encode(db, input.definition)
      if (visibility==='workspace') {
        check(!projectId,'项目看板只能向本项目共享。')
        check(portable(JSON.parse(definition).tree),
          '请移除指定项目、人员或资源的筛选和隐藏项，或改为共同项目成员共享。')
      }
      if (previous) {
        db.query('UPDATE saved_views SET name=?,visibility=?,definition=?,revision=? WHERE id=?')
          .run(name, portfolio?'private':visibility, definition, revision, viewId)
      } else {
        db.query('INSERT INTO saved_views(id,scope,projectId,ownerId,name,visibility,revision,definition) VALUES(?,?,?,?,?,?,?,?)')
          .run(viewId, input.scope, projectId, user.id, name, portfolio?'private':visibility, revision, definition)
      }
    }
    if (!remove) for (const p of targets) db.query('INSERT INTO view_audience VALUES(?,?)').run(viewId,p)
    return { id: viewId, revision }
  }

  return { snapshot, command, unshareDeparted }
}
