import { ticketDraftStore } from './storage/personal.js'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, id } from './data.js'

const limits = { title:160, description:4000, acceptance:2000, children:16384 }

// Personal drafts are never included in board snapshots, search, events or agent inputs.
export function ticketDrafts(db, access, store) {
  const forSlot = ticketDraftStore(db)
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
    const slot = forSlot(user.id, scope, batch ? 'batch/' + parentId : parentId ? 'child/' + parentId : 'ticket')
    const row = slot.read()
    if (action === 'read') return row ?? {revision:null}
    check(input.revision === (row?.revision ?? null), '草稿已在其他页面更改。请保留文字，重新打开核对。', 409)
    if (action === 'delete') {
      slot.remove()
      return {revision:null}
    }
    check(action === 'save' && text && !Array.isArray(text) && typeof text === 'object' &&
      Object.entries(text).every(([k,v]) => Object.hasOwn(limits,k) && typeof v === 'string' && v.length <= limits[k]) &&
      Object.values(text).some(v => v.trim()), '请检查草稿内容和长度。')
    const revision = id()
    slot.save(revision, text)
    return {revision}
  }
}
