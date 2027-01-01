import { avatar, button, empty, executionLocation, h, hint, icon, stamp, tool } from "./ui.js"
import { harnessFor, harnessState, bindings } from "./harnesses.js"
import { settingsButton } from "./routing-settings.js"
import { versionOf } from "./skills.js"
import { phases } from "./work.js"
import { code } from "./ticket-edit.js"
import { builderControls } from "./agent-builder.js"
import { directoryTools } from "./collaboration.js"
import { accessSummary } from "./agent-access.js"

const address = (board, params) => "?" + new URLSearchParams({ project: board.projectId, ...params })
const href = (b, id) => address(b, { view:"bots", ...(id && { agent:id }) })
const activity = new Set(["running", "queued", "scheduled", "unknown", "review"])

function open(ctx, id) {
  const page = document.querySelector("#page")
  if (id && new URL(location.href).searchParams.has("agent")) {
    // A newly created copy replaces the source detail, preserving the way back to the directory.
    history.replaceState(history.state, "", href(ctx.board, id))
  } else if (id) {
    history.replaceState({ ...history.state, scrollTop:page.scrollTop }, "")
    history.pushState({ fromAgents:true }, "", href(ctx.board, id))
  } else if (history.state?.fromAgents) return history.back()
  else history.replaceState({}, "", href(ctx.board))
  ctx.redraw()
  page.scrollTop = 0
}

function records(board) {
  const devices = new Map(board.devices.map(d => [d.id, d]))
  const bound = bindings(board, { includeRestricted:true })
  const histories = new Map()
  for (const a of board.assignments) {
    if (!a.botId) continue
    if (!histories.has(a.botId)) histories.set(a.botId, [])
    histories.get(a.botId).push(a)
  }
  return board.bots.map(bot => {
    const device = devices.get(bot.deviceId)
    const harness = harnessFor(device, bot.harnessId)
    const usable = !bot.missingBinding && bound.has(bot.id)
    const status = !bot.deviceId ? "草稿" : !device || device.revoked ? "授权已撤销"
      : harness?.status !== "ready" ? harnessState(harness)[0] : !usable ? "需重新绑定"
      : device.online ? "设备在线" : "设备离线"
    const runs = (histories.get(bot.id) ?? []).reverse()
    const current = runs.find(a => a.status==="running") ?? runs.find(a => activity.has(a.status))
    return { bot, device, harness, usable, status, runs, current,
      key: !bot.deviceId ? "draft" : !usable ? "check" : device.online ? "online" : "offline" }
  })
}

const signal = r => h("span", { className:"agent-signal", "data-state":r.key }, r.status)
function card(ctx, r, studio, manage) {
  const { bot, device, harness, current, runs } = r
  const summary = current ? phases[current.status] : runs.length ? runs.length + " 次派工" : "暂无派工"
  const link = h("a", { className:"agent-open", href:href(ctx.board, bot.id), onclick:e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    open(ctx, bot.id)
  } }, avatar(bot), h("span", "agent-who", h("strong", "truncate", bot.name,
    bot.access && bot.access.mode !== "project" && h("span",{ className:"agent-lock",
      title:bot.canInvoke === false ? "无调用权限" : accessSummary(ctx.board,bot) }, icon("lock"))),
    bot.description && h("span", "truncate", bot.description)),
    h("span", "agent-host", h("span", "truncate", harness?.name ?? bot.harnessId ?? "尚未绑定"),
      device && h("span", "truncate", device.name)), signal(r),
    h("span", "agent-volume", summary))
  return h("article", { className:"agent-card", "data-agent-id":bot.id }, link,
    manage && !bot.shared && bot.canEdit!==false && h("div", "agent-tools", tool("复制智能体","copy",()=>studio({ source:bot })),
      tool("编辑智能体","edit",()=>studio({ bot }))))
}

function resources(b, { bot, device }) {
  const link = (title, label, key, revision) => h(key ? "a" : "div", {
    className:"agent-resource", href:key && address(b, { view:"skills", skill:key, ...(revision && { revision }) }),
  }, h("span","grow",title), h("small","",label), key && icon("right"))
  const shared = bot.projectSkills.map(ref => {
    const pinned = versionOf(b,ref)
    const latest = b.projectSkills.find(s=>s.id===ref.id)?.revision
    return link(pinned?.name ?? ref.id, "v" + ref.revision + (latest > ref.revision ? " · 有更新" : ""),
      pinned && ref.id, ref.revision)
  })
  const local = bot.skills.map(ref => {
    const skill = device?.skills.find(s=>s.id===ref.id && s.version===ref.version)
    return link(skill?.name ?? ref.id, ref.version, skill && !device.revoked && device.id+"/"+ref.id)
  })
  const mcp = bot.mcp.map(ref => h("div","agent-tools-list",
    h("strong","",device?.mcp.find(m=>m.id===ref.id)?.name ?? ref.id),
    h("div","",ref.tools.map(name=>h("code","",name)))))
  const section = (title, items) => items.length > 0 && h("section","agent-part",h("h3","",title),items)
  return [section("项目 Skill · 固定版本",shared),section("本地 Skill",local),section("MCP 工具",mcp)]
}

