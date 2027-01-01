import { check, current } from './data.js'

// A thread never uses an ACP session ID as an address. Distinct processes can
// issue the same ID, and restoring a lost connection may issue a different one.
export function threadFor(a, previous) {
  const binding = { ticketId: a.ticketId, botId: a.botId, botRevision: a.botRevision,
    runId: a.workflow?.runId ?? null, step: a.workflow?.index ?? null }
  if (!previous) return { id: a.id, previousId: null, ...binding }
  check(previous.sessionMode && previous.sessionId && previous.summary && previous.thread,
    '上次交付没有可继续的会话。', 409)
  for (const [key, value] of Object.entries(binding)) current(previous.thread[key], value)
  for (const key of ['deviceId', 'harnessId', 'harness']) current(previous[key], a[key])
  return { id: previous.thread.id, previousId: previous.id, ...binding }
}

export function bindSession(store, project, a, { sessionId, sessionMode }) {
  if (a.sessionId) {
    current(a.sessionId, sessionId)
    current(a.sessionMode, sessionMode)
    return
  }
  if (!a.sessions) current(sessionMode, undefined)
  else if (!a.thread.previousId) current(sessionMode, 'new')
  else {
    const previous = store.get(project, 'assignment', a.thread.previousId)
    current(threadFor(a, previous).id, a.thread.id)
    check(sessionMode === 'resumed' || sessionMode === 'restored', '此工作必须继续原会话。', 409)
    if (sessionMode === 'resumed') current(sessionId, previous.sessionId)
  }
  store.put(project, 'assignment', { ...a, sessionId, sessionMode })
}

// Manual changes go through the author and then every downstream check again.
// A configured return route is authoritative, even when several steps share a Bot.
export function returnStep(flow) {
  return flow.steps[flow.index].onFailure ??
    Math.max(0, flow.steps.slice(0, flow.index + 1).findLastIndex(step => step.mode === 'write'))
}

export function retainSession(flow) {
  return !flow || flow.index === 0 || flow.steps[flow.index].mode === 'write' ||
    flow.steps.some(step => step.onFailure === flow.index)
}
