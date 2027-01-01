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
  runtimes:["执行环境","device"], librarySkills:["Skills","skill"], mcp:["MCP","workflow"],
}
export const workspace = {
  ...libraryTabs, ...settingsPages, statistics:["统计","levels"],
  squads:["智能体小队","group"], rules:["自动化","clock"], automations:["无项目自动化","clock"],
  personal:["个人对话","chat"], documents:["知识库","doc"],
  notifications:["通知","bell"], workflows:["工作流","workflow"],
  views: ["全部视图", "stack"],
  created:["我创建的","new"], subscribed:["已订阅","star"],
  unfiled:["无项目","inbox"], projects: ["全部项目", "portfolio"], inbox: ["待我验收", "inbox"], issues: ["全部工单", "tasks"],
  mine: ["我的工作", "person"], triage: ["待分配 · Triage", "triage"], checks: ["待核对", "warning"],
  running: ["运行中", "bot"], scheduled: ["已预约", "calendar"], teams: ["成员与团队", "group"],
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

function ticketLink(ctx, row) {
  const link = navigation([point(row), h("span", "truncate", row.title)], null,
    event => ctx.openTicket(row, "board", event), ctx.currentTicket === row.id)
  link.title = code(row) + " · " + row.title
  link.dataset.railTicket = row.id
  return link
}

function pinnedTickets(ctx) {
  const rows = ctx.board.workIndex.filter(row => row.pinned)
  if (!rows.length) return []
  return [h("div","rail-label","已固定"),
    h("nav", { "aria-label":"已固定工单" }, rows.map(row => ticketLink(ctx, row)))]
}

function tree(ctx, project) {
  const { board: b, activate } = ctx
  const contexts = ticketDestinations(b)
  const groups = new Map(contexts.map(p => [p.id, []]))
  for (const item of b.workIndex) groups.get(item.projectId)?.push(item)
  const expanded = ctx.filters.expanded ??= new Set()
  return contexts.map(p => {
    const all = groups.get(p.id)
    const rows = all.filter(row => !row.pinned)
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
      link.append(h("span","counter",String(all.length)))
    } else link.dataset.project = p.id
    if (!rows.length) return create ? h("div","tree-row",link,create) : link
    const current = rows.findIndex(row => row.id === ctx.currentTicket)
    const visible = rows.slice(0, 5)
    if (current >= visible.length) visible[visible.length - 1] = rows[current]
    const children = h("div", { className: "branches", hidden: !expanded.has(p.id) },
      visible.map(row => ticketLink(ctx, row)),
      rows.length > 5 && button("查看全部 " + all.length + " 张工单", null, go, "nav-link"))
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

// A section owns the second column. Individual destinations live in that
// column only. Reopening a section must not reset an active view or draft.
function sectionFor(tab) {
  if (Object.hasOwn(settingsPages, tab)) return "preferences"
  if (Object.hasOwn(libraryTabs, tab) || ["teams","squads","statistics"].includes(tab)) return "bots"
  if (tab === "personal") return "chat"
  if (tab === "documents") return "knowledge"
  return "work"
}

function dock(ctx, section) {
  const { board, navigate } = ctx
  const { user } = board
  const item = (id, label, glyph, action, description = label) => {
    const el = button(h("span", "", label), glyph, action, "dock-item", id)
    el.title = description
    el.setAttribute("aria-label", description)
    return el
  }
  function group(key, title, glyph, landing) {
    const active = section === key
    const el = item("dock-"+key, title, glyph, () => {
      if (active) return key === "chat" ? ctx.menu(false) : ctx.toggleMenu()
      if (key !== "chat") ctx.menu(true)
      navigate(landing)
    })
    el.dataset.section = key
    if (active) el.setAttribute("aria-current", "true")
    return el
  }
  const dark = document.documentElement.dataset.theme === "dark"
  const account = item("account", "账户", null, () => accountDialog(ctx), user.name + " · 账户")
  account.prepend(avatar(user))
  const search = user.guest ? "搜索项目和工单" : "搜索工作空间"
  return [
    h("div", {id:"workspace",title:"DubHive"},icon("logo")),
    !user.guest && item("compose","新建工单","new",ctx.newTicket),
    item("search-all","搜索","search",() => { ctx.menu(false); findWork(ctx) },search + searchHint(board)),
    h("div","dock-gap"),
    group("work","工作","briefcase",user.guest ? "projects" : "issues"),
    !user.guest && group("bots","团队","group","agents"),
    !user.guest && group("chat","对话","chat","personal"),
    !user.guest && group("knowledge","知识库","book","documents"),
    h("span","grow"),
    item("theme","主题",dark ? "sun" : "moon",ctx.toggleTheme,dark ? "切换到浅色" : "切换到深色"),
    group("preferences","设置","settings","preferences"),
    account,
  ]
}

function railHeader(title, menu) {
  return h("div","rail-head",h("strong","",title),tool("收起导航","panel",()=>menu(false)))
}

function workLinks(ctx, nav, project) {
  const {board:b} = ctx
  const counted = (key,count) => {
    const link = nav(key)
    if (count) link.append(h("span","counter",String(count)))
    return link
  }
  const projects = tree(ctx, project)
  return [
    railHeader("工作空间", ctx.menu),
    h("div","rail-label","收件箱",tool("刷新","refresh",ctx.refresh,"refresh")),
    counted("notifications", b.notifications?.unread),
    counted("triage", b.triage?.length),
    counted("inbox", b.reviews.length),
    counted("checks", b.workIndex.filter(row => row.needsCheck).length),
    ...pinnedTickets(ctx),
    h("div","rail-label","视图",tool("新建视图","plus",()=>saveView(ctx),"create-view")),
    h("nav",{"aria-label":"空间视图"},sidebarViews(ctx,nav), nav("views")),
    h("div","rail-label","流程"),
    nav("workflows"), nav("rules"),
    h("div","rail-label","项目",tool("新建项目","plus",ctx.newProject,"new-project")),
    h("nav",{id:"projects","aria-label":"切换项目"},projects),
  ]
}

function secondary(ctx, section, project) {
  const { board:b, tab, navigate, menu } = ctx
  const nav = key => {
    const [name,glyph] = workspace[key]
    const el = navigation(name,glyph,() => {
      if (ctx.view?.saved && key === tab) {
        const url = new URL(location.href)
        url.searchParams.delete("saved")
        ctx.visit(url)
      }
      if (key === "triage") ctx.filters.triageScope = {}
      navigate(key)
    }, tab === key && !ctx.view?.saved)
    el.dataset.view = key
    return el
  }
  if (section === "preferences") return [
    railHeader("个人设置",menu), ...Object.keys(settingsPages).map(nav),
  ]
  if (b.user.guest) return [
    railHeader("项目访客",menu),nav("projects"),h("div","rail-label","已授权项目"),
    h("nav",{id:"projects","aria-label":"切换项目"},tree(ctx,project)),
  ]
  if (section === "bots") return [
    railHeader("团队管理",menu),
    h("div","rail-label","智能体",!["agents","myAgents"].includes(tab) && b.library?.canCreate && tool("新建智能体","plus",()=>ctx.libraryCreate("bot"))),
    nav("agents"),nav("myAgents"),nav("squads"),
    h("div","rail-label","资源"), nav("runtimes"),nav("librarySkills"),nav("mcp"),
    h("div","rail-label","管理"),b.user.admin && nav("teams"),nav("statistics"),
  ]
  // The knowledge tree and personal history are rendered by their pages.
  if (section === "knowledge" || section === "chat") return []
  return workLinks(ctx,nav,project)
}

export function renderShell(ctx, project) {
  const {board:b,navigate} = ctx
  const section = sectionFor(ctx.tab)
  const rail = document.querySelector("#rail")
  const scroll = rail.dataset.section === section ? rail.scrollTop : 0
  rail.dataset.section = section
  if (section !== "knowledge") rail.replaceChildren(...secondary(ctx,section,project).filter(Boolean))
  rail.scrollTop = scroll
  document.querySelector("#dock").replaceChildren(...dock(ctx,section).filter(Boolean))
  if (b.user.guest) {
    document.querySelector("#statusline").replaceChildren(
      h("span","row",icon("lock"),"项目访客 · 只读"),
      button("搜索项目和工单", "search", () => findWork(ctx), "status-action"))
    return
  }
  const active = activeClients(b.devices).filter(d => d.online).length
  document.querySelector("#statusline").replaceChildren(...[
    project && button(b.devices.length ? active + " 台设备在线" : "项目执行设备", "device", () => navigate("devices"), "status-action"),
    button("搜索工作空间", "search", () => findWork(ctx), "status-action"),
    tool("最近更新的工单", "history", () => navigate("issues")),
  ].filter(Boolean))
}
