import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { returnStep } from './workflow-run.js'
import { canInvoke } from './bot-access.js'

export function publicAssignment(p, { prompt, claimId, actor, sessions, nativeSessions, sessionId, ...visible }) {
  if (visible.pendingReview) visible.returnIndex = returnStep(visible.workflow)
  if (p === WORKSPACE_SCOPE) {
    // Work products are shared. The owner's execution recipe stays in the library.
    return {...visible,skills:[],projectSkills:[],mcp:[]}
  }
  if (!sessions && sessionId) visible.sessionId = sessionId
  return visible
}

export function workReader(store, { reconcile, intake, continuation, planning, routing }) {
  function ordering(p) {
    if (p) reconcile(p)
    return { tickets: store.all(p, 'ticket'), intake: intake(p) }
  }

  function snapshot(scope) {
    const { projectId:p, permissions, user } = scope
    const canDispatch = permissions.includes('dispatch')
    const { tickets, intake } = ordering(p)
    const assignments = store.all(p, 'assignment')
    if (canDispatch) {
      const byId = new Map(assignments.map(a => [a.id, a]))
      const steps = new Map()
      for (const a of assignments) {
        if (a.summary && a.workflow) steps.set(a.workflow.runId + ':' + a.workflow.index, a)
      }
      for (const ticket of tickets) {
        const selected = continuation(p, ticket, byId.get(ticket.assignmentId),
          (run, index) => steps.get(run + ':' + index), user.id)
        if (selected) selected.source.canContinue = true
      }
    }
    const restricted = new Set(p === WORKSPACE_SCOPE ? [] : store.all(p,'bot').filter(bot=>bot.access?.mode &&
      bot.access.mode!=='project' && !(canDispatch && canInvoke(bot,user.id))).map(bot=>bot.id))
    const deliveries = assignments.map(a=>{
      const item=publicAssignment(p,a)
      if (!restricted.has(a.botId)) return item
      delete item.sessionId
      return {...item,skills:[],projectSkills:[],mcp:[]}
    })
    return { ...planning(scope, tickets), ...routing(scope), intake, tickets,
      goals: store.all(p, 'goal'), assignments: deliveries }
  }

  return { ordering, snapshot }
}
