import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, id } from './data.js'

const limits = { title:160, description:4000, acceptance:2000, children:16384 }

// Personal drafts are never included in board snapshots, search, events or agent inputs.
export function ticketDrafts(db, access, store) {
  db.exec(`CREATE TABLE IF NOT EXISTS ticket_drafts (
    actor TEXT NOT NULL REFERENCES access_users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, slot TEXT NOT NULL, revision TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(actor,scope,slot)
  ) STRICT`)
  const read = db.query('SELECT revision,body FROM ticket_drafts WHERE actor=? AND scope=? AND slot=?')
  const write = db.query(`INSERT INTO ticket_drafts VALUES (?,?,?,?,?) ON CONFLICT(actor,scope,slot)
    DO UPDATE SET revision=excluded.revision, body=excluded.body`)
  const remove = db.query('DELETE FROM ticket_drafts WHERE actor=? AND scope=? AND slot=?')
  return (user, input) => {
    check(user, '请先登录。', 401)
    check(!user.guest && user.id === input.userId, '当前账号不可用。', 403)
    const { projectId, parentId, batch, action, text } = input
    check(projectId === null || (typeof projectId === 'string' && projectId && projectId !== WORKSPACE_SCOPE),
      '请选择工单范围。')
    const scope = projectId ?? WORKSPACE_SCOPE
    check(access.allowed(user.id, scope, 'dispatch'), '没有在此范围创建工单的权限。', 403)
    check(!batch || parentId, '请指定父工单。')
    if (parentId) {
      check(typeof parentId === 'string', '父工单无效。')
      store.get(scope, 'ticket', parentId)
    }
    const key = [user.id, scope, batch ? 'batch/' + parentId : parentId ? 'child/' + parentId : 'ticket']
    const row = read.get(...key)
    if (action === 'read') return row ? {revision:row.revision, text:JSON.parse(row.body)} : {revision:null}
    check(input.revision === (row?.revision ?? null), '草稿已在其他页面更改。请保留文字，重新打开核对。', 409)
    if (action === 'delete') {
      remove.run(...key)
      return {revision:null}
    }
    check(action === 'save' && text && !Array.isArray(text) && typeof text === 'object' &&
      Object.entries(text).every(([k,v]) => Object.hasOwn(limits,k) && typeof v === 'string' && v.length <= limits[k]) &&
      Object.values(text).some(v => v.trim()), '请检查草稿内容和长度。')
    const revision = id()
    write.run(...key, revision, JSON.stringify(text))
    return {revision}
  }
}
