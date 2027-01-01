import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, id, now } from './data.js'
import { agentAvatar, agentStarters } from './catalog.js'

const limits = {name:120, description:500, instructions:4000}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

function draftBody(body) {
  check(body && typeof body === 'object' && !Array.isArray(body) &&
    Object.keys(body).every(k => Object.hasOwn(limits,k) || k === 'avatar' || k === 'starters') &&
    Object.entries(limits).every(([k,max]) => typeof body[k] === 'string' && body[k].length <= max) &&
    (body.avatar == null || typeof body.avatar === 'string'), '请检查草稿内容和长度。')
  return {...body, starters:agentStarters(body.starters,true).starters ?? [], avatar:agentAvatar(body.avatar).avatar ?? null}
}

// Personal working copies never create resources, grants, history or board events.
export function agentDrafts(db, access, store) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_drafts (
    actor TEXT NOT NULL REFERENCES access_users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, slot TEXT NOT NULL, id TEXT NOT NULL,
    revision TEXT NOT NULL, updatedAt TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(actor,scope,slot,id)
  ) STRICT`)
  const list = db.query(`SELECT id,revision,updatedAt,json_extract(body,'$.name') AS name FROM agent_drafts
    WHERE actor=? AND scope=? AND slot=? ORDER BY updatedAt DESC`)
  const read = db.query('SELECT revision,body FROM agent_drafts WHERE actor=? AND scope=? AND slot=? AND id=?')
  const save = db.query(`INSERT INTO agent_drafts VALUES (?,?,?,?,?,?,?) ON CONFLICT(actor,scope,slot,id)
    DO UPDATE SET revision=excluded.revision, updatedAt=excluded.updatedAt, body=excluded.body`)
  const remove = db.query('DELETE FROM agent_drafts WHERE actor=? AND scope=? AND slot=? AND id=?')
  const direct = db.query('SELECT 1 FROM resource_grants WHERE resourceId=? AND target=? AND direct=1 AND revokedAt IS NULL')
  return (user, input) => {
    check(user, '请先登录。', 401)
    check(!user.guest && user.id === input.userId, '当前账号不可用。', 403)
    const {projectId, action, botId, sourceId, draftId} = input
    check(projectId === null || (typeof projectId === 'string' && uuid.test(projectId)), '请选择有效范围。')
    if (projectId) check(access.allowed(user.id, projectId, 'manage'), '没有此项目的管理权限。', 403)
    const resource = botId ?? sourceId
    if (resource != null) {
      check(!(botId && sourceId) && typeof resource === 'string' && uuid.test(resource), '请选择一个智能体。')
      const row = store.resources.read(resource)
      check(row?.kind === 'bot' && row.owner === user.id && (!projectId || direct.get(resource,projectId)),
        '智能体不可用。', 403)
    }
    const key = [user.id, projectId ?? WORKSPACE_SCOPE, botId ? 'edit/'+botId : sourceId ? 'copy/'+sourceId : 'new']
    if (action === 'list') return {drafts:list.all(...key)}
    check(typeof draftId === 'string' && uuid.test(draftId), '草稿编号无效。')
    key.push(draftId)
    const row = read.get(...key)
    if (action === 'read') {
      check(row, '草稿已删除，请重新打开。', 404)
      return {revision:row.revision, body:JSON.parse(row.body)}
    }
    check(input.revision === (row?.revision ?? null), '草稿已在其他页面更改。', 409)
    if (action === 'delete') {
      remove.run(...key)
      return {revision:null}
    }
    check(action === 'save', '未知的草稿操作。')
    const revision = id()
    save.run(...key, revision, now(), JSON.stringify(draftBody(input.body)))
    return {revision}
  }
}
