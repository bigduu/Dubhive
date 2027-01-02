import { check, distinct, field, list } from './data.js'

// Invocation narrows a project dispatch grant. It never gives one, including
// to the creator. Legacy bots are project-wide until explicitly restricted.
const project = { mode: 'project', memberIds: [] }
export function canInvoke(bot, userId) {
  if (bot.workspaceShared === false && bot.ownerId !== userId) return false
  return permitted(bot,userId)
}

// Personal conversations and ticket dispatch are two distinct consents.
export function canChat(bot,userId) {
  return (bot.ownerId===userId || bot.allowChat===true) && permitted(bot,userId)
}

function permitted(bot,userId) {
  if (bot.revoked || bot.missingBinding) return false
  const policy = bot.access ?? project
  return policy.mode === 'project' || !!userId && (userId === bot.ownerId ||
    policy.mode === 'members' && policy.memberIds.includes(userId))
}

export function requireInvocation(bot, userId) {
  if (bot.workspaceShared !== undefined) check(canInvoke(bot,userId),'找不到可调用的工作空间智能体。',404)
  else check(canInvoke(bot, userId), '你没有调用智能体「' + bot.name + '」的权限。', 403)
  return bot
}

// Keep the creator immutable, even when another administrator edits a bot.
// Old records had no creator. Assign one only on the first restricted save.
export function invocationPolicy(access, board, prior, input) {
  const { user, projectId } = board
  const value = input === undefined ? prior?.access ?? project : input
  check(value && ['project', 'private', 'members'].includes(value.mode) &&
    Object.keys(value).every(k => k === 'mode' || k === 'memberIds'), '请选择有效的调用范围。')
  const ownerId = prior?.ownerId ?? (prior && value.mode === 'project' ? null : user.id)
  const ids = distinct(list(value.memberIds === undefined ? [] : value.memberIds, '授权成员', 256)
    .map(id => field(id, '成员', 64)), '授权成员')
  const memberIds = ids.filter(id => id !== ownerId)
  if (value.mode === 'members') {
    check(memberIds.length, '请至少指定一名创建者之外的成员。')
    check(memberIds.every(id => access.allowed(id, projectId, 'dispatch')),
      projectId ? '只能授权当前项目中有派工权限的成员。' : '只能授权有效的工作空间成员，请重新选择。', 409)
  } else check(ids.length === 0, '请先清空指定成员。')
  return { ownerId, access: { mode: value.mode, memberIds } }
}

export function visibleBot(bot, manage, userId, dispatch) {
  const policy = bot.access ?? project
  const {modelProfileId,...publicBot} = bot
  return { description: '', projectSkills: [], ownerId: null, ...publicBot,
    ...(modelProfileId && {usesModelProfile:true}),
    access: manage ? policy : { mode: policy.mode }, canInvoke: dispatch && canInvoke(bot, userId) }
}
