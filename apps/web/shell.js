import { settingsPages, searchHint } from "./preferences.js"
import { workspaceTicket } from "./ticket-entry.js"
import { scopeActions, ticketDestinations } from "./workspace-context.js"
import { activeClients } from "./client-groups.js"
import { ticketCode } from "./ticket-code.js"
import { renderWork } from "./work.js"
import { accountDialog } from "./account.js"
import { avatar, button, empty, h, hint, icon, stamp, tool } from "./ui.js"
import { phases } from "./work.js"
import { saveView, sidebarViews } from "./saved-views.js"

export const libraryTabs = {
  agents:["全部智能体","bot"], myAgents:["我的智能体","person"],
  runtimes:["运行时","device"], librarySkills:["Skills","skill"], mcp:["MCP","workflow"],
}
export const workspace = {
  ...libraryTabs, ...settingsPages, statistics:["统计","levels"],
  squads:["智能体小队","group"], rules:["自动化","clock"], automations:["无项目自动化","clock"],
  personal:["个人对话","chat"], documents:["知识库","doc"],
  notifications:["通知","bell"], workflows:["工作流","workflow"],
  views: ["全部视图", "stack"],
  created:["我创建的","new"], subscribed:["已订阅","bell"],
  unfiled:["无项目","inbox"], projects: ["全部项目", "portfolio"], inbox: ["待我验收", "inbox"], issues: ["全部工单", "tasks"],
  mine: ["我的工作", "person"], triage: ["待分配 · Triage", "triage"], checks: ["待核对", "warning"],
  running: ["运行中", "bot"], scheduled: ["已预约", "clock"], teams: ["成员与团队", "group"],
}
const code = row => ticketCode(row.number)
const point = row => h("span", { className: "point " + row.status, title: phases[row.status] })
const projectNames = b => new Map(b.projects.map(p => [p.id, p.name])).set(null,"无项目")

export function navigation(text, glyph, action, active) {
  const el = button(text, glyph, action, "nav-link")
  if (active) el.setAttribute("aria-current", "page")
  return el
}

function highlighted(text, term) {
  if (!term) return text
  const at = text.toLowerCase().indexOf(term.toLowerCase())
  if (at < 0) return text
  return [text.slice(0,at), h("mark","",text.slice(at,at+term.length)), text.slice(at+term.length)]
}

function ticketButton(names, row, action, term) {
  return button([point(row), h("code", "", code(row)), h("span","grow search-copy",
      h("span","truncate search-title",highlighted(row.title,term)),
      row.excerpt && h("span","search-excerpt", row.notice && "评论 · ",highlighted(row.excerpt,term))),
    h("span", "truncate result-context", names.get(row.projectId))], null, action, "result")
}

export function findWork(ctx, initial = "") {
  const { board: b, dialog, activate } = ctx
  const names = projectNames(b)
  const results = h("div", "results")
  const input = h("input", { type: "search", maxLength:120, placeholder: b.user.guest ? "搜索项目、工单和评论" : "搜索工单、评论、项目、智能体或文档",
    "aria-label": "搜索工作空间", value: initial })
  const open = fn => event => { ctx.closeModal(); fn(event) }
  let generation=0
  async function draw() {
    const term=input.value.trim(), revision=++generation
    const current=()=>revision===generation && input.isConnected
    results.replaceChildren()
    let data={projects:b.projects.slice(0,5),tickets:b.workIndex.slice(0,8),agents:[],documents:[]}
    if (term) {
      results.append(hint("正在搜索…"))
      await new Promise(done=>setTimeout(done,140))
      if (!current()) return
      try { data=await ctx.api("/search",{query:term}) }
      catch (error) {
        if (current()) results.replaceChildren(hint(error.message))
        return
      }
      if (!current()) return
      results.replaceChildren()
    }
    const {projects,tickets,agents,documents}=data
    const group=(title,rows,render)=>{
      if (rows.length) results.append(h("small","",title),...rows.map(render))
    }
    group(term?"工单":"最近更新",tickets,row=>ticketButton(names,row,open(event=>ctx.openTicket(row,"board",event)),term))
    group("项目",projects,p=>button(h("span","truncate",p.name),"folder",open(()=>activate(p.id)),"result"))
    group("智能体",agents,a=>button(h("span","truncate",a.name),"bot",open(async()=>{
      await ctx.navigate("agents")
      ctx.workspaceAgent(a.id)
    }),"result"))
    group("文档",documents,d=>button([h("span","truncate grow",d.title),
      h("span","truncate result-context",d.private?"仅自己":d.projectId?names.get(d.projectId):"工作空间")],"doc",
      open(()=>ctx.openDocument(d)),"result"))
    if (!results.childElementCount) results.append(hint(term ? "没有匹配的结果，试试工单编号或标题中的关键词。" :
      b.user.guest ? "暂无可搜索的项目或工单。" : "输入关键词搜索智能体或文档，也可以先创建一张工单。"))
    if (!term && !b.user.guest && !tickets.length) {
      results.append(button("新建工单","plus",open(ctx.newTicket),"result"))
    }
    results.scrollTop=0
  }
  let pending = draw()
  input.oninput = () => { pending=draw() }
  input.onkeydown = async event => {
    if (event.isComposing || !["Enter","ArrowDown"].includes(event.key)) return
    event.preventDefault()
    const revision = generation
    await pending
    if (!input.isConnected || revision !== generation || document.activeElement !== input) return
    const first=results.querySelector("button")
    if (event.key === "Enter") first?.click()
    else first?.focus()
  }
  results.onkeydown = event => {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return
    event.preventDefault()
    const rows = [...results.querySelectorAll("button")]
    const index = rows.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1)
    const target = rows[index] ?? input
    target.focus()
  }
  dialog({ title: "搜索工作空间", fields: [input, results], className: "finder",
    watch: next => [next.projects, next.workIndex], live: fresh => findWork(fresh, input.value) })
}

