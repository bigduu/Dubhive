import { avatar, button, empty, h, hint, icon, select, stamp, tool } from "./ui.js"
import { workflow } from "./columns.js"
import { createGoal } from "./work.js"
import { projectForm, welcome } from "./onboarding.js"
import { dismiss, popup } from "./popup.js"
import { timeline } from "./timeline.js"
import { projectBoard } from "./portfolio.js"
import { states, priorities, phase, priority, lead, projectText, projectField } from "./project-profile.js"

const date = value => value ? value.replace(/-/g, ".") : "未设置"
const code = row => "D-" + String(row.number).padStart(3, "0")
const layouts = { list: "项目列表", board: "项目看板", swimlane: "项目泳道", timeline: "项目时间线" }
const progress = ({ accepted, total }) => h("div", "completion",
  h("progress", { value: accepted, max: total || 1, "aria-label": "工单验收进度" }),
  h("span", "", accepted + " / " + total))
export function mark(item) {
  const el = avatar(item, "project-mark")
  el.replaceChildren(icon("cube"))
  return el
}

function filtersFor(b, query, redraw) {
  const choices = (key, label, rows) => {
    const box = select(label, key, [["", label], ...rows], query[key], false).lastChild
    box.setAttribute("aria-label", label)
    box.onchange = () => { query[key] = box.value; redraw() }
    return box
  }
  const leads = new Map(Object.values(b.profiles).filter(p => p.leadId).map(p => [p.leadId, p.leadName]))
  const search = h("input", { name: "projectSearch", type: "search", placeholder: "搜索项目",
    "aria-label": "搜索项目", value: query.term ?? "", oninput: e => { query.term = e.target.value; redraw() } })
  const menu = h("div", "project-filters", choices("status", "全部状态", Object.entries(states)),
    choices("priority", "优先级", Object.entries(priorities)), choices("lead", "负责人", [...leads]))
  return { search, menu }
}

