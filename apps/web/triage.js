import { button, empty, h, hint, icon, stamp, submit } from "./ui.js"
import { code, due, editTicket, receipt, triageDecision } from "./ticket-edit.js"
import { scopeActions, ticketDestination, ticketDestinations, unscoped } from "./workspace-context.js"
import { picker } from "./triage-picker.js"
import { priorities, priority } from "./project-profile.js"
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

function tags(ticket, tickets, changed) {
  const selected = new Set(ticket.labels ?? [])
  const known = [...new Set(tickets.flatMap(t => t.labels ?? []))].sort()
  const chips = h("div", "triage-tags")
  const suggestions = h("div", "triage-suggestions")
  const input = h("input", { placeholder: "添加标签，按回车确认", "aria-label": "添加标签" })
  const values = () => [...new Set([...selected, ...input.value.split(/[,，]/).map(s => s.trim()).filter(Boolean)])]
  function suggest() {
    suggestions.replaceChildren(...known.filter(s => !selected.has(s) &&
      s.toLowerCase().includes(input.value.trim().toLowerCase())).slice(0, 6).map(s =>
      button(s, "plus", () => { selected.add(s); draw() }, "quiet")))
  }
  function draw(initial = false) {
    input.value = ""
    chips.replaceChildren(...[...selected].map(s => {
      const remove = button([s, icon("cross")], null, () => { selected.delete(s); draw() }, "triage-chip")
      remove.setAttribute("aria-label", "移除标签 " + s)
      return remove
    }))
    suggest()
    if (!initial) { input.focus(); changed() }
  }
  input.oninput = () => { suggest(); changed() }
  input.onkeydown = event => {
    if (event.isComposing) return
    if (["Enter", ",", "，"].includes(event.key)) {
      event.preventDefault()
      for (const label of values()) selected.add(label)
      draw()
    }
  }
  draw(true)
  return { values, field:h("div","field", h("span","","标签"),
    h("div","triage-tag-editor",chips,input),suggestions) }
}