export function workList(ctx,topbar) {
  return renderWork(ctx,topbar)
}

function ticketLink(ctx, row, pinned = false) {
  const link = navigation([point(row), h("span", "truncate", row.title)], null,
    event => ctx.openTicket(row, "board", event), ctx.currentTicket === row.id)
  link.title = code(row) + " · " + row.title
  if (!pinned) link.dataset.railTicket = row.id
  return link
}

function pinnedTickets(ctx) {
  const rows = ctx.board.workIndex.filter(row => row.pinned)
  if (!rows.length) return []
  return [h("div","rail-label","已固定"),
    h("nav", { "aria-label":"已固定工单" }, rows.map(row => ticketLink(ctx, row, true)))]
}

function tree(ctx, project) {
  const { board: b, activate } = ctx
  const contexts = ticketDestinations(b)
  const groups = new Map(contexts.map(p => [p.id, []]))
  for (const item of b.workIndex) groups.get(item.projectId)?.push(item)
  const expanded = ctx.filters.expanded ??= new Set()
  return contexts.map(p => {
    const rows = groups.get(p.id)
    const unfiled = p.id === null
    const go = () => activate(p.id,unfiled ? "unfiled" : "board")
    const link = navigation(h("span", "truncate", p.name), unfiled ? "inbox" : "folder",
      unfiled ? go : () => activate(p.id), unfiled ? ctx.tab==="unfiled" : p.id === project?.id)
    link.title = p.name
    const create = !b.user.guest && scopeActions(b,p.id)?.dispatch &&
      tool(unfiled ? "新建无项目工单" : "在「" + p.name + "」中新建工单", "plus", () => {
        ctx.menu(false)
        workspaceTicket(ctx,p.id)
      })
    if (unfiled) {
      link.dataset.view = "unfiled"
      link.append(h("span","counter",String(rows.length)))
    } else link.dataset.project = p.id
    if (!rows.length) return create ? h("div","tree-row",link,create) : link
    const current = rows.findIndex(row => row.id === ctx.currentTicket)
    const visible = rows.slice(0, 5)
    if (current >= visible.length) visible[visible.length - 1] = rows[current]
    const children = h("div", { className: "branches", hidden: !expanded.has(p.id) },
      visible.map(row => ticketLink(ctx, row)),
      rows.length > 5 && button("查看全部 " + rows.length + " 张工单", null, go, "nav-link"))
    const toggle = tool("展开或收起「" + p.name + "」的工单", "right", () => {
      if (children.hidden) expanded.add(p.id)
      else expanded.delete(p.id)
      children.hidden = !children.hidden
      toggle.setAttribute("aria-expanded", String(!children.hidden))
    })
    toggle.setAttribute("aria-expanded", String(!children.hidden))
    return h("div", "branch", h("div", "tree-row", link, create, toggle), children)
  })
}

const teamView = tab => Object.hasOwn(libraryTabs,tab) || ["teams","squads","statistics"].includes(tab)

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
  const team = teamView(tab)
  const theme = tool(dark ? "切换到浅色" : "切换到深色", dark ? "sun" : "moon", ctx.toggleTheme, "theme")
  const settings = shortcut("个人设置","settings","preferences",()=>navigate("preferences"),Object.hasOwn(settingsPages,tab))
  if (b.user.guest) return [home, tool("搜索项目和工单"+searchHint(b), "search", () => findWork(ctx), "search-all"),
    h("span", "grow"), theme, settings, profile]
  return [home, tool("新建工单", "new", newTicket, "compose"), tool("搜索工作空间"+searchHint(b), "search", () => findWork(ctx), "search-all"),
    h("div", "dock-gap"),
    shortcut("工作", "tasks", "work", () => navigate("issues"), !team && !Object.hasOwn(settingsPages,tab) && !["personal","documents","rules","scheduled"].includes(tab)),
    shortcut("团队 · 智能体", "bot", "bots", () => navigate("agents"), team && tab!=="teams"),
    shortcut("个人对话", "chat", "chat", () => navigate("personal"), tab === "personal"),
    shortcut("知识库", "doc", "knowledge", () => navigate("documents"), tab === "documents"),
    shortcut("自动化", "clock", "rules", () => navigate("rules")),
    shortcut("已预约", "calendar", "scheduled", () => navigate("scheduled")),
    h("span", "grow"),
    theme, settings,
    b.user.admin && shortcut("成员与团队", "group", "teams", () => navigate("teams")), profile]
}