export function directory(ctx, topbar) {
  const { board: b, activate, filters, newProject } = ctx
  const params = new URL(location.href).searchParams
  const query = filters.directory ??= { mode: ["board", "swimlane", "timeline"].includes(params.get("layout")) ? params.get("layout") : "list" }
  const defaultRows = new Set(Object.values(b.profiles).map(p => p.leadId)).size > 1 ? "leadId" : "priority"
  const layout = h("div", "layout-choices")
  const results = h("div", "directory")
  const filter = tool("筛选项目", "filter", null, "filter-projects")
  const find = tool("搜索项目", "search", null, "find-projects")
  const display = tool("显示方式", "display", null, "display")
  const { search, menu } = filtersFor(b, query, draw)
  function clear() {
    filters.directory = { mode: query.mode, group: query.group, rows: query.rows }
    ctx.redraw()
  }
  const reset = button("清除筛选", "cross", clear, "clear-query")
  topbar.append(popup(filter, menu, "filter-pop"), popup(find, h("div", "project-search", search), "filter-pop"),
    reset, h("span", "grow"), popup(display, layout, "end"), tool("新建项目", "plus", newProject, "add-project"))
  function row(item) {
    const p = b.profiles[item.id]
    const { total, accepted } = b.stats[item.id]
    const percent = total ? Math.round(100 * accepted / total) + "%" : "—"
    return h("button", { type: "button", className: "project-row", onclick: () => activate(item.id) },
      h("span", "project-name", mark(item), h("strong", "truncate", item.name)),
      priority(p.priority), phase(p.status),
      h("span", "completion", h("progress", { value: accepted, max: total || 1, "aria-label": "工单验收进度" }), percent),
      lead(p), h("span", { className: "issue-total", title: "已验收 / 总工单" }, accepted + " / " + total),
      h("span", "target-date", p.targetDate && icon("calendar"), date(p.targetDate)))
  }
  function draw() {
    const term = query.term?.trim().toLocaleLowerCase()
    const items = b.projects.filter(item => {
      const p = b.profiles[item.id]
      return (!term || item.name.toLocaleLowerCase().includes(term)) && (!query.status || query.status === p.status) &&
        (!query.priority || query.priority === p.priority) && (!query.lead || query.lead === p.leadId)
    })
    for (const el of layout.querySelectorAll("button")) el.setAttribute("aria-pressed", String(el.value === (query.mode ?? "list")))
    display.replaceChildren(icon(query.mode || "list"), h("span", "", layouts[query.mode || "list"]), icon("chevron"))
    const filtered = !!(query.status || query.priority || query.lead)
    filter.classList.toggle("applied", filtered)
    find.classList.toggle("applied", !!term)
    reset.hidden = !term && !filtered
    group.hidden = query.mode !== "board"
    rows.hidden = query.mode !== "swimlane"
    if (!rows.hidden) query.rows ??= defaultRows
    results.classList.toggle("padded", query.mode === "timeline")
    results.classList.toggle("board-directory", ["board", "swimlane"].includes(query.mode))
    if (!b.projects.length && reset.hidden && !results.classList.contains("padded")) {
      results.replaceChildren(welcome(ctx))
    } else if (!items.length) {
      results.replaceChildren(b.projects.length
        ? empty("search", "没有匹配的项目", null, button("清除筛选", "refresh", clear))
        : empty("folder", "还没有项目", null, button("新建项目", "plus", newProject, "primary", "first-project")))
    } else if (query.mode === "timeline") {
      results.replaceChildren(timeline(items, b.profiles, activate, mark))
    } else if (query.mode === "board" || query.mode === "swimlane") {
      results.replaceChildren(projectBoard(ctx, items, query, mark))
    } else {
      results.replaceChildren(h("div", "project-table",
        h("div", "project-columns", ["名称", "优先级", "状态", "进度", "负责人", "工单数", "目标日期"].map(x => h("span", "", x))),
        items.map(row)))
    }
  }
  for (const [key, label] of Object.entries(layouts)) {
    const btn = button(label, key, () => {
      query.mode = key
      const url = new URL(location.href)
      if (key === "list") url.searchParams.delete("layout")
      else url.searchParams.set("layout", key)
      history.replaceState({}, "", url)
      dismiss()
      draw()
      display.focus()
    }, "nav-link")
    btn.value = key
    layout.append(btn)
  }
  const group = select("看板分组", "projectGroup", [["status", "按状态"], ["priority", "按优先级"], ["leadId", "按负责人"]], query.group ?? "status")
  group.classList.add("portfolio-group")
  group.lastChild.onchange = () => { query.group = group.lastChild.value; dismiss(); draw(); display.focus() }
  const rows = select("泳道分组", "projectRows", [["leadId", "按负责人"], ["priority", "按优先级"]], query.rows ?? defaultRows)
  rows.classList.add("portfolio-group")
  rows.lastChild.onchange = () => { query.rows = rows.lastChild.value; dismiss(); draw(); display.focus() }
  layout.append(group, rows)
  draw()
  return [results]
}

export function inbox({ board: b, openReview }) {
  const projects = new Map(b.projects.map(x => [x.id, x]))
  return b.reviews.length ? [h("div", "review-list", b.reviews.map(row => {
    const p = projects.get(row.projectId)
    return h("button", { className: "inbox-row", type: "button", onclick: event => openReview(row, event) },
      h("span", "project-name", mark(p), h("span", "truncate", p.name)),
      h("code", "", code(row)), h("strong", "grow", row.title),
      h("span", "attachment", icon(row.kind === "human" ? "person" : "bot"), row.botName + " · 第 " + row.generation + " 轮"),
      h("time", "hint", stamp(row.completedAt)), icon("right"))
  }))] : [empty("inbox", "没有待验收的交付", "你有验收权限的项目收到交付后，会在这里显示。")]
}

function showTickets({ filters, navigate }, status = "", goalId = "") {
  Object.assign(filters, { status, goalId, query: "" })
  navigate("board")
}

