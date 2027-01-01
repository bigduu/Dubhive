import { ticketBlockers } from './ticket-blockers.js'
import { check, distinct, field, id, list, now } from './data.js'
import { moveEligibility } from './ticket-context.js'
import { ticketFields } from './ticket-fields.js'
import { date, priorities } from './projects.js'

const labels = { attributes: '自定义属性', title: '标题', description: '说明', acceptance: '验收标准', goalId: '目标', parentId: '父工单',
  assigneeId: '负责人', priority: '优先级', startDate: '开始日期', dueDate: '截止日期', labels: '标签', dependencyIds: '前置工单' }
const defaults = { assigneeId: null, assigneeName: null, parentId: null, startDate: null, dueDate: null,
  attributes: {}, labels: [], dependencyIds: [], priority: 'none' }
const titleLimit = 160

function classification({ priority, labels }) {
  check(priorities.includes(priority), '请选择有效的优先级。')
  return { priority, labels: distinct(list(labels, '标签', 12).map(value => field(value, '标签', 24)), '标签') }
}

function titleFromDescription(description) {
  const [line] = description.split(/[\r\n\u2028\u2029]/, 1)
  const points = Array.from(line)
  if (line === description && points.length <= 60) return line
  const sentence = line.match(/^.*?[。！？.!?]/u)?.[0]
  if (sentence && sentence.length <= titleLimit) return sentence
  return points.slice(0, 60).join('').trimEnd()
}

// Existing unassigned tickets join automatically. Deferral ends at the next
// assignment so cancellation or rework can bring the ticket back.
export const needsTriage = t => t.status === 'backlog' && !t.assigneeId && !t.triageDeferred

export function assignedTicket({ triageDeferred, ...ticket }, assignment) {
  return { ...ticket, version: ticket.version + 1, assignmentId: assignment.id, status: assignment.status,
    updatedAt: assignment.updatedAt, runAt: assignment.runAt ?? null }
}

// Store what the person or agent actually agreed to, independent of later
// planning edits, board moves and workflow transitions.
export function requirements(ticket) {
  const { title, description, acceptance, goalId, version, assigneeId, assigneeName, dueDate, priority, dependencyIds } = ticket
  return { title, description, acceptance, goalId, version, assigneeId, assigneeName, dueDate, priority, dependencyIds }
}

export function dispatchMembers(db, project) {
  return db.query(`SELECT DISTINCT u.id,u.name FROM access_users u JOIN access_ticket_roles r ON u.id=r.userId
    WHERE r.projectId=? AND r.role IN ('owner','dispatcher') ORDER BY u.name,u.id`).all(project)
}