function recent(ctx, { bot, runs }) {
  const b = ctx.board
  const tickets = new Map(b.tickets.map(t => [t.id,t]))
  const rows = runs.filter(a => tickets.has(a.ticketId))
  const unique = Array.from(new Set(rows.map(a => a.ticketId)), id => tickets.get(id))
  const state = ctx.filters.agentHistory ??= new Map()
  const head = h("div","agent-switch")
  const body = h("div","agent-history")
  function refresh(mode) {
    state.set(bot.id, mode)
    const sessions = mode === "runs"
    for (const el of head.children) el.setAttribute("aria-pressed",String(el.value===mode))
    const entries = (sessions ? rows : unique).map(item => {
      const t = sessions ? tickets.get(item.ticketId) : item
      const parts = sessions ? ["第 " + item.generation + " 轮", item.workflow?.name, item.deviceName, item.harness] : []
      const target = sessions ? { href:address(b,{ view:"ticket",ticket:t.id,thread:item.thread?.id ?? item.id }),
        "data-agent-run":item.id } : { type:"button", "data-agent-ticket":t.id,
        onclick:e=>ctx.openTicket({ projectId:b.projectId, id:t.id }, "bots", e) }
      return h(sessions ? "a" : "button",{ className:"agent-job", ...target },
        h("code","",code(t)), h("span","agent-who",h("strong","truncate",t.title),
          sessions && h("span","truncate",parts.filter(Boolean).join(" · "))),
        h("span","",phases[item.status]),h("time","",stamp(item.updatedAt || item.createdAt)),icon("right"))
    })
    body.replaceChildren(...entries.slice(0,6))
    if (entries.length>6) body.append(h("details","agent-more",
      h("summary","","查看其余 "+(entries.length-6)+" 条"),entries.slice(6)))
  }
  for (const [key, title, count] of [["tickets","相关工单",unique.length],["runs","运行记录",rows.length]]) {
    const tab = button([title,h("small","",count)],null,()=>refresh(key),"agent-tab")
    tab.value = key
    head.append(tab)
  }
  refresh(state.get(bot.id) ?? "tickets")
  return h("section","agent-recent",head,body,!rows.length && hint("暂无派工记录"))
}

function detail(ctx, r, studio, connect, back) {
  const { board:b, can } = ctx
  const { bot, device, harness, usable } = r
  const manage = can("manage") && !bot.shared && bot.canEdit!==false
  const bind = () => b.devices.some(d=>!d.revoked) ? studio({ bot }) : connect(bot.id)
  const dispatch = usable && bot.canInvoke !== false && !device.git && can("dispatch") && !b.intake?.paused
  const note = device?.repositoryUnavailable ? "本机仓库批准已变更，请到项目 Git 仓库重新绑定，再保存关联工作流。" : bot.missingBinding ? "共享资源已撤销。请重新选择运行时、Skill 和 MCP 并保存。" : !usable ? !bot.deviceId ? "草稿需绑定设备和执行端后才能派工。"
    : device?.revoked ? "原设备已撤销，请重新绑定。" : harnessState(harness)[1] || "请重新核对执行端和 MCP 授权。"
    : device.git ? "此设备只接收 Git 工作流中的任务。" : b.intake?.paused ? "项目已暂停接单。"
    : !device.online ? "设备离线，派工后将等待设备上线。" : ""
  const fact = (name, value) => value && h("div","",h("dt","",name),h("dd","",value))
  return h("article",{id:"agent-detail","data-agent-id":bot.id},
    h("div","agent-top",button("全部智能体","back",back,"quiet","agent-back"),h("span","grow"),
      manage && tool("复制智能体","copy",()=>studio({ source:bot, after:(fresh,id)=>open(fresh,id) })),
      manage && tool("编辑智能体","edit",()=>studio({ bot })),
      !usable && manage && button("绑定设备","device",bind,"primary","agent-bind"),
      dispatch && ctx.openChat && button("发起对话","chat",()=>ctx.openChat(bot.id),"light","agent-chat"),
      dispatch && button("新建工单","plus",()=>ctx.createTicketForAgent(bot.id),"primary","agent-ticket")),
    h("header","agent-identity",avatar(bot),h("div","grow",
      h("div","row",h("h1","",bot.name),h("small","","v"+bot.revision),bot.shared && hint("来自工作空间授权")),bot.description && h("p","",bot.description))),
    h("div","agent-split",
      h("div","agent-main",recent(ctx,r),h("section","agent-part",h("h3","","工作指令"),h("p","prose",bot.instructions))),
      h("aside","agent-meta",h("section","agent-part",h("h3","","执行环境"),
        h("dl","",fact("状态",signal(r)),fact("调用范围",accessSummary(b,bot)),fact("设备",device && h("a",{
          className:"agent-resource",href:address(b,{ view:"devices",device:device.id })
        },device.name,icon("right"))),fact("执行端",harness?.name || bot.harnessId),
          fact("模型",bot.modelId || "执行端默认"),fact("工作区",device?.workspace),fact("执行位置",executionLocation(device)),fact("最近在线",stamp(device?.lastSeenAt))),
        bot.canInvoke === false && hint("你没有该智能体的调用权限。"),
        note && hint(note),!manage && hint(bot.shared || bot.canEdit===false ? "配置只读，修改请联系资源所有者。" : "配置只读，修改请联系项目管理员。")),
        resources(b,r))))
}

