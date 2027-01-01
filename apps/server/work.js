import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { squadAutonomy } from './squad-autonomy.js'
import { createTickets, needsTriage } from './tickets.js'
import { duplicateTickets } from './duplicates.js'
import { createSubscriptions, personalFlags } from './subscriptions.js'
import { evidence } from './git.js'
import { harnessChanged } from './harnesses.js'
import { check, current, field, id, list, now, requireRole } from './data.js'
import { createDispatch } from './dispatch.js'
import { verifyStageMove } from './stage-move.js'
import { bindSession, retainSession, returnStep, threadFor } from './threads.js'
import { createColumns, manualColumn } from './columns.js'
import { laneOf } from './order.js'
import { progressReader, progressSnapshot } from './progress.js'
import { createControls } from './controls.js'
import { runtimeSeen } from './runtime-pool.js'
import { createRouting } from './routing.js'
import { isRouting } from './routing-client.js'
import { canInvoke } from './bot-access.js'

const pending = ['scheduled', 'queued']
const active = ['running', 'unknown']
const requiresNative = a => a.nativeSessions || a.thread?.previousId
const hasRoute = flow => flow.index + 1 < flow.steps.length || flow.steps[flow.index].onFailure != null
function publicAssignment(p, { prompt, claimId, actor, sessions, nativeSessions, sessionId, ...visible }) {
  if (visible.pendingReview) visible.returnIndex = returnStep(visible.workflow)
  if (p === WORKSPACE_SCOPE) {
    // Work products are shared. The owner's execution recipe stays in the library.
    return {...visible,skills:[],projectSkills:[],mcp:[]}
  }
  if (!sessions && sessionId) visible.sessionId = sessionId
  return visible
}

// Creation can authorize one exact target, never schedules or context attachments.
const createAndDispatchFields = new Set(['operationId', 'title', 'description', 'acceptance', 'goalId', 'priority',
  'attachments', 'attributes', 'startDate', 'dueDate', 'labels', 'parentId', 'dependencyIds', 'crossDependencyIds', 'assigneeId', 'columnId', 'routingRevision', 'dispatch', 'children'])

function initialDispatch(input) {
  if (!Object.hasOwn(input, 'dispatch')) return null
  check(Object.keys(input).every(k => createAndDispatchFields.has(k)), '创建并派工包含不支持的字段。')
  check(input.assigneeId == null, '不能同时指定成员和智能体或工作流。')
  const target = input.dispatch
  const invalid = '请选择一个智能体或工作流，并确认当前版本。'
  check(target && typeof target === 'object' && !Array.isArray(target) && Object.keys(target).length === 2, invalid)
  const [key, version] = Object.hasOwn(target, 'botId') ? ['botId', 'botRevision'] : ['workflowId', 'workflowRevision']
  check(Object.hasOwn(target, key) && Object.hasOwn(target, version), invalid)
  check(field(target[key], '派工目标', 160) === target[key] && Number.isSafeInteger(target[version]) &&
    target[version] > 0, invalid)
  return target
}