function distribute({ ctx, ticket }) {
  const b = ctx.board
  const shared = unscoped(b.projectId)
  const project = ticketDestination(b)
  const column = b.workIndex.find(t => t.id === ticket.id)?.columnName ?? "待办"
  const command = receipt()
  const path = "tickets/" + encodeURIComponent(ticket.id)
  const confirm = submit("保存分类", "check", "assign")
  const person = picker("负责人", "assigneeId", [["", "暂不指派"],
    ...b.members.map(m => [m.id, m.name + (m.id === b.user.id ? "（我）" : "")])], "", b.members.length > 5)
  const level = picker("优先级", "priority", Object.entries(priorities), ticket.priority ?? "none")
  const blocked = ticket.blockedBy?.length
  const route = !ticket.acceptance ? "补充验收标准" : blocked ? "查看前置工单" : "派给智能体"
  const agent = submit(route, !ticket.acceptance ? "edit" : blocked ? "lock" : "bot", "route", "light")
  const defer = submit("留在待办", "clock", "defer", "quiet")
  const { values, field } = tags(ticket, [{labels:b.ticketLabels},...b.tickets], update)
  function edited() {
    return level.lastChild.value !== (ticket.priority ?? "none") ||
      JSON.stringify(values()) !== JSON.stringify(ticket.labels ?? [])
  }
  function update() {
    if (!person.isConnected || person.lastChild.disabled) return
    const named = !!person.lastChild.value
    confirm.lastChild.textContent = named ? "确认指派" : "保存分类"
    confirm.disabled = !named && !edited()
    agent.disabled = named
    defer.disabled = named
    agent.lastChild.textContent = edited() ? "保存并" + route : route
  }
  person.onchange = level.onchange = update
  function next(current) {
    const item = current.board.tickets.find(t => t.id === ticket.id)
    if (!item?.needsTriage) return current.toast("工单已更新，请重新核对。")
    if (!item.acceptance) return editTicket(current, item, { focus:"acceptance" })
    if (item.blockedBy?.length) return current.openTicket({ ...item, projectId:b.projectId }, "triage")
    return detail(current, item.id, { action:"dispatch" })
  }
  ctx.dialog({
    title:"分配工单", eyebrow: project.name + "　/　" + column + "　/　" + code(ticket),
    className:"triage-dialog",
    fields:[h("h3","triage-subject", ticket.title),
      h("div","triage-properties",person,level), field,
      h("div","triage-choice",hint(!ticket.acceptance ? "派给智能体前需补充验收标准。" :
        blocked ? "前置工单验收后可派给智能体。" : "选择智能体或工作流，预览后派工。"),agent),
      hint(shared ? "工作空间所有成员可见。选择「留在待办」会移出待分配队列。" : "保存分类后仍可分配。选择「留在待办」会移出队列，保留原看板列。"),
      ["queued","running","suggested"].includes(b.routing?.[ticket.id]?.status) &&
        hint("保存改动会接管当前的智能分配。")],
    actions:[confirm,defer], init: () => queueMicrotask(update),
    // The detail page's read receipt can arrive while this dialog is open.
    // Only invalidate the draft for changes that affect assignment.
    watch: next => {
      const actions = next.ticketActions?.[ticket.id]
      return [next.projectId, next.tickets.find(t => t.id === ticket.id)?.version, next.members,
        actions?.canEdit, actions?.needsTriage, actions?.blockedBy, next.columnRevision, next.routing?.[ticket.id]?.status]
    },
    onSubmit: (data, action) => {
      const fields = { version:ticket.version, priority:level.lastChild.value, labels:values() }
      const assigneeId = person.lastChild.value
      if (action === "defer" && !assigneeId) return {
        ...command(path + "/triage", { ...fields, decision:"defer" }), success:shared ? "已保存分类并留在待办" : "已保存分类并保留在原看板列" }
      if (action === "route" && !assigneeId) {
        if (!edited()) { next(ctx); return }
        return { ...command(path + "/edit", fields), success:"已保存分类", reopen:next }
      }
      if (action === "assign" && (assigneeId || edited())) return {
        ...command(path + "/edit", { ...fields, ...(assigneeId && { assigneeId }) }),
        success:assigneeId ? "已指派负责人" : "已保存分类，等待分配" }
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
  const projects = ticketDestinations(b).filter(p => scopeActions(b,p.id)?.dispatch)
  const filterKey = p => p.id ?? "without"
  const scope = ctx.filters.triageScope ??= {}
  if (scope.project && !projects.some(p => filterKey(p) === scope.project)) {
    return [empty("lock","无法查看这个分配队列","你需要此项目的派工权限。",button("查看全部待分配","triage",()=>{
      ctx.filters.triageScope = {}
      ctx.navigate("triage")
    }))]
  }
  const shown = projects.filter(p => !scope.project || filterKey(p) === scope.project)
  const destination = scope.project ? shown[0] : projects.find(p => unscoped(p.id))
  const inScope = new Set(shown.map(p => p.id))
  const pending = (b.triage ?? []).filter(t => inScope.has(t.projectId))
  const deferred = b.workIndex.filter(t => inScope.has(t.projectId) && t.status === "backlog" &&
    !t.assigneeId && !t.needsTriage)
  const items = scope.deferred ? deferred : pending
  const projectMenu = picker("筛选项目", "triageProject", [["", "全部范围"], ...projects.map(p => [filterKey(p), p.name])],
    scope.project ?? "", projects.length > 5)
  projectMenu.onchange = () => { scope.project = projectMenu.lastChild.value; ctx.navigate("triage") }
  function queue(label, rows, isDeferred) {
    const toggle = button([label, h("span", "counter", rows.length)], null,
      () => { scope.deferred = isDeferred; ctx.navigate("triage") }, "triage-queue")
    toggle.setAttribute("aria-pressed", String(!!scope.deferred === isDeferred))
    return toggle
  }
  async function configure(project) {
    const current = await loadProject({ projectId: project.id })
    if (current) routingSettings(current.ctx)
  }
  const settings = destination && scopeActions(b,destination.id)?.manage &&
    button(unscoped(destination.id) ? "工作空间分配助手" : "项目分配助手", "triage",
      () => configure(destination), "light", "triage-configure")
  const groups = new Map(shown.map(p => [p.id, []]))
  for (const row of items) groups.get(row.projectId).push(row)

  function entry(row) {
    const run = action => async value => {
      const target = await loadProject(row)
      if (target) action(target, value)
    }
    const mine = () => ctx.save(assign(row, b.user.id), row.projectId)
    const open = button([h("code", "", code(row)), h("span", "truncate grow", row.title),
      row.columnName && h("span","triage-column truncate",row.columnName),
      row.labels?.slice(0,2).map(s => h("span", "triage-tag truncate", s)),
      row.labels?.length > 2 && h("small","hint","+"+(row.labels.length-2)),
      !scope.deferred && !row.hasAcceptance && h("span", "triage-missing", "待补验收标准"),
      due(row) ?? h("time", { dateTime: row.updatedAt, title: "最近更新" }, stamp(row.updatedAt))],
    null, event => ctx.openTicket(row, "triage", event), "triage-open")
    open.title = "打开工单 · " + row.title
    if (scope.deferred) return h("div", { className:"triage-row deferred", "data-triage":row.id },
      priority(row.priority), open, button("送回待分配", "triage",
        () => ctx.save(triageDecision(row, "return"), row.projectId), "light"))
    return h("div", { className: "triage-row", "data-triage": row.id },
      priority(row.priority), open,
      button("指派给我", "person", mine, "quiet"), button("分配", "group", run(distribute), "light"),
      routingRun(row.routing, row.routingMode,
        run(({ ctx, ticket }, decision) => routingAction(ctx, ticket, decision, row.routing)), !row.hasAcceptance))
  }

  return [h("div", "triage-list",
    h("div","triage-heading",
      queue("待分配", pending, false), queue("留在待办", deferred, true),
      h("span","grow"),projectMenu,settings),
    items.length > 0 && h("div","triage-intro",
      hint(scope.deferred ? "这些工单仍在待办，可送回待分配。" :
        "先整理标签和优先级，再分配给成员、智能体或工作流。"),
      h("small","",h("kbd","","J"),h("kbd","","K"),"上下选择")),
    !items.length && empty("triage",scope.deferred ? "没有暂缓分配的工单" : "没有待分配的工单",
      !projects.length ? "这里只显示你有派工权限的工单。" :
      scope.deferred ? "在分配工单时选择「留在待办」，即可在此查看。" : "新建工单时可先留空负责人。",
      !scope.deferred && projects.length > 0 && button("新建工单","plus",ctx.newTicket,"light"),
      scope.project && projects.length > 1 && button("查看全部范围","triage",()=>{
        scope.project = ""
        ctx.navigate("triage")
      },"quiet")),
    shown.map(p => {
      const rows = groups.get(p.id)
      return rows.length > 0 && h("section","triage-project",
        h("h2","",icon(unscoped(p.id) ? "inbox" : "folder"),h("span","truncate",p.name),h("small","",rows.length),
          h("span","grow"),unscoped(p.id) ? button("无项目工单","tasks",()=>ctx.navigate("unfiled"),"quiet") :
            button("项目看板","board",()=>ctx.activate(p.id,"board"),"quiet")),
        rows.sort(compare).map(entry))
    }))]
}