export function agentDirectory(ctx, studio, connect) {
  const { board:b, filters } = ctx
  const manage = ctx.can("manage")
  const all = records(b)
  const id = new URL(location.href).searchParams.get("agent")
  if (id) {
    const entry = all.find(r=>r.bot.id===id)
    const back = () => open(ctx)
    return [entry ? detail(ctx,entry,studio,connect,back) : empty("bot","当前项目中找不到这个智能体",
      "请检查项目和访问权限。",button("全部智能体","back",back))]
  }
  const library = button("工作空间智能体","bot",()=>ctx.navigate("agents"),"primary","workspace-agents")
  const create = manage && button("项目内新建","plus",()=>studio({}),"light","new-bot")
  const register = manage && !b.devices.some(d=>!d.revoked) && button("注册设备","device",()=>connect(),"light")
  const routing = settingsButton(ctx)
  if (!all.length) return [h("section","agent-empty",h("div","agent-symbol",icon("bot")),
    h("h2","",manage ? "为项目添加智能体" : "项目还没有智能体"),
    hint(manage ? "在工作空间创建智能体并授权给本项目，或直接在项目内创建。"
      : "请联系项目管理员创建智能体并绑定设备。"),manage && h("div","actions",library,create,register,routing))]
  const state = filters.agentList ??= { term:"", key:"all" }
  const search = h("input",{ id:"agent-search",name:"agentSearch",type:"search",value:state.term,
    placeholder:"搜索名称、简介或设备", "aria-label":"搜索智能体" })
  const tabs = h("div","agent-switch")
  const list = h("div","agent-list")
  function draw() {
    const query = state.term.trim().toLowerCase()
    const visible = all.filter(({bot,device,harness,key}) => (state.key==="all" || state.key===key) &&
      [bot.name,bot.description,device?.name,harness?.name].join(" ").toLowerCase().includes(query))
    for (const tab of tabs.children) tab.setAttribute("aria-pressed",String(tab.value===state.key))
    list.replaceChildren(...visible.map(r=>card(ctx,r,studio,manage)))
    if (!visible.length) list.append(empty("search","没有匹配的智能体",null,button("清除筛选","refresh",()=>{
      search.value = state.term = ""; state.key = "all"; draw()
    })))
  }
  for (const [key,label] of Object.entries({ all:"全部",online:"在线",offline:"离线",draft:"草稿",check:"需处理" })) {
    const count = key==="all" ? all.length : all.filter(r=>r.key===key).length
    if (!count && key!==state.key) continue
    const tab = button([label,h("small","",count)],null,()=>{state.key=key;draw()},"agent-tab")
    tab.value = key
    tabs.append(tab)
  }
  search.oninput = () => { state.term=search.value;draw() }
  draw()
  return [h("section",{id:"agent-directory"},
    h("div","agent-top",h("h1","grow","智能体"),directoryTools(ctx),manage && builderControls(ctx),routing,register,create,manage && library),
    h("div","agent-find",tabs,h("label","search",icon("search"),search)), list)]
}