export function createWork(db, store, access, workflows, rules, artifacts) {
  const dispatch = createDispatch(db, store, access, workflows)
  const columns = createColumns(store)
  const planning = createTickets(db, store, rules, access)
  const subscription = createSubscriptions(db, store, access)
  const controls = createControls(db, store, update)
  const routing = createRouting(db, store, access, workflows, planning, dispatch, controls)
  const duplicate = duplicateTickets(db,store,access,rules,planning,routing)
  const squad = squadAutonomy(db,store,access,{createTicket,columns,dispatch,update,planning})
  const openWork = db.query(`SELECT body FROM entities WHERE project=?1 AND kind='assignment'
    AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown')
    AND (?2 IS NULL OR json_extract(body,'$.deviceId')=?2) ORDER BY rowid`)

  function update(p, a, status, ticketStatus = status, columnId) {
    const t = store.get(p, 'ticket', a.ticketId)
    check(t.assignmentId === a.id, '工单已切换至其他派工。', 409)
    if (ticketStatus === 'backlog' && columnId === undefined) {
      columnId = manualColumn(columns.snapshot(p).boardColumns)
    }
    const time = now()
    a.status = status
    if (a.autonomy && ['stopped','resolved','failed','cancelled'].includes(status)) {
      a.autonomy = {...a.autonomy,phase:'blocked',notice:a.notice || '本轮已结束，未完成自动协作。'}
    }
    if (a.progress && !active.includes(status)) delete a.progress.preview
    a.updatedAt = time
    store.put(p, 'assignment', a)
    return store.put(p, 'ticket', { ...t, version: t.version + 1, updatedAt: time,
      ...(ticketStatus === 'backlog' ? { columnId } : {}), status: ticketStatus, runAt: ticketStatus === 'scheduled' ? a.runAt : null })
  }

  // Time-based state is materialized at read and claim boundaries. No timer
  // may launch an agent or bypass the current actor and device authorizations.
  function stillAuthorized(p,a) {
    const bot = store.get(p, 'bot', a.botId)
    return canInvoke(bot,a.actor) && (p !== WORKSPACE_SCOPE ||
      (a.botRevision === bot.revision && a.deviceId === bot.deviceId))
  }
  function reconcile(p, deviceId = null) {
    const items = []
    for (const { body } of openWork.all(p, deviceId)) {
      const a = JSON.parse(body)
      const device = store.get(p, 'device', a.deviceId)
      const allowed = !device.revoked && access.allowed(a.actor, p, 'dispatch')
      if (pending.includes(a.status)) {
        const reason = dispatch.blocked(p, a, device)
        if (reason || !allowed || Date.parse(a.expiresAt) <= Date.now()) {
          a.notice = reason || (!allowed ? '派工人或设备授权已变化，请重新确认。' : '已过最晚开始时间，请重新安排。')
          update(p, a, 'failed', 'backlog')
          continue
        }
        if (a.status === 'scheduled' && Date.parse(a.runAt) <= Date.now()) update(p, a, 'queued')
      } else if (!a.authorityLost && (!allowed || !stillAuthorized(p,a))) {
        a.authorityLost = true
        if (p===WORKSPACE_SCOPE) a.stopRequest ??= {by:'工作空间',at:now(),reason:'智能体或设备权限已变化。'}
        a.notice = '派工人或设备授权已变化，原任务可能仍在执行，请核对原执行端。'
        update(p, a, 'unknown')
      } else if (a.workflow && !a.handoffStopped && hasRoute(a.workflow)) {
        const reason = dispatch.blocked(p, a, device)
        if (reason) {
          a.handoffStopped = true
          a.stopReason = reason
          a.notice = reason + ' 本步结束后转人工核对。'
          update(p, a, a.status)
        }
      }
      items.push(a)
    }
    return items
  }

  function recheck(projectId) {
    routing.recheck(projectId)
    squad.recheck(projectId)
    // A suspended handoff is still bound to the original dispatch grant.
    // Revoking it even briefly must prevent a later approval from resuming it.
    for (const { project, body } of db.query(`SELECT project, body FROM entities
      WHERE kind='assignment' AND json_extract(body,'$.pendingReview')=1
      AND (?1 IS NULL OR project=?1)`).all(projectId ?? null)) {
      const a = JSON.parse(body)
      if (a.authorityLost || a.handoffStopped) continue
      const device = store.get(project, 'device', a.deviceId)
      const revoked = device.revoked || !access.allowed(a.actor, project, 'dispatch')
      const reason = revoked ? '原派工人或设备授权已变化。' : dispatch.blocked(project, a, device)
      if (!reason) continue
      if (revoked) a.authorityLost = true
      a.handoffStopped = true
      a.notice = reason + ' 请退回待办并重新派工。'
      update(project, a, 'review')
    }
    if (projectId) return reconcile(projectId)
    planning.clearDeparted()
    for (const { project } of db.query(`SELECT DISTINCT project FROM entities WHERE kind='assignment'
      AND json_extract(body,'$.status') IN ('scheduled','queued','running','unknown')`).all()) {
      reconcile(project)
    }
  }

  function snapshot(p, canDispatch, scope) {
    if (p) reconcile(p)
    const tickets = store.all(p, 'ticket')
    const assignments = store.all(p, 'assignment')
    if (canDispatch) {
      const byId = new Map(assignments.map(a => [a.id, a]))
      const steps = new Map()
      for (const a of assignments) {
        if (a.summary && a.workflow) steps.set(a.workflow.runId + ':' + a.workflow.index, a)
      }
      for (const ticket of tickets) {
        const selected = dispatch.continuation(p, ticket, byId.get(ticket.assignmentId),
          (run, index) => steps.get(run + ':' + index), scope.user.id)
        if (selected) selected.source.canContinue = true
      }
    }
    const restricted = new Set(p === WORKSPACE_SCOPE ? [] : store.all(p,'bot').filter(bot=>bot.access?.mode &&
      bot.access.mode!=='project' && !(canDispatch && canInvoke(bot,scope?.user?.id))).map(bot=>bot.id))
    const deliveries = assignments.map(a=>{
      const item=publicAssignment(p,a)
      if (!restricted.has(a.botId)) return item
      delete item.sessionId
      return {...item,skills:[],projectSkills:[],mcp:[]}
    })
    return { ...(scope && { ...planning.snapshot(scope, tickets), ...routing.snapshot(scope) }), intake: controls.intake(p),
      goals: store.all(p, 'goal'), tickets, assignments: deliveries }
  }

  const progress = progressReader(db)

  const indexed = db.query(`SELECT t.scope projectId,t.id, json_extract(t.body,'$.title') title,
    f.subscribed, f.readVersion, pin.ticket pinned, original.id duplicateOf, original.scope originalScope, original.number originalNumber,
    t.number, json_extract(t.body,'$.status') status,
    json_extract(t.body,'$.updatedAt') updatedAt, json_extract(t.body,'$.runAt') runAt,
    json_extract(t.body,'$.createdAt') createdAt, json_extract(t.body,'$.columnId') columnId,
    json_extract(t.body,'$.attributes') attributes,json_extract(t.body,'$.startDate') startDate, json_extract(t.body,'$.labels') labels,
    json_extract(t.body,'$.goalId') goalId, json_extract(g.body,'$.title') goalTitle,
    json_extract(t.body,'$.parentId') parentId,
    coalesce(json_array_length(t.body,'$.dependencyIds'),0) dependencyCount,
    (SELECT json_group_array(other.scope) FROM ticket_blockers b JOIN workspace_tickets other ON other.id=b.target
      WHERE b.source=t.id) otherScopes,
    json_extract(c.body,'$.actorId') creatorId, json_extract(c.body,'$.actorName') creatorName,
    json_extract(a.body,'$.botId') botId, json_extract(a.body,'$.botName') botName, json_extract(a.body,'$.kind') kind,
    json_extract(a.body,'$.workflow.id') workflowId, json_extract(a.body,'$.workflow.name') workflowName,
    json_extract(a.body,'$.workflow.index') stepNumber,
    json_extract(a.body,'$.workflow.steps[' || json_extract(a.body,'$.workflow.index') || ']') workflowStep,
    json_extract(a.body,'$.handoffStopped') stopped, json_extract(a.body,'$.authorityLost') authorityLost,
    json_extract(a.body,'$.pendingReview') pendingReview, json_extract(a.body,'$.workflow.runId') workflowRun,
    json_extract(t.body,'$.assigneeId') assigneeId, json_extract(t.body,'$.assigneeName') assigneeName,
    json_extract(t.body,'$.version') version, json_extract(t.body,'$.priority') priority,
    json_extract(t.body,'$.triageDeferred') triageDeferred, length(json_extract(t.body,'$.acceptance')) > 0 hasAcceptance,
    json_extract(t.body,'$.dueDate') dueDate, json_extract(a.body,'$.stopRequest.at') stopRequestedAt,
    json_extract(a.body,'$.autonomy.phase') squadPhase,
    json_extract(a.body,'$.deviceId') deviceId, json_extract(a.body,'$.generation') generation, json_extract(a.body,'$.completedAt') completedAt
    FROM workspace_tickets t LEFT JOIN entities a ON t.scope=a.project AND a.kind='assignment'
      AND a.id=json_extract(t.body,'$.assignmentId')
    LEFT JOIN entities g ON g.project=t.scope AND g.kind='goal' AND g.id=json_extract(t.body,'$.goalId')
    LEFT JOIN entities c ON c.rowid=(SELECT rowid FROM entities WHERE project=t.scope AND kind='activity'
      AND json_extract(body,'$.kind')='created' AND CAST(json_extract(body,'$.ticketId') AS TEXT)=t.id ORDER BY rowid LIMIT 1)
    LEFT JOIN ticket_duplicates duplicate ON duplicate.source=t.id
    LEFT JOIN workspace_tickets original ON original.id=duplicate.target
    LEFT JOIN ticket_pins pin ON pin.actor=? AND pin.ticket=t.id
    LEFT JOIN ticket_subscriptions f ON f.actor=? AND f.project=t.scope AND f.ticket=t.id
    WHERE t.scope=?`)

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

  function portfolio({ user, projects, projectId }, ticketActions) {
    const ciBlocked = {}, stats = {}, reviews = [], workIndex = [], triage = [], projectActions = {}
    const commonFields = user.guest ? [] : store.all(WORKSPACE_SCOPE,'ticketField').map(f=>f.id)
    let selectedRouting = {}, workspaceActions = {dispatch:false, manage:false}
    const contexts = user.guest ? projects : [null,...projects]
    const readable = new Set(contexts.map(c=>c?.id ?? WORKSPACE_SCOPE))
    for (const context of contexts) {
      const id = context?.id ?? WORKSPACE_SCOPE
      const actions = {
        dispatch: access.allowed(user.id, id, 'dispatch'),
        manage: context ? access.allowed(user.id, id, 'manage') : user.admin,
      }
      if (context) projectActions[id] = actions
      else workspaceActions = actions
      const canReview = access.allowed(user.id, id, 'review')
      const { routing: routes, mode } = routing.projection(id, actions.dispatch, user.id)
      if (id === projectId) selectedRouting = routes
      const rows = indexed.all(user.id, user.id, id)
      const { boardColumns } = columns.snapshot(id)
      const seen = runtimeSeen(db,id)
      const onlineAfter = Date.now() - 20000
      const counts = { total: rows.length, accepted: 0, review: 0, running: 0 }
      attachHierarchy(rows)
      for (const row of rows) {
        const { generation, completedAt, kind, assigneeId, assigneeName, dueDate, stopRequestedAt, deviceId } = row
        const duplicate = row.status === 'duplicate'
        if (duplicate) counts.total--
        const columnId = duplicate ? 'duplicate' : laneOf(row, boardColumns)
        const classification = { columnId, columnName: duplicate ? '重复' : boardColumns.find(c => c.id === columnId)?.name,
          priority: row.priority ?? 'none', labels: row.labels ? JSON.parse(row.labels) : [] }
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
        const step = row.workflowStep && JSON.parse(row.workflowStep)
        const handler = row.pendingReview && step?.humanStep
        const interrupted = row.stopped || row.authorityLost
        if (step) Object.assign(item, { workflowStage:step.boardStage || step.name, stepNumber:row.stepNumber,
          ...(interrupted && { handoffStopped:true }), ...(handler && { humanStage:handler.name,
            handlerId:handler.memberId, handlerName:handler.memberName }) })
        const checking = item.status === 'unknown' || (item.status === 'running' && row.squadPhase !== 'waiting' && (stopRequestedAt || (seen.get(deviceId) ?? 0) <= onlineAfter))
        const personal = personalFlags(row.version, row)
        if (row.pinned) personal.pinned = true
        if (row.duplicateOf && readable.has(row.originalScope)) {
          personal.duplicateOf = row.duplicateOf
          personal.originalNumber = row.originalNumber
        }
        if (id === projectId) Object.assign(ticketActions[row.id], personal)
        if (commonFields.length && row.attributes) {
          const values = JSON.parse(row.attributes)
          const shared = commonFields.filter(k=>values[k]).map(k=>[k,values[k]])
          if (shared.length) item.attributes=Object.fromEntries(shared)
        }
        workIndex.push({ ...item, ...human, ...classification, createdAt: row.createdAt ?? row.updatedAt,
          creatorId: row.creatorId, creatorName: row.creatorName, startDate: row.startDate,
          goalId: row.goalId, goalTitle: row.goalTitle, botId: row.botId, workflowId: row.workflowId, workflowName: row.workflowName,
          version: row.version, parentId: row.parentId, parentTitle: row.parentTitle,
          childCount: row.childCount, childAccepted: row.childAccepted,
          dependencyCount: row.dependencyCount + JSON.parse(row.otherScopes).filter(p=>readable.has(p)).length,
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
      if (context) stats[id] = counts
    }
    workIndex.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    triage.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    reviews.sort((a, b) => a.completedAt.localeCompare(b.completedAt))
    return { ciBlocked, stats, reviews, workIndex, triage, projectActions, workspaceActions, routing: selectedRouting }
  }

  function createTicket({ projectId: p, user, boardColumns, manualIntake, squadPlanId }, input) {
    const target = initialDispatch(input)
    if (target) check(!controls.intake(p).paused, '项目已暂停接单，请恢复后再创建并派工。', 409)
    const created = planning.save(p, user, input, null, manualColumn(boardColumns, input.columnId))
    if (!target) {
      if (!manualIntake) routing.enqueue(p, created, user, true, input.routingRevision)
      return created
    }
    planning.ready(p, created)
    const assignment = dispatch.start(p, created, target, user.id, {squadPlanId})
    const ticket = store.get(p, 'ticket', created.id)
    const kind = assignment.workflow ? '工作流' : '智能体'
    const name = assignment.workflow?.name ?? assignment.botName
    planning.activity(p, ticket, user, 'dispatched', '将工单派给了' + kind + '「' + name + '」')
    return ticket
  }

  // The enclosing command owns the transaction and replay receipt. Children
  // inherit only the parent's scope and goal, never its dispatch or credentials.
  function addChildren(board, parent, { children, routingRevision }) {
    const { projectId:p, user } = board
    check(parent.status !== 'duplicate', '重复工单不能添加子工单。', 409)
    check(list(children, '子工单', 32).length, '请填写子工单标题或选择已有工单。')
    const titles = new Set()
    const added = children.map((row, i) => {
      check(row && typeof row === 'object' && !Array.isArray(row), '子工单格式无效。')
      if (Object.hasOwn(row, 'title')) {
        check(Object.keys(row).length === 1, '新子工单只能指定标题。')
        const title = field(row.title, '第 ' + (i + 1) + ' 张子工单标题', 160)
        check(!titles.has(title), '同一批新增子工单的标题不能重复。')
        titles.add(title)
        return createTicket(board, { title, parentId: parent.id, goalId: parent.goalId, routingRevision }).id
      }
      check(Object.keys(row).length === 2 && typeof row.id === 'string' && Number.isSafeInteger(row.version), '请选择有效工单。')
      const child = store.get(p, 'ticket', row.id)
      current(child.version, row.version)
      check(!child.parentId && child.status === 'backlog', '只能关联没有父工单的待办工单。', 409)
      const updated = planning.save(p, user, { parentId: parent.id }, child)
      routing.override(p, updated, user)
      return child.id
    })
    planning.activity(p, parent, user, 'edited', '添加了 ' + added.length + ' 张子工单')
    return { childIds: added }
  }

  function command(board, path, input) {
    const { projectId: p, permissions, user } = board
    if (path === 'tickets/triage-settings') return routing.configure(board, input)
    if (path === 'tickets/intake') {
      requireRole(permissions, 'manage')
      return store.once(p, user.id, path, input, () => controls.changeIntake(p, user, input))
    }
    const match = /^tickets\/([^/]+)\/(dispatch|continue|review|cancel|stop|edit|comment|submit|interrupt|resolve|triage|routing|children|duplicate)$/.exec(path)
    check(match || path === 'goals' || path === 'tickets', '操作不存在。', 404)
    const action = match?.[2]
    const review = action === 'review' || (action === 'comment' && permissions.includes('review'))
    requireRole(permissions, action === 'resolve' ? 'manage' : review ? 'review' : 'dispatch')
    if (path === 'goals') return store.put(p, 'goal', { id: id(), title: field(input.title, '目标', 160) })
    return store.once(p, user.id, path, input, () => {
      check(input.projectId === undefined || input.projectId === (p===WORKSPACE_SCOPE ? null : p),'请使用移动工单操作更改项目。',409)
      if (path === 'tickets') {
        const ticket = createTicket(board, input)
        if (input.children !== undefined) addChildren(board, ticket, input)
        if (input.attachments !== undefined) artifacts.attach(board,ticket.id,input.attachments)
        return ticket
      }
      const t = store.get(p, 'ticket', match[1])
      current(t.version, input.version)
      if (action === 'children') return addChildren(board, t, input)
      if (Object.hasOwn(input, 'stageTarget')) verifyStageMove({ store, controls, rules, workflows }, board, t, action, input)
      if (action === 'duplicate') return duplicate(board, t, input)
      check(t.status !== 'duplicate' || action === 'comment','请先取消重复标记。',409)
      if (action === 'routing') return routing.decide(p, t, user, input)
      if (action === 'triage' || action === 'edit') {
        const result = action === 'edit' ? planning.save(p, user, input, t) : planning.triage(p, t, user, input)
        if (result.parentId !== t.parentId && t.parentId) squad.detached(p,t)
        if (result.version !== t.version) routing.override(p, t, user)
        return result
      }
      if (action === 'comment') return planning.comment(p, t, user, input)
      if (['submit', 'dispatch', 'continue'].includes(action)) routing.override(p, t, user)
      if (action === 'submit') return planning.submit(p, t, user, input)
      if (action === 'dispatch' || action === 'continue') planning.ready(p, t)
      if (action === 'dispatch') return publicAssignment(p,dispatch.start(p, t, input, user.id, board))
      if (action === 'continue') check(t.assignmentId, '此工单还没有可继续的派工。', 409)
      const a = store.get(p, 'assignment', t.assignmentId)
      if (action === 'interrupt') return controls.requestStop(p, a, user, input)
      if (action === 'resolve') return controls.resolve(p, a, user, input)
      if (action === 'continue') return publicAssignment(p,dispatch.followUp(p, t, a, input, user.id, board.automaticReturn))
      if (action === 'stop') {
        if (a.status==='waiting' && a.autonomy) return squad.stop(p,a,user,input)
        check(a.workflow && active.includes(a.status) && !a.handoffStopped &&
          hasRoute(a.workflow), '当前没有可停止的后续交接。', 409)
        a.handoffStopped = true
        a.notice = '已停止后续交接。当前步骤仍可能在执行，交付后请人工核对。'
        return update(p, a, a.status)
      }
      if (action === 'cancel') {
        check(pending.includes(a.status), '已开始或已结束，不能取消预约。', 409)
        return update(p, a, 'cancelled', 'backlog', manualColumn(board.boardColumns, input.columnId))
      }
      check(a.status === 'review' && t.status === 'review' && a.summary, '没有可供验收的交付。', 409)
      if (a.pendingReview) {
        if (input.decision !== 'rework') return dispatch.decide(p, a, user, input)
        const handler = a.workflow.steps[a.workflow.index].humanStep
        check(!handler || handler.memberId === user.id || permissions.includes('manage'),
          '请由指定处理人或项目管理员中止该人工步骤。',403)
        current(a.id, input.assignmentId)
        delete a.pendingReview
      }
      const accept = input.decision === 'accept'
      check(!accept || !a.autonomy || a.autonomy.phase==='review','小队尚未完成汇总，请退回待办后处理。',409)
      if (accept && a.workflow) check(!rules.gated(p,t.id,a.workflow.runId),'请先等待 CI 通过或取消自动修复。',409)
      if (accept && a.workflow?.steps.some(step => step.reviewRequired)) {
        check(a.outcome === 'pass' && a.workflow.index + 1 === a.workflow.steps.length,
          '必须完成审查和后续步骤才能验收。', 409)
      }
      check(!accept || !a.git || (a.outcome === 'pass' && a.workflow.index + 1 === a.workflow.steps.length),
        'Git 工作流尚未通过，请退回后重新派工。', 409)
      check(accept || input.decision === 'rework', '验收决定无效。')
      Object.assign(a, { decision: input.decision, reviewer: user.name, reviewerId: user.id, reviewedAt: now(),
        note: field(input.note, '验收意见', 2000, accept && !a.handoffStopped) })
      if (!accept) return update(p, a, 'rework', 'backlog', manualColumn(board.boardColumns, input.columnId))
      const accepted=update(p,a,'accepted')
      squad.accepted(p,accepted)
      return accepted
    })
  }

  // A claim can outlive a Bot edit. Check again before the client binds its
  // session, without preventing an already bound execution from reporting.
  function launchBlocked(p, a, device) {
    if (device.repositoryUnavailable || a.checkoutId!==device.checkoutId) return true
    if (a.sessionId) return false
    return a.thread?.previousId || a.autonomy || a.squadPlanId ? !!dispatch.blocked(p, a, device) : harnessChanged(device, a)
  }

  function poll(p, device, advertised, sessions, native) {
    const items = reconcile(p, device.id)
    // Keep an active claim exclusive, including across a client downgrade.
    // Legacy clients can take the oldest queued default job only.
    const eligible = a => (advertised || !a.harnessId || a.harnessId === device.defaultHarnessId) &&
      (sessions || !a.sessions) && (native || !requiresNative(a))
    const a = items.find(x => active.includes(x.status)) ?? items.find(x => x.status === 'queued' && eligible(x))
    if (!a || !active.includes(a.status)) {
      const analysis = routing.offer(p, device, advertised, sessions, !a)
      if (analysis) return analysis
    }
    if (!a || !eligible(a) || (a.status === 'queued' && controls.intake(p).paused)) return { job: null }
    const revoked = !!a.stopRequest || !!a.authorityLost || !access.allowed(a.actor, p, 'dispatch') || launchBlocked(p, a, device)
    return { job: { id: a.id, projectId: p, generation: a.generation, started: !!a.claimId,
      ...(a.stopRequest && { stopRequested: true }),
      ...(!revoked && sessions && (!a.claimId || a.sessions) && {
        thread: a.thread ?? threadFor(a), retainSession: retainSession(a.workflow),
        ...(native && (!a.claimId || a.nativeSessions) && { nativeSessions: true }),
        ...(a.instruction && { instruction: a.instruction }),
      }),
      ...(!revoked && a.harnessId && { harnessId: a.harnessId }),
      ...(!revoked && a.git && { git: a.git }), revoked, prompt: revoked ? '' : a.prompt, skills: revoked ? [] : a.skills, mcp: revoked ? [] : a.mcp } }
  }

  function client(operation, { project: p, device }, b) {
    const sessions = b.sessions === true
    const native = sessions && b.nativeSessions === true
    if (operation === 'poll') {
      // A human may have closed an orphan while the Client was offline.
      // Tell that process to stop as well, even after this queue has moved on.
      if (isRouting(b.executing?.id)) {
        const stop = routing.heartbeat(p, device, b.executing)
        if (stop) return stop
      } else if (b.executing) {
        const currentRun = store.get(p, 'assignment', b.executing.id)
        check(currentRun.deviceId === device.id, '没有此派工。', 404)
        current(currentRun.generation, b.executing.generation)
        if (currentRun.status === 'resolved') return { job: {
          id: currentRun.id, projectId: p, generation: currentRun.generation,
          started: true, revoked: true, stopRequested: true, prompt: '', skills: [], mcp: [],
        } }
      }
      return poll(p, device, !!b.harnesses, sessions, native)
    }
    check(['start', 'progress', 'report'].includes(operation), '操作不存在。', 404)
    if (isRouting(b.id)) return routing.client(operation, p, device, b,
      () => poll(p, device, b.harnessId != null, sessions, native).job)
    const a = store.get(p, 'assignment', b.id)
    check(a.deviceId === device.id, '没有此派工。', 404)
    current(a.generation, b.generation)
    const claimId = field(b.claimId, '启动编号', 160)
    if (a.claimId) current(a.claimId, claimId)

    if (operation !== 'report') {
      check(!device.revoked && !a.authorityLost && access.allowed(a.actor, p, 'dispatch'), '委派已失效。', 403)
    }
    if (operation === 'progress') {
      check(a.status === 'running' && a.claimId === b.claimId && a.sessionId && a.sessionId === b.sessionId,
        '当前会话无法上报活动。', 409)
      const ticket = store.get(p, 'ticket', a.ticketId)
      check(ticket.assignmentId === a.id && ticket.status === 'running', '工单已切换至其他派工。', 409)
      const next = progressSnapshot(a.progress, b)
      if (next !== a.progress) store.put(p, 'assignment', { ...a, progress: next })
      return { ok: true }
    }

    if (operation === 'start') {
      check(!a.stopRequest, '本轮已请求停止。', 409)
      check(native || !requiresNative(a), '请使用支持原生续接的客户端。', 409)
      check(!launchBlocked(p, a, device), '执行端已变化，请重新确认。', 409)
      if (a.status === 'running' && a.claimId === claimId) {
        current(!!a.sessions, sessions)
        current(!!a.nativeSessions, native)
        return { ok: true }
      }
      check(a.status === 'queued' && Date.parse(a.expiresAt) > Date.now() && !a.claimId &&
        (poll(p, device, true, sessions, native).job?.id === a.id ||
          (a.harnessId === device.defaultHarnessId && !b.harnessId && poll(p, device, false, sessions, native).job?.id === a.id)),
      '该工作未轮到或已取消。', 409)
      if (b.harnessId !== undefined) current(b.harnessId, a.harnessId)
      if (sessions) {
        a.sessions = true
        if (native) a.nativeSessions = true
        a.thread ??= threadFor(a)
      }
      Object.assign(a, { claimId, startedAt: now() })
      update(p, a, 'running')
      return { ok: true }
    }

    if (a.status === 'resolved') return controls.lateReceipt(p, a, b)
    if (b.status === 'stopped' || (a.stopRequest && b.status === 'not_started' && !a.sessionId)) {
      return controls.stopped(p, a, b)
    }
    if (b.status === 'not_started') {
      if (a.status === 'failed' && a.claimId === claimId) return { ok: true }
      // A revoked poll redacts the protocol along with the thread. The
      // original, already verified claim can still confirm it never launched.
      check(a.claimId || native || !requiresNative(a), '原生会话需要新版客户端确认。', 409)
      check((['queued', 'running'].includes(a.status) || (a.status === 'unknown' && a.authorityLost)) && !a.sessionId,
        '已绑定原执行，无法释放。', 409)
      a.claimId = claimId
      a.notice = field(b.notice, '未启动原因', 2000)
      update(p, a, 'failed', 'backlog')
      return { ok: true }
    }
    check(a.claimId && a.claimId === claimId, '没有启动凭据。', 409)
    if (b.status === 'unknown') {
      check(active.includes(a.status), '原执行已结束。', 409)
      const notice = field(b.notice, '待核对原因', 2000)
      if (a.status !== 'unknown' || a.notice !== notice) {
        a.notice = notice
        update(p, a, 'unknown')
      }
      return { ok: true }
    }
    const sessionId = field(b.sessionId, '会话编号', 160)
    current(b.sessionId, sessionId)
    if (b.status === 'running') {
      check(a.status === 'running' && !a.stopRequest && !device.revoked && access.allowed(a.actor, p, 'dispatch'),
        '当前派工已停止接收启动请求。', 409)
      check(!launchBlocked(p, a, device), '执行端已变化，请重新确认。', 409)
      bindSession(store, p, a, b)
      return { ok: true }
    }
    check(b.status === 'completed', '状态不正确。')
    current(a.sessionId, sessionId)
    if (b.sessionMode !== undefined) current(a.sessionMode, b.sessionMode)
    if (b.resumable !== undefined) current(a.resumable, b.resumable)
    const summary = field(b.summary, '交付正文', 262144)
    const git = evidence(device, a, b.git)
    if (a.summary) {
      current(a.summary, summary)
      return { ok: true }
    }
    check(active.includes(a.status), '本轮已结束。', 409)
    if (git) a.git = git
    if (b.usage !== undefined) {
      const { totalTokens, cost } = b.usage ?? {}
      check(Number.isSafeInteger(totalTokens) && totalTokens >= 0,'用量格式错误。')
      a.usage = {totalTokens}
      if (cost !== undefined) {
        check(Number.isFinite(cost?.amount) && cost.amount >= 0 && typeof cost.currency === 'string' && /^[A-Z]{3}$/.test(cost.currency),'费用格式错误。')
        a.usage.cost = {amount:cost.amount,currency:cost.currency}
      }
    }
    a.summary = summary
    a.completedAt = now()
    if (!a.handoffStopped) delete a.notice
    if (a.stopRequest) a.notice = '原设备已交付。停止请求未中断本轮，请人工核对。'
    if (a.autonomy) squad.completed(p,a)
    else if (!dispatch.advance(p, a, device)) update(p, a, 'review')
    return { ok: true }
  }

  function previewDispatch(project, actor, dispatchInput) {
    const input = initialDispatch({ dispatch: dispatchInput })
    const { plan, target } = dispatch.targets(project, input, actor)
    return plan?.name ?? target.botName
  }
  return { snapshot, command, client, recheck, portfolio, progress, subscription, previewDispatch, continuation:dispatch.continuation,
    confirmProject:routing.confirmProject, enqueueTriage:routing.enqueue,
    cancelTriage:(p,t,user)=>routing.override(p,t,user,'工单范围已变更。'),
    holdRouting: (p, ticket, user) => routing.override(p, ticket, user, '已设置等待条件，停止自动分配。') }
}