function section(ctx, key, title, body, action, count) {
  const collapsed = ctx.filters.closedSections ??= {}
  const toggle = button([title, count != null && h("small", "", count), icon("right")], null, () => {
    if (content.querySelector("[data-project-editing]")) return ctx.toast("请先保存或取消当前编辑。")
    collapsed[key] = !collapsed[key]
    sync()
  }, "section-switch")
  const content = h("div", "section-content", body)
  function sync() {
    content.hidden = !!collapsed[key]
    toggle.setAttribute("aria-expanded", !content.hidden)
  }
  sync()
  return h("section", "summary-section", h("header", "row", h("h2", "grow", toggle), action), content)
}

function resources(ctx, compact = false) {
  const { board: b, navigate, can } = ctx
  const manage = can("manage")
  const devices = b.devices.filter(d => !d.revoked)
  const online = devices.filter(d => d.online)
  const step = (tab, glyph, label, items, empty, count) => button([
    icon(glyph), h("span", "", label), h("span", "truncate grow", items.length
      ? items.slice(0, 2).map(x => x.name ?? x.title).join("、") : manage && empty || "暂无"),
    h("span", "resource-total", count ?? items.length), icon("right")],
  null, () => navigate(tab), "resource")
  return section(ctx, compact ? "panelResources" : "resources", "项目资源",
    h("div", "section-list",
      step("devices", "device", "执行设备", devices, "连接工作区", online.length + " / " + devices.length + " 在线"),
      step("bots", "bot", "智能体", b.bots, "配置智能体"),
      step("knowledge", "book", "知识库", b.knowledge, "添加知识")),
    manage && tool("新建智能体", "plus", () => ctx.newAgent()))
}

function goals(ctx) {
  const { board: b } = ctx
  const groups = new Map(b.goals.map(g => [g.id, { title: g.title, total: 0, accepted: 0 }]))
  for (const ticket of b.tickets) {
    const id = ticket.goalId || "none"
    if (!groups.has(id)) groups.set(id, { title: "未归类", total: 0, accepted: 0 })
    const group = groups.get(id)
    group.total++
    if (ticket.status === "accepted") group.accepted++
  }
  const counts = b.stats[b.projectId]
  const rows = [...groups].map(([id, group]) => button([
    icon(id === "none" ? "inbox" : group.total && group.total === group.accepted ? "accept" : "flag"),
    h("span", "grow", group.title), progress(group), icon("right")],
  null, () => showTickets(ctx, "", id), "goal-line"))
  return section(ctx, "goals", "项目目标",
    rows.length ? h("div", "section-list", rows) : hint("暂无项目目标"),
    h("div", "row", button(["全部工单", h("span", "", counts.total), icon("right")], null,
      () => showTickets(ctx), "section-action"),
    ctx.can("dispatch") && tool("新建目标", "plus", () => createGoal(ctx), "new-goal")), b.goals.length)
}

function projectName(ctx, compact = false) {
  return h("div", "row project-name", mark(ctx.board.projects.find(p => p.id === ctx.board.projectId)),
    projectText(ctx, "name", compact ? "h2" : "h1"))
}

export function overview(ctx) {
  const { board: b } = ctx
  return [h("div", "overview", projectName(ctx),
    section(ctx, "description", "项目概述", projectText(ctx, "overview"),
      h("span", "context-hint", icon("bot"), "派工时可附加")),
    resources(ctx), goals(ctx),
    section(ctx, "activity", "最近动态", events(ctx, 3),
      b.assignments.length + b.activity.length > 3 && button(["全部动态", icon("right")], null, () => ctx.navigate("activity"), "section-action")))]
}

