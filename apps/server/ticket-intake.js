import { check, current, field, list } from './data.js'
import { manualColumn } from './columns.js'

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

export function ticketIntake(store, { intake, save, ready, activity, enqueue, override, start, targets }) {
  function createTicket({ projectId: p, user, boardColumns, manualIntake, squadPlanId }, input) {
    const target = initialDispatch(input)
    if (target) check(!intake(p).paused, '项目已暂停接单，请恢复后再创建并派工。', 409)
    const created = save(p, user, input, null, manualColumn(boardColumns, input.columnId))
    if (!target) {
      if (!manualIntake) enqueue(p, created, user, true, input.routingRevision)
      return created
    }
    ready(p, created)
    const assignment = start(p, created, target, user.id, {squadPlanId})
    const ticket = store.get(p, 'ticket', created.id)
    const kind = assignment.workflow ? '工作流' : '智能体'
    const name = assignment.workflow?.name ?? assignment.botName
    activity(p, ticket, user, 'dispatched', '将工单派给了' + kind + '「' + name + '」')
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
      const updated = save(p, user, { parentId: parent.id }, child)
      override(p, updated, user)
      return child.id
    })
    activity(p, parent, user, 'edited', '添加了 ' + added.length + ' 张子工单')
    return { childIds: added }
  }

  function previewDispatch(project, actor, dispatchInput) {
    const input = initialDispatch({ dispatch: dispatchInput })
    const { plan, target } = targets(project, input, actor)
    return plan?.name ?? target.botName
  }

  return { createTicket, addChildren, previewDispatch }
}
