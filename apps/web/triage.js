import { button, empty, h, hint, icon, select, stamp, submit } from "./ui.js"
import { code, due, editTicket, receipt, triageDecision } from "./ticket-edit.js"
import { priority } from "./project-profile.js"
import { detail } from "./work.js"
import { routingSettings } from "./routing-settings.js"
import { routingAction, routingRun } from "./routing.js"

const order = ["urgent", "high", "medium", "low", "none"]
const compare = (a, b) => order.indexOf(a.priority) - order.indexOf(b.priority) ||
  (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.number - b.number

function assign(ticket, userId, command = receipt()) {
  return { ...command("tickets/" + encodeURIComponent(ticket.id) + "/edit",
    { version: ticket.version, assigneeId: userId }), success: "已指派负责人" }
}

function distribute({ ctx, ticket }) {
  const { board: b } = ctx
  const project = b.projects.find(p => p.id === b.projectId)
  const command = receipt()
  const later = triageDecision(ticket, "defer")
  const confirm = submit("确认指派", "check", "assign")
  const person = select("负责人", "assigneeId", [["", "选择项目成员"],
    ...b.members.map(m => [m.id, m.name + (m.id === b.user.id ? "（我）" : "")])], "", false)
  confirm.disabled = true
  person.onchange = () => { confirm.disabled = !person.querySelector("select").value }
  const blocked = ticket.blockedBy?.length
  const agent = !ticket.acceptance ? button("补充验收标准", "edit",
    () => editTicket(ctx, ticket, { focus: "acceptance" }), "light") :
    blocked ? button("查看前置工单", "lock", event => ctx.openTicket({ ...ticket, projectId: b.projectId }, "triage", event), "light") :
    button("派给智能体", "bot", () => detail(ctx, ticket.id, { action: "dispatch" }), "light")
  ctx.dialog({
    title: "分配工单", eyebrow: project.name + "　/　" + code(ticket),
    className: "triage-dialog",
    fields: [h("h3", "triage-subject", ticket.title), person,
      h("div", "triage-choice", hint(!ticket.acceptance ? "派给智能体前需补充验收标准。" :
        blocked ? "前置工单验收后可派给智能体。" : "也可以选择智能体或工作流执行。"), agent),
      hint("暂不分配可选「留在待办」，工单保留在原看板列。")],
    actions: [confirm, submit("留在待办", "clock", "defer", "quiet")],
    watch: next => [next.projectId, next.tickets.find(t => t.id === ticket.id)?.version, next.members,
      next.ticketActions?.[ticket.id]],
    onSubmit: (data, action) => {
      if (action === "defer") return later
      if (action === "assign" && data.get("assigneeId")) return assign(ticket, data.get("assigneeId"), command)
    },
  })
}

export function triageKey(event, page) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing ||
    event.target.closest("input,select,textarea,[contenteditable],.pop-body") || !["j", "k"].includes(event.key)) return
  const rows = [...page.querySelectorAll(".triage-open")]
  if (!rows.length) return
  event.preventDefault()
  const index = rows.indexOf(event.target.closest(".triage-row")?.querySelector(".triage-open"))
  rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "j" ? 1 : -1)))].focus()
}

export function triageList(ctx, loadProject) {
  const { board: b } = ctx
  const projects = b.projects.filter(p => b.projectActions[p.id].dispatch)
  const managed = projects.filter(p => b.projectActions[p.id].manage)
  async function configure(project) {
    const current = await loadProject({ projectId: project.id })
    if (current) routingSettings(current.ctx)
  }
  const choose = () => {
    if (managed.length === 1) return configure(managed[0])
    ctx.dialog({
      title: "分配助手 · 选择项目",
      fields: [h("div", "results", managed.map(p => {
        const item = button(p.name, "folder", () => configure(p), "result")
        item.dataset.routingProject = p.id
        return item
      }))],
      watch: next => [next.projects, next.projectActions],
      live: next => next.closeModal(),
    })
  }
  const settings = managed.length > 0 && button("分配助手", "triage", choose, "light", "triage-configure")
  if (!b.triage?.length) return [empty("triage", "没有待分配的工单",
    projects.length ? "新建工单时可先留空负责人，之后在这里统一分配。" : "这里只显示你有派工权限的项目。",
    projects.length > 0 && h("div", "actions", settings, button("新建工单", "plus", ctx.newTicket, "light")))]
  const groups = new Map(projects.map(p => [p.id, []]))
  for (const row of b.triage) groups.get(row.projectId)?.push(row)

  function entry(row) {
    const run = action => async value => {
      const target = await loadProject(row)
      if (target) action(target, value)
    }
    const mine = run(({ ctx, ticket }) => ctx.save(assign(ticket, ctx.board.user.id)))
    const open = button([h("code", "", code(row)), h("span", "truncate grow", row.title),
      !row.hasAcceptance && h("span", "triage-missing", "待补验收标准"),
      due(row) ?? h("time", { dateTime: row.updatedAt, title: "最近更新" }, stamp(row.updatedAt))],
    null, event => ctx.openTicket(row, "triage", event), "triage-open")
    open.title = "打开工单 · " + row.title
    return h("div", { className: "triage-row", "data-triage": row.id },
      priority(row.priority), open,
      button("指派给我", "person", mine, "quiet"), button("分配", "group", run(distribute), "light"),
      routingRun(row.routing, row.routingMode,
        run(({ ctx, ticket }, decision) => routingAction(ctx, ticket, decision, row.routing)), !row.hasAcceptance))
  }

  return [h("div", "triage-list",
    h("div", "triage-heading", h("span", "grow", "未指派的工单", h("span", "counter", b.triage.length)),
      h("small", "", h("kbd", "", "J"), h("kbd", "", "K"), "上下选择", h("kbd", "", "Enter"), "打开"), settings),
    projects.map(p => {
      const rows = groups.get(p.id)
      return rows.length > 0 && h("section", "triage-project",
        h("h2", "", icon("folder"), h("span", "truncate", p.name), h("small", "", rows.length)),
        rows.sort(compare).map(entry))
    }))]
}
