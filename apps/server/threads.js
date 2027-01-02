import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current } from './data.js'

// A thread never uses an ACP session ID as an address. Both a live session
// and a natively loaded one must still match the original scoped binding.
export function hasNativeSession(a) {
  return a?.nativeSessions === true && typeof a.resumable === 'boolean' &&
    ['new', 'resumed', 'loaded'].includes(a.sessionMode)
}

export function threadFor(a, previous) {
  const binding = { ticketId: a.ticketId, botId: a.botId, botRevision: a.botRevision,
    runId: a.workflow?.runId ?? null, step: a.workflow?.index ?? null }
  if (!previous) return { id: a.id, previousId: null, ...binding }
  check(hasNativeSession(previous) && previous.sessionId && previous.summary && previous.thread,
    '上次交付没有可继续的会话。', 409)
  for (const [key, value] of Object.entries(binding)) current(previous.thread[key], value)
  for (const key of ['deviceId', 'harnessId', 'harness', 'checkoutId', 'bindingVersion']) current(previous[key], a[key])
  return { id: previous.thread.id, previousId: previous.id, ...binding }
}

export function bindSession(store, project, a, { sessionId, sessionMode, resumable }, kind = 'assignment') {
  if (a.sessionId) {
    current(a.sessionId, sessionId)
    current(a.sessionMode, sessionMode)
    current(a.resumable, resumable)
    return
  }
  if (a.nativeSessions) check(typeof resumable === 'boolean', '请声明原生会话是否可恢复。', 409)
  else current(resumable, undefined)
  if (!a.sessions) current(sessionMode, undefined)
  else if (!a.thread.previousId) current(sessionMode, 'new')
  else {
    check(a.nativeSessions, '旧版客户端不能续接原生会话。', 409)
    const previous = store.get(project, kind, a.thread.previousId)
    if (kind === 'chat-turn' || project === WORKSPACE_SCOPE) current(previous.actor, a.actor)
    if (kind === 'chat-turn') {
      current(previous.chatId, a.chatId)
      current(previous.chatRevision, a.chatRevision)
    }
    current(threadFor(a, previous).id, a.thread.id)
    check(sessionMode === 'resumed' || (sessionMode === 'loaded' && previous.resumable),
      '本轮必须续接原生会话，不能新建或重放历史。', 409)
    check(sessionId === previous.sessionId, '执行端返回的会话编号与原会话不一致。', 409)
    current(resumable, previous.resumable)
  }
  store.put(project, kind, { ...a, sessionId, sessionMode, resumable })
}
