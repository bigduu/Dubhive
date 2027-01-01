import { workspaceTicket } from "./ticket-entry.js"
import { h, icon, select, submit, tool } from "./ui.js"
import { priorities, priority } from "./project-profile.js"
import { receipt } from "./ticket-edit.js"
import { laneControls } from "./columns.js"

const groups = [["assignee", "负责人 / 智能体"], ["stage","流程阶段"], ["bot", "执行智能体"], ["priority", "优先级"], ["goal", "目标"], ["parent","父工单"]]

export function swimControl(ctx, draw) {
  const { board, filters } = ctx
  if (filters.swim?.project !== board.projectId) {
    filters.swim = { project: board.projectId, group: "assignee", collapsed: new Set(), top: 0 }
  }
  const state = filters.swim
  state.group = ctx.view.value.rows
  const control = select("泳道分组", "swimlaneGroup", groups, state.group).lastChild
  control.id = "swimlane-group"
  control.setAttribute("aria-label", "泳道分组")
  control.onchange = () => {
    state.group = control.value
    ctx.view.value.rows = state.group
    state.top = 0
    draw()
  }
  return h("label", { className: "swim-group", title: "泳道分组" }, icon("group"), control)
}

// Group by stable project IDs. Only the current assignment can represent a bot.
// A returned ticket has no executing bot, even if it has previous deliveries.
function groupRows(board, columns, group) {
  const rows = new Map()
  function row(id, name, glyph, rank, defaults) {
    if (!rows.has(id)) rows.set(id, { id, name, glyph, rank, defaults, count: 0,
      cells: columns.map(column => ({ ...column, cards: [] })) })
    return rows.get(id)
  }
  const goals = new Map(board.goals.map(goal => [goal.id, goal.title]))
  const assignments = new Map(board.assignments.map(a => [a.id, a]))
  const members = new Set(board.members?.map(m => m.id))
  function groupFor(ticket) {
    if (group === "stage") return row(ticket.stage || "empty", ticket.stageName || "暂无工单",
      "workflow", ticket.stageRank ?? 0)
    if (group === "parent") {
      return ticket.parentId ? row(ticket.parentId,ticket.parentTitle,"stack",1,{parentId:ticket.parentId}) :
        row("none","无父工单","stack",0,{parentId:null})
    }
    if (group === "priority") {
      const id = ticket.priority || "none"
      return row(id, priorities[id], null, Object.keys(priorities).indexOf(id), { priority: id })
    }
    if (group === "goal") {
      return ticket.goalId ? row(ticket.goalId, goals.get(ticket.goalId), "flag", 1, { goalId: ticket.goalId })
        : row("none", "未归类", "flag", 0, { goalId: "" })
    }
    if (group === "assignee" && ticket.assigneeId) {
      return row("member:" + ticket.assigneeId, ticket.assigneeName, "person", 1,
        members.has(ticket.assigneeId) && { assigneeId: ticket.assigneeId })
    }
    const active = ticket.status !== "backlog" && assignments.get(ticket.assignmentId)
    if (active?.botId) return row("bot:" + active.botId, active.botName, "bot", 2)
    return group === "bot" ? row("none", "无执行智能体", "bot", 0, {})
      : row("none", "未指派", "person", 0, { assigneeId: null })
  }
  if (group !== "priority" && group !== "stage") groupFor({ status: "backlog" })
  columns.forEach((column, i) => {
    for (const ticket of column.cards) {
      const target = groupFor(ticket)
      target.cells[i].cards.push(ticket)
      target.count++
    }
  })
  if (!rows.size) groupFor({ status: "backlog" })
  return [...rows.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, "zh"))
}

function changeRow(ctx, ticket, target) {
  if (!ticket.canEdit || !ctx.can("dispatch")) return { error: "只有可编辑的待办工单能调整分组。" }
  if (!target.defaults) return { error: "请在工单内派工或选择有权限的负责人。" }
  const command = receipt()
  const data = { ...target.defaults, version: ticket.version }
  if (data.goalId === "") data.goalId = null
  return { prompt: "确认移至「" + target.name + "」", confirm: () => ctx.dialog({
    title: "移至「" + target.name + "」？", eyebrow: "调整泳道",
    fields: [h("p", "", ticket.title), ticket.needsTriage && ctx.board.routing?.[ticket.id] &&
      h("p", "hint", "编辑工单将接管本次智能分配。")],
    actions: [submit("确认移动")],
    watch: next => next.tickets.find(t => t.id === ticket.id)?.version,
    onSubmit: () => ({ ...command("tickets/" + encodeURIComponent(ticket.id) + "/edit", data), success: "工单已更新" }),
  }) }
}

export function swimBoard(ctx, columns, heading, cards) {
  const state = ctx.filters.swim
  const rows = groupRows(ctx.board, columns, state.group)
  const header = h("div", "swim-head swim-grid", columns.map(column =>
    h("div", { className: "lane " + column.stage, "data-lane": column.id }, heading(column))))
  laneControls(ctx, header)
  const track = h("div", "swim-track", header)
  for (const row of rows) {
    if (!row.count && !ctx.view.value.empty) continue
    const key = state.group + ":" + row.id
    const cells = h("div", { className: "swim-grid", hidden: state.collapsed.has(key) })
    const toggle = h("button", { type: "button", className: "swim-toggle", "aria-expanded": !cells.hidden,
      onclick: () => {
        cells.hidden = !cells.hidden
        if (cells.hidden) state.collapsed.add(key)
        else state.collapsed.delete(key)
        toggle.setAttribute("aria-expanded", String(!cells.hidden))
      } }, icon("right"), row.glyph ? [icon(row.glyph), h("strong", "truncate", row.name)] : priority(row.id),
    h("span", "hint", String(row.count)))
    for (const column of row.cells) {
      column.changeRow = (item, id) => state.group === "stage" ?
        { error: "流程阶段跟随真实交付自动更新。" } : changeRow(ctx, item, rows.find(r => r.id === id))
      const add = ctx.can("dispatch") && column.stage === "backlog" && row.defaults &&
        tool("在「" + row.name + "」添加工单", "plus", () =>
          workspaceTicket(ctx, ctx.board.projectId, { goalId:ctx.filters.goalId, ...row.defaults, columnId:column.id }))
      cells.append(h("div", { className: "lane " + column.stage, "data-lane": column.id, "data-row": row.id },
        column.cards.length ? cards(row.cells, column) : h("p", "lane-empty", "—"), add))
    }
    track.append(h("section", { "data-swimlane": row.id }, toggle, cells))
  }
  const grid = h("div", { className: "lanes swimlanes", onscroll: () => { state.top = grid.scrollTop } }, track)
  queueMicrotask(() => { if (grid.isConnected) grid.scrollTop = state.top })
  return grid
}
