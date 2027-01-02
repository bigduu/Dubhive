import { agentDraftStore } from './storage/personal.js'
import { check, id } from './data.js'
import { agentAvatar, agentStarters } from './agent-definition.js'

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
  const drafts = agentDraftStore(db)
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
      check(row?.kind === 'bot' && row.owner === user.id && (!projectId || drafts.directlyGranted(resource,projectId)),
        '智能体不可用。', 403)
    }
    const slot = drafts.forSlot(user.id, projectId, botId ? 'edit/'+botId : sourceId ? 'copy/'+sourceId : 'new')
    if (action === 'list') return {drafts:slot.list()}
    check(typeof draftId === 'string' && uuid.test(draftId), '草稿编号无效。')
    const row = slot.read(draftId)
    if (action === 'read') {
      check(row, '草稿已删除，请重新打开。', 404)
      return row
    }
    check(input.revision === (row?.revision ?? null), '草稿已在其他页面更改。', 409)
    if (action === 'delete') {
      slot.remove(draftId)
      return {revision:null}
    }
    check(action === 'save', '未知的草稿操作。')
    const revision = id()
    slot.save(draftId, revision, draftBody(input.body))
    return {revision}
  }
}
