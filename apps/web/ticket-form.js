import { receipt } from "./command.js"
import { scopeActions, unscoped } from "./workspace-context.js"

export const textFields = {
  title: { label: "工单标题", maxLength: 160, heading: "h1" },
  description: { label: "任务描述", maxLength: 4000, empty: "添加描述…" },
  acceptance: { label: "验收标准", maxLength: 2000, empty: "添加验收标准，填写后可派工或提交人工交付…" },
}

export const planningColumns = board => (board.boardColumns ?? []).filter(c => c.stage === "backlog" && !c.hidden)
export const ticketLabels = (text, selected = []) =>
  [...new Set([...selected, ...text.split(/[,，]/).map(s => s.trim()).filter(Boolean)])]

export function ownerOptions(board, ticket) {
  const owners = (board.members ?? []).map(m => [m.id, m.name])
  const eligible = !ticket?.assigneeId || owners.some(([id]) => id === ticket.assigneeId)
  if (!eligible) owners.push([ticket.assigneeId, (ticket.assigneeName || "原负责人") + "（已无权限）"])
  const empty = ticket && !ticket.needsTriage && !ticket.assigneeId ? "未指派" : "未指派 · 待分配"
  return { eligible, options:[["",empty], ...owners] }
}

// The chooser and the submitted changes must agree on which links are editable.
export function dependencyOptions(board, ticket) {
  const local = board.tickets.filter(t => t.id !== ticket?.id && t.status !== "duplicate").reverse()
  const other = (board.workIndex ?? []).filter(t => t.projectId !== board.projectId &&
    t.status !== "duplicate" && scopeActions(board,t.projectId)?.dispatch)
  return { local, other }
}

// A title can remain in a read-only preview while the row is still visible.
// Editing the same link additionally requires the destination's dispatch grant.
export function visibleDependencies(board, rows, editing = false) {
  if (!rows.length) return true
  const visible = new Map((board.workIndex ?? []).map(row => [row.id,row.projectId]))
  return rows.every(row => visible.get(row.id) === row.projectId &&
    (!editing || scopeActions(board,row.projectId)?.dispatch))
}

function links(values, key, selected, rows, previous = []) {
  const available = new Set(rows.map(t => t.id))
  if (selected.some(id => !available.has(id))) throw Error("可关联的工单已变化，请重新选择。")
  const editable = previous.filter(id => available.has(id))
  if (selected.length === editable.length && selected.every(id => editable.includes(id))) return
  values[key] = [...selected, ...previous.filter(id => !available.has(id))]
}

export function ticketValues(board, ticket, data, dependencies) {
  const values = {}
  for (const key of ["title", "description", "acceptance", "priority", "columnId"]) {
    if (data.has(key)) values[key] = data.get(key)
  }
  for (const key of ["assigneeId", "dueDate", "startDate", "parentId"]) values[key] = data.get(key) || null
  if (!unscoped(board.projectId)) values.goalId = data.get("goalId") || null
  values.labels = ticketLabels(data.get("labels") ?? "")
  const attributes = {}
  for (const {id} of board.ticketFields ?? []) {
    const value = data.get(id)?.trim() ?? ""
    if (value) attributes[id] = value
    if (value !== (ticket?.attributes?.[id] ?? "")) values.attributes = attributes
  }
  links(values, "dependencyIds", data.getAll("dependencyIds"), dependencies.local, ticket?.dependencyIds)
  links(values, "crossDependencyIds", data.getAll("crossDependencyIds"), dependencies.other, ticket?.crossDependencyIds)
  if (!ticket) {
    values.dependencyIds ??= []
    if (!values.title?.trim()) delete values.title
    values.routingRevision = board.triageSettings?.revision
  }
  return values
}

// One receipt per editor. Preserve version checks for inline edits and full forms alike.
export function ticketEdit(ticket) {
  const command = receipt()
  return (values, success = "已更新工单") => {
    const changes = Object.entries(values).filter(([key,value]) => Array.isArray(value)
      ? value.length !== (ticket[key]?.length ?? 0) || value.some((id,index) => ticket[key][index] !== id)
      : value !== (ticket[key] ?? null))
    if (!changes.length) return
    return { ...command("tickets/" + encodeURIComponent(ticket.id) + "/edit",
      { version:ticket.version, ...Object.fromEntries(changes) }), success }
  }
}
