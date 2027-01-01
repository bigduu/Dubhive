import { deadline } from "./deadline.js"
import { accountDialog } from "./account.js"
import { avatar, button, empty, h, hint, icon, stamp, tool } from "./ui.js"
import { phases } from "./work.js"

export const workspace = {
  projects: ["全部项目", "portfolio"], inbox: ["待我验收", "inbox"], issues: ["全部工单", "tasks"],
  mine: ["我的工作", "person"], triage: ["待分配 · Triage", "triage"], checks: ["待核对", "warning"],
  running: ["运行中", "bot"], scheduled: ["已预约", "clock"], teams: ["成员与团队", "group"],
}
const code = row => "D-" + String(row.number).padStart(3, "0")
const point = row => h("span", { className: "point " + row.status, title: phases[row.status] })
const projectNames = b => new Map(b.projects.map(p => [p.id, p.name]))

export function navigation(text, glyph, action, active) {
  const el = button(text, glyph, action, "nav-link")
  if (active) el.setAttribute("aria-current", "page")
  return el
}

function ticketButton(ctx, names, row, action) {
  return button([point(row), h("code", "", code(row)), h("span", "truncate grow", row.title),
    h("span", "truncate result-context", names.get(row.projectId))], null, action ?? (() => ctx.openTicket(row)), "result")
}

export function findWork(ctx, initial = "") {
  const { board: b, dialog, activate } = ctx
  const names = projectNames(b)
  const results = h("div", "results")
  const input = h("input", { type: "search", placeholder: "按项目、工单、负责人或智能体搜索",
    "aria-label": "搜索工作空间", value: initial })
  const open = fn => event => { ctx.closeModal(); fn(event) }
  function draw() {
    const term = input.value.trim().toLocaleLowerCase()
    const matches = text => text.toLocaleLowerCase().includes(term)
    const projects = b.projects.filter(p => matches(p.name))
    const tickets = b.workIndex.filter(r => matches([code(r), r.title, r.botName, r.assigneeName, names.get(r.projectId)].join(" ")))
    results.replaceChildren()
    if (projects.length) results.append(h("small", "", "项目"), ...projects.map(p =>
      button(h("span", "truncate", p.name), "folder", open(() => activate(p.id)), "result")))
    if (tickets.length) results.append(h("small", "", term ? "工单" : "最近更新"),
      ...tickets.map(row => ticketButton(ctx, names, row, open(event => ctx.openTicket(row, "board", event)))))
    if (!results.childElementCount) results.append(hint(term ? "没有匹配的项目或工单" : "还没有项目"))
    results.scrollTop = 0
  }
  input.oninput = draw
  input.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === "Enter") { event.preventDefault(); results.querySelector("button")?.click() }
    if (event.key === "ArrowDown") results.querySelector("button")?.focus()
  }
  results.onkeydown = event => {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return
    event.preventDefault()
    const rows = [...results.querySelectorAll("button")]
    const index = rows.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1)
    const target = rows[index] ?? input
    target.focus()
  }
  draw()
  dialog({ title: "搜索工作空间", fields: [input, results], className: "finder",
    watch: next => [next.projects, next.workIndex], live: fresh => findWork(fresh, input.value) })
}

export function workList(ctx) {
  const { board: b, tab, openTicket } = ctx
  const names = projectNames(b)
  const rows = b.workIndex.filter(r => tab === "mine" ? r.assigneeId === b.user.id && r.status !== "accepted" :
    tab === "checks" ? r.needsCheck : tab === "issues" || r.status === tab)
  if (tab === "mine") rows.sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"))
  if (tab === "scheduled") rows.sort((a, b) => a.runAt.localeCompare(b.runAt))
  if (!rows.length) return [empty(workspace[tab][1], {
    mine: "没有指派给我的未完成工单", checks: "没有待核对的执行",
    issues: "暂无工单", scheduled: "没有已预约的工单", running: "没有正在执行的工单",
  }[tab], null, b.projects.some(p => b.projectActions[p.id].dispatch) &&
    button("新建工单", "plus", ctx.newTicket, "light"))]
  function time(row) {
    const due = deadline(row.dueDate, row.status)
    if (tab === "mine" && due) return h("time", { className: "work-deadline " + due.tone, title: row.dueDate, dateTime: row.dueDate }, due.label)
    if (tab === "checks") return h("small", "alert-text", row.stopRequestedAt ? "等待停止" : row.status === "unknown" ? "结果不明" : "设备离线")
    return h("time", "", stamp(tab === "scheduled" ? row.runAt : row.updatedAt))
  }
  return [h("div", "work-index", rows.map(row => h("button", {
    type: "button", className: "index-row", onclick: event => openTicket(row, tab, event),
  }, h("code", "", code(row)), h("span", "work-state", point(row), phases[row.status]),
  h("span", "truncate grow", row.title), h("span", "truncate", names.get(row.projectId)),
  h("span", "truncate", (row.status === "backlog" ? row.assigneeName : row.botName || row.assigneeName) || "未指派"), time(row))))]
}