export function renderShell(ctx, project) {
  const { board: b, tab, navigate, newProject, menu } = ctx
  const nav = key => {
    const [name, glyph] = workspace[key]
    const el = navigation(name, glyph, () => {
      if (ctx.view?.saved) {
        const url = new URL(location.href)
        url.searchParams.delete("saved")
        if (key === tab) ctx.visit(url)
      }
      if (key === "triage") ctx.filters.triageScope = {}
      navigate(key)
    }, tab === key && !ctx.view?.saved)
    el.dataset.view = key
    return el
  }
  const rail = document.querySelector("#rail")
  const scroll = rail.scrollTop
  const inbox = nav("inbox")
  const notices = nav("notifications")
  if (b.notifications?.unread) notices.append(h("span", "counter", b.notifications.unread))
  const triage = nav("triage")
  if (b.triage?.length) triage.append(h("span", "counter", b.triage.length))
  const checks = nav("checks")
  checks.classList.add("needs-check")
  const pending = b.workIndex.filter(row => row.needsCheck).length
  if (pending) checks.append(h("span", "counter", pending))
  if (b.reviews.length) inbox.append(h("span", "counter", b.reviews.length))
  const isTeam = teamView(tab)
  if (Object.hasOwn(settingsPages,tab)) rail.replaceChildren(
    h("div","rail-head",h("strong","","设置"),tool("收起导航","panel",()=>menu(false))),
    h("div","rail-label","个人"),...Object.keys(settingsPages).map(nav),
    navigation("账户与登录","person",()=>accountDialog(ctx)),
    h("div","rail-label","工作"),nav(b.user.guest ? "projects" : "issues"))
  else if (b.user.guest) rail.replaceChildren(
    h("div","rail-head",h("strong","","项目访客"),tool("收起导航","panel",()=>menu(false))),
    nav("projects"),h("div","rail-label","已授权项目"),
    h("nav", { id:"projects", "aria-label":"切换项目" }, tree(ctx, project)))
  else if (isTeam) rail.replaceChildren(
    h("div","rail-head",h("strong","","团队"),tool("收起导航","panel",()=>menu(false))),
    h("div","rail-label","智能体",b.library?.canCreate && tool("新建智能体","plus",()=>ctx.libraryCreate("bot")) || null),
    nav("agents"),nav("myAgents"),nav("squads"),
    b.user.admin ? h("div","rail-label","成员") : h("span",{hidden:true}),
    ...(b.user.admin ? [nav("teams")] : []),
    h("div","rail-label","资源"),nav("workflows"),nav("librarySkills"),nav("runtimes"),nav("mcp"),nav("statistics"))
  else rail.replaceChildren(
    h("div", "rail-head", h("strong", "", "工作"), tool("收起导航", "panel", () => menu(false))),
    h("div", "rail-label", h("span", "", "收件箱"), tool("刷新", "refresh", ctx.refresh, "refresh")),
    notices, triage, inbox,
    ...b.reviews.slice(0, 3).map(row => button([point({status:"review"}), row.pendingReview && h("small","notice-gate","审查"), h("span", "truncate", row.title)],
      null, event => ctx.openReview(row, event), "nav-link preview-item")),
    checks, nav("workflows"), nav("rules"), ...pinnedTickets(ctx),
    h("div", "rail-label", "视图", tool("新建视图", "plus", () => saveView(ctx), "create-view")),
    h("nav", { "aria-label": "空间视图" }, sidebarViews(ctx,nav), nav("views")),
    h("div", "rail-label", "项目", tool("新建项目", "plus", newProject, "new-project")),
    h("nav", { id: "projects", "aria-label": "切换项目" }, tree(ctx, project),
      button("新建项目", "plus", newProject, "nav-link add-project")))
  rail.scrollTop = rail.dataset.team === String(isTeam) ? scroll : 0
  rail.dataset.team = String(isTeam)
  document.querySelector("#dock").replaceChildren(...dock(ctx).filter(Boolean))
  if (b.user.guest) {
    document.querySelector("#statusline").replaceChildren(
      h("span","row",icon("lock"),"项目访客 · 只读"),
      button("搜索项目和工单", "search", () => findWork(ctx), "status-action"))
    return
  }
  const active = activeClients(b.devices).filter(d => d.online).length
  document.querySelector("#statusline").replaceChildren(...[
    project && button(b.devices.length ? active + " 台设备在线" : "项目运行时", "device", () => navigate("devices"), "status-action"),
    button("搜索工作空间", "search", () => findWork(ctx), "status-action"),
    tool("最近更新的工单", "history", () => navigate("issues")),
  ].filter(Boolean))
}
