import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { laneOf } from './order.js'
import { personalFlags } from './subscriptions.js'
import { runtimeOnline, runtimeSeen } from './storage/runtime.js'
import { ticketIndex } from './storage/ticket-index.js'
import { needsTriage } from './ticket-assignment.js'

// Derive direct-child progress from this project's rows only. A child
// changing state must never invalidate an in-flight parent assignment.
function attachHierarchy(rows) {
  const tickets = new Map()
  for (const row of rows) {
    row.childCount = 0
    row.childAccepted = 0
    tickets.set(row.id, row)
  }
  for (const row of rows) {
    const parent = tickets.get(row.parentId)
    row.parentTitle = parent?.title ?? null
    if (!parent) continue
    parent.childCount++
    if (row.status === 'accepted') parent.childAccepted++
  }
}

export function scopeActions(permissions) {
  return { dispatch:permissions.includes('dispatch'), manage:permissions.includes('manage') }
}

export function createPortfolio(db, { store, access, columns, rules, routingProjection }) {
  const byScope = ticketIndex(db)
  return function portfolio({ user, projects, projectId }, ticketActions) {
    const ciBlocked = {}, stats = {}, reviews = [], workIndex = [], triage = [], projectActions = {}
    const commonFields = user.guest ? [] : store.all(WORKSPACE_SCOPE,'ticketField').map(f=>f.id)
    let selectedRouting = {}, workspaceActions = {dispatch:false, manage:false}
    const contexts = user.guest ? projects : [null,...projects]
    const tickets = byScope(user.id)
    const grants = access.projectPermissions(user.id)
    const now = Date.now()
    for (const context of contexts) {
      const id = context?.id ?? WORKSPACE_SCOPE
      const permissions = context ? grants.get(id) : access.scopePermissions(user, WORKSPACE_SCOPE)
      if (!permissions) continue
      const actions = scopeActions(permissions)
      if (context) projectActions[id] = actions
      else workspaceActions = actions
      const canReview = permissions.includes('review')
      const { routing: routes, mode } = routingProjection(id, actions.dispatch, user.id)
      if (id === projectId) selectedRouting = routes
      const rows = tickets.get(id) ?? []
      const counts = { total: rows.length, accepted: 0, review: 0, running: 0 }
      if (context) stats[id] = counts
      if (!rows.length) continue
      const { boardColumns } = columns.snapshot(id)
      const seen = runtimeSeen(db, id)
      attachHierarchy(rows)
      for (const row of rows) {
        const { generation, completedAt, kind, assigneeId, assigneeName, dueDate, stopRequestedAt, deviceId } = row
        const duplicate = row.status === 'duplicate'
        if (duplicate) counts.total--
        const columnId = duplicate ? 'duplicate' : laneOf(row, boardColumns)
        const classification = { columnId, columnName: duplicate ? '重复' : boardColumns.find(c => c.id === columnId)?.name,
          priority: row.priority ?? 'none', labels: row.labels }
        const item = { projectId: context?.id ?? null, id: row.id, number: row.number, title: row.title, status: row.status,
          updatedAt: row.updatedAt, runAt: row.runAt, botName: row.botName }
        if (row.workflowRun && rules.gated(id,row.id,row.workflowRun)) ciBlocked[row.id] = true
        const triageNeeded = actions.dispatch && needsTriage(row)
        if (triageNeeded) {
          triage.push({ projectId: context?.id ?? null, id: row.id, number: row.number, title: row.title, version: row.version,
            ...(mode !== 'off' && { routingMode: mode }), ...(routes[row.id] && { routing: routes[row.id] }),
            updatedAt: row.updatedAt, ...classification, dueDate, hasAcceptance: !!row.hasAcceptance })
        }
        const human = kind === 'human' ? { kind } : row.pendingReview ? { pendingReview: true } : {}
        // Derive from the pinned plan so editing a workflow never moves an existing run.
        const step = row.workflowStep
        const handler = row.pendingReview && step?.humanStep
        const interrupted = row.stopped || row.authorityLost
        if (step) Object.assign(item, { workflowStage:step.boardStage || step.name, stepNumber:row.stepNumber,
          ...(interrupted && { handoffStopped:true }), ...(handler && { humanStage:handler.name,
            handlerId:handler.memberId, handlerName:handler.memberName }) })
        const checking = item.status === 'unknown' || (item.status === 'running' && row.squadPhase !== 'waiting' && (stopRequestedAt || !runtimeOnline(seen.get(deviceId), now)))
        const personal = personalFlags(row.version, row)
        if (row.pinned) personal.pinned = true
        if (row.duplicateOf) {
          personal.duplicateOf = row.duplicateOf
          personal.originalNumber = row.originalNumber
        }
        if (ticketActions && id === projectId) Object.assign(ticketActions[row.id], personal)
        if (commonFields.length && row.attributes) {
          const values = row.attributes
          const shared = commonFields.filter(k=>values[k]).map(k=>[k,values[k]])
          if (shared.length) item.attributes=Object.fromEntries(shared)
        }
        workIndex.push({ ...item, ...human, ...classification, createdAt: row.createdAt ?? row.updatedAt,
          creatorId: row.creatorId, creatorName: row.creatorName, startDate: row.startDate,
          goalId: row.goalId, goalTitle: row.goalTitle, botId: row.botId, workflowId: row.workflowId, workflowName: row.workflowName,
          version: row.version, parentId: row.parentId, parentTitle: row.parentTitle,
          childCount: row.childCount, childAccepted: row.childAccepted,
          dependencyCount: row.dependencyCount,
          needsTriage: triageNeeded, ...(checking && { needsCheck: true }), ...(assigneeId && { assigneeId, assigneeName }), ...(dueDate && { dueDate }),
          ...(stopRequestedAt && item.status === 'running' && { stopRequestedAt }), ...personal })
        if (item.status === 'accepted') counts.accepted++
        if (item.status === 'running') counts.running++
        if (item.status === 'review' && (row.pendingReview || !ciBlocked[row.id])) {
          counts.review++
          if (canReview && completedAt && (!handler || interrupted || handler.memberId === user.id)) reviews.push({ projectId: item.projectId, id: item.id, title: item.title,
            number: item.number, ...human, botName: item.botName, ...(handler && {humanStage:handler.name}), generation, completedAt })
        }
      }
    }
    workIndex.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    triage.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    reviews.sort((a, b) => a.completedAt.localeCompare(b.completedAt))
    return { ciBlocked, stats, reviews, workIndex, triage, projectActions, workspaceActions, routing: selectedRouting }
  }
}