function tree(ctx, project) {
  const { board: b, activate, openTicket } = ctx
  const groups = new Map(b.projects.map(p => [p.id, []]))
  for (const item of b.workIndex) groups.get(item.projectId).push(item)
  const expanded = ctx.filters.expanded ??= new Set()
  return b.projects.map(p => {
    const rows = groups.get(p.id)
    const link = navigation(h("span", "truncate", p.name), "folder", () => activate(p.id), p === project)
    link.title = p.name
    link.dataset.project = p.id
    if (!rows.length) return link
    const children = h("div", { className: "branches", hidden: !expanded.has(p.id) },
      rows.slice(0, 5).map(row => button([point(row), h("span", "truncate", row.title)],
        null, event => openTicket(row, "board", event), "nav-link")),
      rows.length > 5 && button("查看全部 " + rows.length + " 张工单", null, () => activate(p.id, "board"), "nav-link"))
    const toggle = tool("展开或收起「" + p.name + "」的工单", "right", () => {
      if (children.hidden) expanded.add(p.id)
      else expanded.delete(p.id)
      children.hidden = !children.hidden
      toggle.setAttribute("aria-expanded", String(!children.hidden))
    })
    toggle.setAttribute("aria-expanded", String(!children.hidden))
    return h("div", "branch", h("div", "tree-row", link, toggle), children)
  })
}

function dock(ctx) {
  const { board: b, tab, navigate, newTicket } = ctx
  const dark = document.documentElement.dataset.theme === "dark"
  const account = () => accountDialog(ctx)
  const profile = button(avatar(b.user), null, account, "tool", "account")
  profile.title = b.user.name + " · 账户"
  profile.setAttribute("aria-label", profile.title)
  const home = tool("Dubhive · 全部项目", "logo", () => navigate("projects"), "workspace")
  const shortcut = (label, glyph, key, go, selected = key === tab) => {
    const el = tool(label, glyph, () => { ctx.menu(false); go() }, "dock-" + key)
    if (selected) el.setAttribute("aria-current", "page")
    return el
  }
  const resource = (label, glyph, key) => shortcut(label, glyph, key, () => ctx.scope(key))
  return [home, tool("新建工单", "new", newTicket, "compose"), tool("搜索工作空间  ⌘ K", "search", () => findWork(ctx), "search-all"),
    h("div", "dock-gap"),
    shortcut("工作", "tasks", "work", () => ctx.menu(true), !["teams","bots","devices","knowledge","scheduled"].includes(tab)),
    resource("知识库", "doc", "knowledge"), resource("智能体", "bot", "bots"), resource("执行设备", "device", "devices"),
    shortcut("已预约", "clock", "scheduled", () => navigate("scheduled")),
    h("span", "grow"),
    tool(dark ? "切换到浅色" : "切换到深色", dark ? "sun" : "moon", ctx.toggleTheme, "theme"),
    b.user.admin && shortcut("成员与团队", "group", "teams", () => navigate("teams")), profile]
}

export function renderShell(ctx, project) {
  const { board: b, tab, navigate, newProject, menu } = ctx
  const nav = key => {
    const [name, glyph] = workspace[key]
    const el = navigation(name, glyph, () => navigate(key), tab === key)
    el.dataset.view = key
    return el
  }
  const rail = document.querySelector("#rail")
  const scroll = rail.scrollTop
  const inbox = nav("inbox")
  const triage = nav("triage")
  if (b.triage?.length) triage.append(h("span", "counter", b.triage.length))
  const checks = nav("checks")
  checks.classList.add("needs-check")
  const pending = b.workIndex.filter(row => row.needsCheck).length
  if (pending) checks.append(h("span", "counter", pending))
  if (b.reviews.length) inbox.append(h("span", "counter", b.reviews.length))
  rail.replaceChildren(
    h("div", "rail-head", h("strong", "", "工作"), tool("收起导航", "panel", () => menu(false))),
    h("div", "rail-label", h("span", "", "收件箱"), tool("刷新", "refresh", ctx.refresh, "refresh")),
    triage, inbox,
    ...b.reviews.slice(0, 3).map(row => button([point({status:"review"}), h("span", "truncate", row.title)],
      null, event => ctx.openReview(row, event), "nav-link preview-item")),
    checks,
    h("div", "rail-label", "视图", tool("新建工单", "plus", ctx.newTicket)),
    h("nav", { "aria-label": "空间视图" }, ...["projects", "issues", "mine", "running", "scheduled"].map(nav)),
    h("div", "rail-label", "项目", tool("新建项目", "plus", newProject, "new-project")),
    h("nav", { id: "projects", "aria-label": "切换项目" }, tree(ctx, project),
      button("新建项目", "plus", newProject, "nav-link add-project")))
  rail.scrollTop = scroll
  document.querySelector("#dock").replaceChildren(...dock(ctx).filter(Boolean))
  const active = b.devices.filter(d => !d.revoked && d.online).length
  document.querySelector("#statusline").replaceChildren(...[
    project && button(active + " 台设备在线", "device", () => navigate("devices"), "status-action"),
    button("搜索工作空间", "search", () => findWork(ctx), "status-action"),
    tool("最近更新的工单", "history", () => navigate("issues")),
  ].filter(Boolean))
}