export function createTickets(db, store, rules, access) {
  const blockers = ticketBlockers(db,access)
  // Follow the proposed parent chain in the write transaction. UNION terminates
  // even on an existing cycle. CROSS JOIN keeps the next lookup keyed by
  // the workspace UUID instead of scanning the entire project at each step.
  const ancestry = db.query(`WITH RECURSIVE chain(id,parentId) AS (
    SELECT id,json_extract(body,'$.parentId') FROM workspace_tickets WHERE scope=?1 AND id=?2
    UNION
    SELECT t.id,json_extract(t.body,'$.parentId') FROM chain c CROSS JOIN workspace_tickets t
      WHERE t.scope=?1 AND t.id=c.parentId
  ) SELECT MAX(id=?3) AS includesSelf,MAX(parentId IS NULL) AS rooted FROM chain`)

  function validateParent(project, ticketId, parentId) {
    if (parentId === null) return
    check(field(parentId, '父工单', 160) === parentId, '请选择有效的父工单。')
    const { includesSelf, rooted } = ancestry.get(project, parentId, ticketId)
    check(includesSelf !== null, '当前项目中找不到该父工单。', 404)
    check(store.get(project,'ticket',parentId).status !== 'duplicate','重复工单不能作为父工单。',409)
    check(!includesSelf && rooted, '父子工单不能形成循环，请重新选择。', 409)
  }

  function snapshot(scope, tickets) {
    const { projectId: p, user, permissions } = scope
    const done = new Set(tickets.filter(t => t.status === 'accepted').map(t => t.id))
    const dispatch = permissions.includes('dispatch')
    const canComment = dispatch || permissions.includes('review')
    // Mutable permissions must never be copied into a ticket or command receipt.
    const ids = new Set(tickets.map(t=>t.id))
    const activity = store.all(p, 'activity').filter(event=>ids.has(event.ticketId))
    const moving = dispatch && moveEligibility(db,scope,tickets,activity,rules?.list(p) ?? [])
    const ticketActions = Object.fromEntries(tickets.map(t => {
      const canEdit = dispatch && t.status === 'backlog'
      return [t.id, { canEdit, canComment, ...(canEdit && moving(t)), canSubmit: canEdit && (!t.assigneeId || t.assigneeId === user.id),
        needsTriage: dispatch && needsTriage(t),
        blockedBy: (t.dependencyIds ?? []).filter(key => !done.has(key)) }]
    }))
    blockers.project(scope,ticketActions)
    if (!dispatch) {
      for (const event of activity) {
        if (event.kind === 'routing') event.body = '更新了工单分配进度'
      }
    }
    return { ticketActions, members: dispatch ? dispatchMembers(db, p) : [], activity,
      mentionable: canComment ? projectPeople(p) : [] }
  }

  function projectPeople(p) {
    return db.query(`SELECT DISTINCT u.id,u.name FROM access_users u JOIN access_ticket_roles r
      ON u.id=r.userId WHERE r.projectId=? ORDER BY u.name`).all(p)
  }

  function comment(p, ticket, user, input) {
    const body = field(input.body, '评论', 4000)
    const people = projectPeople(p)
    const mentions = distinct(list(input.mentions ?? [], '提及', 16), '提及').map(key => {
      const person = people.find(m => m.id === key)
      check(person && body.includes('@' + person.name), '提及的成员或正文已发生变化。', 409)
      return person
    })
    const replyTo = input.replyTo ?? null
    if (replyTo !== null) {
      const parent = store.get(p, 'activity', replyTo)
      check(parent.ticketId === ticket.id && parent.kind === 'comment', '请回复当前工单中的评论。', 409)
    }
    return activity(p, ticket, user, 'comment', body, { mentions, replyTo })
  }

  function activity(p, ticket, user, kind, body, detail = {}) {
    return store.put(p, 'activity', { id: id(), ticketId: ticket.id, version: ticket.version,
      actorId: user.id, actorName: user.name, kind, body, createdAt: now(), ...detail })
  }

  function triage(p, ticket, user, input) {
    const { decision } = input
    check(ticket.status === 'backlog' && !ticket.assigneeId, '只有未指派的待办工单可以调整分配队列。', 409)
    check(decision === 'defer' || decision === 'return', '请选择保留在待办或送回待分配。')
    const defer = decision === 'defer'
    const values = defer ? classification({ ...defaults, ...ticket, ...input }) : {}
    const changed = Object.keys(values).filter(k => JSON.stringify(values[k]) !== JSON.stringify(ticket[k] ?? defaults[k]))
    if (defer === !!ticket.triageDeferred && !changed.length) return ticket
    const updated = { ...ticket, ...values, version: ticket.version + 1, updatedAt: now() }
    if (defer) updated.triageDeferred = true
    else delete updated.triageDeferred
    const detail = changed.length ? '更新了' + changed.map(k => labels[k]).join('、') + '，' : ''
    activity(p, updated, user, 'edited', defer ? detail + '保留在待办，暂不分配' : '送回待分配')
    return store.put(p, 'ticket', updated)
  }

  function ready(p, ticket) {
    check(ticket.acceptance, '请先补充验收标准。', 409)
    check(!blockers.pending(ticket.id), '其他范围的前置工单尚未验收。',409)
    for (const key of ticket.dependencyIds ?? []) {
      const dependency = store.get(p, 'ticket', key)
      check(dependency.status === 'accepted', '前置工单 D-' + String(dependency.number).padStart(3, '0') + ' 尚未验收。', 409)
    }
  }

  function save(p, user, input, previous, columnId) {
    const at = now()
    const base = { ...defaults, ...previous }
    const data = { ...base, ...input }
    const ticketId = previous?.id ?? id()
    validateParent(p, ticketId, data.parentId)
    const assignee = data.assigneeId === null ? null : dispatchMembers(db, p).find(m => m.id === data.assigneeId)
    check(assignee !== undefined, '请选择当前项目中有派工权限的成员。', 409)
    const categories = classification(data)
    const startDate = date(data.startDate), dueDate = date(data.dueDate)
    check(!startDate || !dueDate || startDate <= dueDate, '截止日期不能早于开始日期。')
    const goal = data.goalId == null ? null : store.get(p, 'goal', data.goalId)
    const description = field(data.description, '任务描述', 4000, true)
    const canInferTitle = !previous && !!description
    const title = field(data.title, '工单标题', titleLimit, canInferTitle) || titleFromDescription(description)
    const links = blockers.save(p,user,ticketId,data.dependencyIds,input.crossDependencyIds)
    const values = { attributes: ticketFields(store, p, data.attributes), title, description, acceptance: field(data.acceptance, '验收标准', 2000, true),
      ...categories, startDate, dueDate, goalId: goal?.id ?? null, assigneeId: data.assigneeId,
      assigneeName: assignee?.name ?? null, parentId: data.parentId, dependencyIds: links.dependencyIds }
    let ticket
    if (!previous) {
      ticket = { id: ticketId, ...values, columnId, version: 1, status: 'backlog', createdAt: at, updatedAt: at }
      activity(p, ticket, user, 'created', '创建了工单' + (assignee ? '，指派给 ' + assignee.name : ''),
        assignee ? { assignedTo: assignee.id } : {})
    } else {
      check(previous.status === 'backlog', '请先取消预约或退回工单，再修改本轮要求。', 409)
      const changes = Object.keys(labels).filter(k => JSON.stringify(values[k]) !== JSON.stringify(base[k]))
      if (links.changed && !changes.includes('dependencyIds')) changes.push('dependencyIds')
      if (!changes.length) return previous
      ticket = { ...previous, ...values, version: previous.version + 1, updatedAt: at }
      if (assignee) delete ticket.triageDeferred
      const detail = changes.map(k => k !== 'assigneeId' ? labels[k] : assignee ? '负责人为 ' + assignee.name : '负责人为空')
      activity(p, ticket, user, 'edited', '更新了' + detail.join('、'),
        changes.includes('assigneeId') ? { assignedTo: ticket.assigneeId, removedFrom: previous.assigneeId } : {})
    }
    return store.put(p, 'ticket', ticket)
  }

  function submit(p, ticket, user, input) {
    check(ticket.status === 'backlog', '请先完成本轮执行或验收。', 409)
    check(!ticket.assigneeId || ticket.assigneeId === user.id, '只有当前负责人可以提交人工交付。', 403)
    ready(p, ticket)
    const { generation } = db.query(`SELECT COUNT(*)+1 AS generation FROM entities
      WHERE project=? AND kind='assignment' AND json_extract(body,'$.ticketId')=?`).get(p, ticket.id)
    const time = now()
    const assignment = store.put(p, 'assignment', {
      id: id(), kind: 'human', ticketId: ticket.id, generation, submitterId: user.id, submitterName: user.name,
      botName: user.name, requirements: requirements(ticket), summary: field(input.summary, '交付正文', 32000),
      source: field(input.source, '成果来源', 2000, true), status: 'review', knowledge: [], skills: [], mcp: [],
      createdAt: time, updatedAt: time, completedAt: time,
    })
    store.put(p, 'ticket', assignedTicket(ticket, assignment))
    return assignment
  }

  // A former assignee must not regain an open ticket just because they
  // later rejoin the team. Completed rounds keep their original attribution.
  function clearDeparted() {
    const rows = db.query(`SELECT scope, id FROM workspace_tickets e WHERE json_extract(body,'$.assigneeId') IS NOT NULL AND json_extract(body,'$.status')!='accepted'
      AND NOT EXISTS (SELECT 1 FROM access_ticket_roles r WHERE r.projectId=e.scope
        AND r.userId=json_extract(e.body,'$.assigneeId') AND r.role IN ('owner','dispatcher'))`).all()
    for (const { scope:project, id } of rows) {
      const old = store.get(project,'ticket',id)
      const ticket = store.put(project, 'ticket', { ...old, assigneeId: null, assigneeName: null,
        version: old.version + 1, updatedAt: now() })
      activity(project, ticket, { id: null, name: 'DubHive' }, 'edited', '负责人已失去派工权限，取消指派')
    }
  }

  return { snapshot, clearDeparted, ready, save, submit, triage, activity, comment }
}