function events(ctx, limit) {
  const { board: b } = ctx
  const tickets = new Map(b.tickets.map(t => [t.id, t]))
  const activity = [...b.assignments, ...b.activity.map(e => ({ ...e, updatedAt: e.createdAt }))]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const messages = { returned: "自动打回返工", handed_off: "已交接", scheduled: "已预约", queued: "等待接单", running: "正在执行", unknown: "需要核对",
    review: "已提交交付", continued: "已续接", stopped: "设备已停止", resolved: "核对结案", accepted: "验收通过", rework: "已退回", cancelled: "已取消", failed: "未执行" }
  const symbols = { returned: "back", accepted: "check", rework: "back", unknown: "warning", failed: "warning", scheduled: "clock", review: "inbox" }
  return activity.length ? h("div", "event-stream", activity.slice(0, limit).map(a => {
    const t = tickets.get(a.ticketId)
    const by = a.actorName ?? a.submitterName ?? a.botName
    const glyph = a.actorName ? a.kind === "comment" ? "chat" : "edit" : a.kind === "human" ? "person" : "bot"
    const detail = a.actorName ? a.kind === "comment" ? "评论　" + a.body : a.body :
      (a.workflow ? a.workflow.steps[a.workflow.index].name : "第 " + a.generation + " 轮") + " · " + messages[a.status]
    return button([
      h("span", "timeline-dot " + (a.status || a.kind), icon(symbols[a.status] || glyph)),
      h("span", "grow", h("strong", "", t.title),
        h("small", "", by + " · " + detail)),
      h("time", { dateTime: a.updatedAt, className: "hint" }, stamp(a.updatedAt))],
    null, event => ctx.openTicket({ projectId: b.projectId, id: t.id }, "activity", event), "activity")
  })) : hint("创建工单后，协作和验收记录会显示在这里。")
}

export function activity(ctx) {
  return [h("div", "project-activity", h("h2", "", "执行与验收记录"), events(ctx))]
}

function metrics(ctx) {
  const { stats, projectId, boardColumns, ticketOrder } = ctx.board
  const counts = stats[projectId]
  const percent = counts.total ? Math.round(100 * counts.accepted / counts.total) + "%" : "—"
  return section(ctx, "progress", "工单进度", [
    progress(counts), boardColumns.map(({ id, name, stage, hidden }) => {
      const n = ticketOrder[id].ids.length
      if (hidden && !n) return null
      return button([h("i"), h("span", "grow truncate", name), hidden && h("small", "hint", "已隐藏"), h("strong", "", n)],
        null, () => {
          if (hidden) ctx.filters.mode = "list"
          showTickets(ctx, "column:" + id)
        }, "metric " + stage)
    })], h("span", "progress-percent", percent))
}

export function properties(ctx) {
  const { board: b, can, navigate, filters } = ctx
  const manage = can("manage")
  const compact = ctx.tab !== "overview"
  const edit = manage ? tool("编辑项目", "edit", () => projectForm(ctx), "edit-project")
    : h("span", { className: "read-only", title: "仅项目管理员可更改属性" }, icon("lock"), "只读")
  const field = key => projectField(ctx, key)
  const access = manage && button([icon("lock"), h("span", "grow", "成员与权限"), b.grants.length, icon("right")],
    null, () => navigate("access"), "resource")
  const flow = button([icon("workflow"), h("span", "grow", "工作流"), h("span", "truncate flow-name",
      b.workflows.find(f => f.id === b.workflowSettings.defaultId)?.name ?? "单人派工"), icon("right")],
    null, () => workflow(ctx), "resource")
  const aside = h("div", "project-aside")
  if (compact) {
    const extra = h("div", "more-fields", field("priority"), field("startDate"), flow, access)
    const more = button(["更多属性", icon("right")], null, () => {
      filters.moreProperties = !filters.moreProperties
      sync()
    }, "section-action")
    function sync() {
      extra.hidden = !filters.moreProperties
      more.setAttribute("aria-expanded", !extra.hidden)
    }
    sync()
    aside.classList.add("compact")
    aside.append(h("div", "row", projectName(ctx, true), edit),
      h("div", "quick-fields", ["status", "leadId", "targetDate"].map(key => projectField(ctx, key, true)), more),
      extra, h("div", "panel-description", projectText(ctx, "overview"),
        h("small", "", "v" + b.profiles[b.projectId].revision + " · 派工时可附加项目概述")), resources(ctx, true), metrics(ctx))
  } else {
    aside.append(section(ctx, "properties", "项目属性",
      [...["status", "priority", "leadId", "startDate", "targetDate"].map(field), flow, access], edit), metrics(ctx))
  }
  return h("aside", "properties", aside)
}
