import { contextRoot, projectLabel } from "./workspace-context.js"
import { avatar, button, field, h, hint, icon, stamp, submit, tool, warning } from "./ui.js"
import { picker as agentPicker } from "./picker.js"
import { proposal } from "./agent-builder.js"
import { bindings } from "./harnesses.js"
import { execution } from "./live.js"
import { code } from "./ticket-code.js"
import { receipt } from "./command.js"

const states = { queued: "等待执行端", running: "正在回复", failed: "执行失败", unknown: "待核对" }
const modes = { new: "新会话", loaded: "已恢复原会话", resumed: "续接原会话" }
const active = chat => ["queued", "running"].includes(chat?.status)
const limit = (text, n) => [...text].slice(0, n).join("")

function ticketPreview(ctx, chat, turn) {
  const { board } = ctx
  const workspace = chat.projectId === null
  const project = board.projects.find(p => p.id === board.projectId)
  const command = receipt()
  const title = limit(turn.summary.trim().split("\n")[0].replace(/^#+\s*/, ""), 160)
  const description = limit(turn.summary, 4000)
  let ticketId
  ctx.dialog({
    eyebrow: workspace ? "工作空间 · 无项目" : project.name, title: "从回复创建工单",
    fields: [
      workspace ? warning("确认后，工作空间所有成员都能看到下面的工单内容。对话记录仍然仅你可见。")
        : hint("只有下面的内容会分享给项目成员。确认后，工单将按项目规则进入分配。"),
      field("标题", "title", { value: title, maxLength: 160 }),
      field("说明", "description", { value: description, optional: true, rows: 6, maxLength: 4000 }),
      description !== turn.summary && hint("回复较长，仅填入前 4,000 字。请核对后再分享。"),
      field("验收标准", "acceptance", { optional: true, rows: 3, maxLength: 2000 }),
    ],
    actions: [submit("确认创建并分享", "plus")],
    watch: next => workspace
      ? next.personal.find(group => group.projectId === null)?.chats.find(c => c.id === chat.id)?.revision
      : [next.triageSettings?.revision, next.chats.find(c => c.id === chat.id)?.revision],
    onSubmit(data) {
      return { ...command("chats/ticket", { chatId: chat.id, turnId: turn.id, ...Object.fromEntries(data),
          confirm: true, routingRevision: workspace ? undefined : board.triageSettings?.revision }),
        after: result => { ticketId = result.id }, success: workspace ? "已创建无项目工单" : "已创建项目工单",
        reopen: next => next.openTicket({ id: ticketId, projectId: workspace ? null : board.projectId }) }
    },
  })
}

function message(ctx, chat, turn) {
  const workspace = chat.projectId === null
  const ticket = !workspace && turn.ticketId && ctx.board.tickets.find(t => t.id === turn.ticketId)
  const draft = !workspace && ctx.can("manage") && turn.status === "completed" && turn.summary && proposal(turn.summary)
  const copy = tool("复制回复", "copy", async () => {
    try { await navigator.clipboard.writeText(turn.summary); ctx.toast("已复制回复") }
    catch { ctx.toast("无法访问剪贴板，请手动复制。") }
  })
  const share = workspace && turn.ticketId
    ? button("查看工单", "tasks", () => ctx.openTicket({ id: turn.ticketId, projectId: null }), "quiet")
    : ticket
    ? button(code(ticket) + " " + ticket.title, "tasks",
      () => ctx.openTicket({ id: ticket.id, projectId: ctx.board.projectId }), "quiet truncate")
    : !turn.ticketId && (workspace || ctx.can("dispatch")) && turn.status === "completed" &&
      button("转为工单", "new", () => ticketPreview(ctx, chat, turn), "quiet")
  return h("article", "chat-turn",
    h("div", "chat-question", turn.inspect && h("small", "row", icon("pulse"), "项目巡检"), turn.message),
    h("header", "row", avatar({ name: chat.botName }), h("strong", "truncate", chat.botName),
      h("span", "", states[turn.status] || modes[turn.sessionMode]), h("time", "", stamp(turn.createdAt))),
    turn.notice && warning(turn.notice),
    turn.progress && execution({ ...turn, startedAt: turn.createdAt }),
    draft ? h("section","prose",h("strong","",draft.name || "智能体草稿"),h("p","",draft.description),h("p","",draft.instructions)) :
    h("div", "prose", turn.summary || (!turn.progress && active(turn) && "…")),
    turn.summary && h("footer", "row", copy, share,
      draft && button("检查并创建","bot",()=>ctx.newAgent(null,draft),"quiet")))
}

function historyPane(rows, state, selected, choose, personal, canStart) {
  const header = h("header", "row", h("strong", "grow", personal ? "聊天" : "项目对话"),
    canStart && (personal || !state.collapsed) && tool("新建对话", personal ? "plus" : "new", () => choose(null), "chat-new"))
  if (!rows.length) {
    state.query = ""
    return h("aside", "chat-history", header, h("p", "chat-none", "暂无历史对话"))
  }
  const list = h("div", "chat-list")
  const search = h("input", { type: "search", name: "chatSearch", placeholder: personal ? "搜索对话、智能体或项目" : "搜索标题或智能体",
    "aria-label": "搜索对话", value: state.query })
  const tabs = [false, true].map(archived =>
    button(archived ? "已归档" : "最近", null, () => {
      state.archived = archived
      render()
    }, "quiet"))
  function render() {
    for (const [i, el] of tabs.entries()) el.setAttribute("aria-pressed", String(Boolean(i) === state.archived))
    const q = state.query.trim().toLocaleLowerCase()
    const chats = rows.filter(c => Boolean(c.archived) === state.archived &&
      [c.title, c.botName, c.projectName].join(" ").toLocaleLowerCase().includes(q))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    list.replaceChildren(...chats.map(c => {
      const item = button([avatar({ name: c.botName }),
        h("span", "grow",
          h("span", "row", c.pinned && icon("star"), h("span", "truncate", c.title)),
          h("small", "row", h("span", "grow truncate", [states[c.status] || c.botName, c.projectName].filter(Boolean).join(" · ")), stamp(c.updatedAt)))],
        null, () => choose(c), "chat-item")
      item.title = [c.title, c.botName, c.projectName].filter(Boolean).join(" · ")
      if (c === selected) item.setAttribute("aria-current", "true")
      return item
    }))
    if (chats.length) return
    const reset = () => {
      search.value = state.query = ""
      render()
      search.focus()
    }
    list.append(h("div", "chat-filter-empty",
      hint(q ? "没有匹配的对话" : state.archived ? "暂无归档" : "暂无最近对话"),
      q && button("清除搜索", "cross", reset, "quiet"),
      !q && state.archived && button("返回最近对话", "history", () => tabs[0].click(), "quiet"),
      !q && !state.archived && rows.length > 0 && button("查看归档", "inbox", () => tabs[1].click(), "quiet")))
  }
  search.oninput = () => { state.query = search.value; render() }
  render()
  return h("aside", "chat-history", header,
    h("label", "search", icon("search"), search), h("div", "row chat-tabs", tabs), list)
}

function conversation(ctx, chat, state) {
  const host = h("div", { className: "chat-scroll", "aria-live": "polite" })
  const cache = state.history
  const projectId = chat.projectId === null ? null : ctx.board.projectId
  const route = contextRoot(projectId)
  const show = turns => {
    const log = h("div", "chat-width", turns.map(turn => message(ctx, chat, turn)))
    host.replaceChildren(log)
    requestAnimationFrame(() => {
      if (host.isConnected) host.scrollTop = state.position ?? host.scrollHeight
    })
  }
  host.onscroll = () => {
    if (host.isConnected) state.position = host.scrollHeight - host.clientHeight - host.scrollTop < 32 ? null : host.scrollTop
  }
  if (cache?.id === chat.id && cache.projectId === projectId) {
    show(cache.turns)
    if (chat.revision === cache.revision && chat.progressSeq === cache.progressSeq) return host
  }
  else host.append(hint("正在读取对话…"))
  ctx.api(route + "/chats/" + chat.id + "/read", {}).then(({ turns }) => {
    if (!host.isConnected) return
    state.history = { projectId, id: chat.id, revision: chat.revision, progressSeq: chat.progressSeq, turns }
    show(turns)
  }).catch(error => {
    if (!host.isConnected) return
    state.history = null
    const inaccessible = [403, 404].includes(error.status)
    host.replaceChildren(h("div", "chat-empty", icon("warning"),
      h("h2", "", inaccessible ? "无法打开这段对话" : "读取对话失败"),
      hint(inaccessible ? "对话可能已移除，或当前账号没有访问权限。" : error.message),
      button("重新加载", "refresh", () => ctx.refresh(true))))
  })
  return host
}

export function projectChatAgents(board) {
  return [...bindings(board).values()].filter(b => !b.device.git)
}

export function chatPage(ctx) {
  const { board, filters } = ctx
  const scope = board.user.id + "/" + board.projectId
  const locationUrl = new URL(location.href)
  if (filters.chat?.scope !== scope) {
    const current = board.chats.find(c => c.id === locationUrl.searchParams.get("chat"))
    filters.chat = { scope, drafts: new Map(), query: "", archived: !!current?.archived, id: current?.id ?? null }
  }
  const state = filters.chat
  const can = ctx.can("dispatch")
  const bots = can ? projectChatAgents(board) : []
  state.collapsed ??= !!bots.length
  if (filters.resumeChat) {
    const row = board.chats.find(c => c.id === filters.resumeChat)
    delete filters.resumeChat
    if (row) Object.assign(state, { id: row.id, archived: row.archived, query: "", position: null, history: null })
  }
  if (filters.chatBotId) {
    state.id = null
    state.botId = filters.chatBotId
    state.archived = false
    state.focus = true
    state.query = ""
    state.history = null
    delete filters.chatBotId
  }
  const chat = board.chats.find(c => c.id === state.id)
  if (chat) locationUrl.searchParams.set("chat", chat.id)
  else locationUrl.searchParams.delete("chat")
  if (locationUrl.href !== location.href) window.history.replaceState(window.history.state, "", locationUrl)
  return chatSurface(ctx, state, board.chats, bots, chat)
}

// Project grants can expose the same agent under several different handles.
// Neither an unqualified bot id nor the last visited project identifies a recipient.
const agentKey = bot => [bot.projectId, bot.id, bot.revision].join("/")

function unavailableAgent(ctx) {
  const { library } = ctx.board
  const agents = library.items.filter(item => item.kind === "bot")
  const only = agents.length === 1 && agents[0].canEdit && agents[0]
  const manage = () => ctx.navigate("agents")
  const panel = (glyph, title, copy, label, action) =>
    h("div", "lib-intro chat-intro", h("div", "lib-icon", icon(glyph)), h("h2", "", title),
      hint(copy), button(label, glyph === "bot" ? "plus" : glyph, action, "primary"))
  if (!agents.length && library.canCreate) {
    return panel("bot", "还没有可以对话的智能体", "创建智能体后，可以和它讨论需求，再把回复整理成工单。",
      "新建智能体", () => ctx.libraryCreate("bot"))
  }
  if (only && !only.deviceId && library.canCreate) {
    return panel("device", "智能体需要绑定执行环境", "为「" + only.name + "」选择支持隔离工作目录的执行环境，即可开始对话。",
      "绑定执行环境", () => ctx.libraryCreate("bot", only))
  }
  return panel("lock", "暂无可用的对话智能体", "请为自己的智能体绑定执行环境，或请所有者开启「允许个人对话」。",
    "管理智能体", manage)
}

function projectAgentList(ctx, bots, select) {
  const search = h("input",{ type:"search", name:"leadSearch", placeholder:"搜索项目智能体", "aria-label":"搜索项目智能体" })
  const list = h("div","project-chat-agents")
  function draw() {
    const query=search.value.trim().toLowerCase()
    list.replaceChildren(...bots.filter(b=>[b.name,b.description].join(" ").toLowerCase().includes(query)).map(b=>
      button([avatar(b),h("strong","truncate",b.name),h("span","grow truncate",b.description || b.harness.name),icon("right")],
        null,()=>select(b.id),"project-chat-agent")))
    if (!list.childElementCount) list.append(hint("没有匹配的智能体"))
  }
  search.oninput=draw
  draw()
  return h("div","chat-empty project-chat-choose",
    h("h2","",ctx.board.projects.find(p=>p.id===ctx.board.projectId).name),
    hint("对话仅你可见，工单和概览由项目成员共享。"),
    h("strong","","选择对话智能体"),
    h("div","project-chat-options",search,list))
}

function welcome(bot, first, input, blocked, ctx) {
  const starters = bot?.starters?.map(({label,prompt})=>[label,prompt]) ?? [
    ["你能帮我做什么？", "简要介绍你擅长的工作和需要我提供的信息。"],
    ["建议第一个任务", "请推荐三个适合交给你的任务，并说明如何验收。"],
    ["把想法整理成工单草稿", "请帮我把下面的想法整理成工单草稿，列出目标、步骤和验收标准。"]
  ]
  function fill(text) {
    if (input.value.trim()) return ctx.toast("已保留当前草稿。清空后可使用开场建议。")
    input.value = text
    input.oninput()
    input.focus()
  }
  return h("div", "chat-empty",
    bot ? avatar(bot) : icon("chat"), h("h2", "", bot ? "与 " + bot.name + " 对话" : "和你的智能体对话"),
    bot?.description?.trim() && hint(bot.description),
    !bot ? hint(ctx.tab === "chat" ? "在上方选择一位项目智能体，工单由项目成员共享，消息只对你可见。" : "选择智能体，或先写下想讨论的内容。") :
      first && hint("可以先让它梳理需求、总结进展，或为你规划下一步。"),
    bot && !blocked && h("div", { className:"chat-starters", "aria-label":"对话开场建议" },
      starters.map(([label, text]) => {
        const row = button(h("span","truncate",label), "right", () => fill(text), "quiet")
        row.title = text
        return row
      })))
}

export function personalPage(ctx) {
  const { board, filters } = ctx
  const scope = board.user.id
  if (filters.personal?.scope !== scope) {
    filters.personal = { scope, drafts: new Map(), query: "", archived: false }
  }
  const state = filters.personal
  const start = filters.startConversation
  if (start) {
    delete filters.startConversation
    state.composing = true
    state.focus = true
    state.botId = agentKey({ ...start, projectId:null })
  }
  const names = new Map(board.projects.map(p => [p.id, projectLabel(p, board.projects)]))
  const rows = [], bots = []
  for (const { projectId, chats, bots: agents, leadBotId, paused } of board.personal) {
    const projectName = projectId === null ? "无项目" : names.get(projectId)
    for (const chat of chats) rows.push({ ...chat, projectId, projectName })
    for (const agent of agents) bots.push({ ...agent, projectId, projectName, lead: leadBotId === agent.id, paused })
  }
  const params = new URL(location.href).searchParams
  const id = params.get("chat")
  const project = params.get("project")
  const chat = id && (!project || board.projectId === project) && rows.find(c => c.id === id && c.projectId === project)
  const target = chat && project + "/" + id
  if (state.target !== target) {
    state.target = target
    state.position = state.history = null
    state.archived = !!chat?.archived
  }
  const allowed = new Set(board.personal.map(item => item.projectId))
  for (const [key, draft] of state.drafts) {
    if (draft.projectId !== undefined && !allowed.has(draft.projectId)) state.drafts.delete(key)
  }
  if (state.botId && !bots.some(bot => agentKey(bot) === state.botId)) state.botId = ""
  if (!state.botId && bots.length && !state.drafts.get("new/")?.message) {
    const owned = bots.filter(bot => bot.projectId === null)
    const choices = owned.length ? owned : bots
    const preferred = choices.filter(bot => bot.lead)
    state.botId = choices.length === 1 ? agentKey(choices[0]) :
      preferred.length === 1 ? agentKey(preferred[0]) : ""
  }
  return chatSurface(ctx, state, rows, bots, chat, true, id && !chat)
}

function chatSurface(ctx, state, rows, bots, chat, personal = false, missing = false) {
  const { board } = ctx
  const key = personal ? agentKey : bot => bot.id
  const selected = personal
    ? (chat ? agentKey({projectId:chat.projectId,id:chat.botId,revision:chat.botRevision}) : state.botId ?? "")
    : chat?.botId ?? state.botId ?? board.leadBotId ?? (bots.length === 1 ? bots[0].id : "")
  const bot = bots.find(b => key(b) === selected)
  const project = personal ? (chat || bot)?.projectId : board.projectId
  const can = personal ? !!board.personal.length : ctx.can("dispatch")
  const isLead = personal ? bot?.lead : board.leadBotId === selected && !!selected
  const draftId = chat ? project + "/" + chat.id : "new/" + selected
  if (!state.drafts.has(draftId)) state.drafts.set(draftId, { projectId: project, message: "", send: receipt() })
  const draft = state.drafts.get(draftId)
  const choose = row => {
    state.composing = !row
    state.id = row?.id
    state.position = null
    state.focus = true
    state.history = null
    if (personal) state.collapsed = false
    if (!row) {
      state.archived = false
      state.query = ""
      if (!personal) state.botId = null
      else if (bots.some(b => b.projectId === null)) state.botId = ""
    }
    if (personal) return ctx.selectInHub(row?.projectId ?? null, "chat", row?.id ?? null)
    ctx.redraw()
  }
  const history = historyPane(rows, state, chat, choose, personal, !!bots.length)
  const page = body => h("section", { id: "project-chat" }, history, body)
  if (personal && !chat) {
    if (missing) return page(h("div", "chat-empty", icon("warning"),
      h("h2", "", "无法打开这段对话"), hint("对话可能已移除，或当前账号没有访问权限。"),
      button(bots.length ? "开始新对话" : "返回聊天", bots.length ? "plus" : "arrow", () => choose(null))))
    if (!bots.length) return page(unavailableAgent(ctx))
    if (!rows.length && !state.composing) {
      return page(h("div", "chat-empty chat-prompt", icon("chat"), hint("选择一个对话，或点 + 新建"),
        button("开始新对话", "plus", () => choose(null), "primary")))
    }
  }
  if (!personal && !chat && !bots.length) {
    const manage = ctx.can("manage")
    return page(h("div", "chat-empty", icon(can ? "bot" : "lock"),
      h("h2", "", can ? "本项目暂无可对话的智能体" : "需要项目派工权限"),
      hint(!can ? "请联系项目管理员申请派工权限。" : manage
        ? "为项目授权一个已绑定执行环境的工作空间智能体，即可开始私密对话。"
        : "请联系项目管理员授权可对话的智能体。"),
      can && button("查看项目智能体", "bot", () => ctx.navigate("bots"), "primary")))
  }
  const toggle = tool("切换对话记录", "panel", () => {
    state.collapsed = !state.collapsed
    ctx.redraw()
  })
  toggle.setAttribute("aria-expanded", String(!state.collapsed))
  history.hidden = !!state.collapsed
  // Context choices come only from aliases the actor can use in both places.
  const workspaceBots = new Map(bots.filter(b => b.projectId === null).map(b => [b.id,b]))
  const choices = bots.filter(b => !b.projectId || !workspaceBots.has(b.workspaceBotId))
  const ownerBot = workspaceBots.get(bot?.workspaceBotId)
  const contexts = ownerBot && bots.filter(b => b.workspaceBotId === ownerBot.id)
  const select = id => {
    // A message only follows its first explicit recipient. Changing context
    // restores the other draft, including that project's inspect flag.
    if (personal && !selected && draft.message && !state.drafts.has("new/" + id)) {
      draft.projectId = bots.find(b => key(b) === id).projectId
      state.drafts.set("new/" + id, draft)
      state.drafts.delete(draftId)
    }
    state.botId = id
    state.focus = true
    ctx.redraw()
  }
  const picker = agentPicker("选择智能体", "chatAgent", [
    ...(!bot ? [["", "选择智能体"]] : []),
    ...choices.map(b => [key(b), [b.name, b.projectId && b.projectName, b.lead && "首选"].filter(Boolean).join(" · ")]),
  ], bot ? key(ownerBot || bot) : "", choices.length > 5)
  picker.classList.add("chat-agent-picker")
  const control = picker.lastChild
  control.id = "chat-agent"
  if (!bot) control.options[0].disabled = true
  control.onchange = () => select(control.value)
  let contextPicker
  if (!chat && contexts?.length > 1) {
    const scope = agentPicker("项目上下文", "chatContext", contexts.map(b => [key(b), b.projectName]), selected, contexts.length > 5)
    scope.classList.add("chat-agent-picker", "chat-context-picker")
    scope.lastChild.onchange = () => select(scope.lastChild.value)
    contextPicker = scope
  }
  const lead = bot && button(isLead ? "我的首选" : "设为首选", "star", () =>
    ctx.save({ path: "chats/lead", data: { botId: isLead ? null : bot.id, operationId: crypto.randomUUID() },
      success: isLead ? "已清除首选智能体" : project === null ? "已设为首选智能体" : "已设为项目首选智能体" }, project), "quiet chat-lead")
  if (lead) {
    lead.title = isLead ? "取消首选智能体" : project === null ? "仅用于我的无项目对话" : "仅用于我在此项目的新对话"
    lead.setAttribute("aria-pressed", String(isLead))
  }
  const update = (changes, after) => ctx.save({ path: "chats/update",
    data: { chatId: chat.id, revision: chat.revision, operationId: crypto.randomUUID(), ...changes }, after }, project)
  const choosing = !personal && !chat && !bot
  const head = h("header", "row chat-head", toggle,
    chat ? [h("strong", "truncate", chat.botName),
      personal && h("span", {className:"chat-scope truncate", title:chat.projectName}, chat.projectName)] :
      choosing ? h("strong","","项目对话") : bots.length ? [picker, contextPicker] : null,
    lead, h("span", "grow"),
    chat && tool(chat.pinned ? "取消置顶" : "置顶对话", chat.pinned ? "down" : "up",
      () => update({ pinned: !chat.pinned })),
    chat && tool(chat.archived ? "恢复对话" : "归档对话", chat.archived ? "history" : "inbox",
      () => update({ archived: !chat.archived }, () => { state.archived = !chat.archived })),
    state.collapsed && !choosing && !!bots.length && tool("新建对话", "plus", () => choose(null), "chat-new"))
  const input = h("textarea", { rows: 2, maxLength: 12000, value: draft.message, id: "chat-message",
    placeholder: bot ? "给 " + bot.name + " 发消息…" : "输入消息，Shift + Enter 换行", "aria-label": "消息", autoComplete: "off" })
  const send = submit("", "up")
  send.id = "chat-send"
  send.setAttribute("aria-label", "发送消息")
  const inspect = button("项目巡检", "pulse", () => {
    draft.inspect = !draft.inspect
    if (draft.inspect && !input.value.trim()) {
      draft.message = "请检查项目进展，找出逾期和阻塞的工单，列出优先处理的事项。"
    }
    state.focus = true
    ctx.redraw()
  }, "quiet")
  inspect.setAttribute("aria-pressed", String(!!draft.inspect))
  const composer = h("form", "chat-compose",
    draft.inspect && hint("发送时附上最多 50 张未完成工单的编号、标题、状态和截止日期。"),
    input, h("div", "row", bot && project !== null && inspect,
      h("small", "grow truncate", bot ? [bot.projectName, bot.device.name, bot.harness.name].filter(Boolean).join(" · ") :
        "发送前请选择智能体"), send))
  input.oninput = () => {
    draft.message = input.value
    send.disabled = !bot || !draft.message.trim()
  }
  input.oninput()
  input.onkeydown = event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      if (!send.disabled) composer.requestSubmit()
    }
  }
  composer.onsubmit = async event => {
    event.preventDefault()
    if (!bot || !draft.message.trim() || input.disabled) return
    send.disabled = input.disabled = true
    const data = { botId: bot.id, botRevision: chat?.botRevision ?? bot.revision, message: draft.message,
      ...(chat && { chatId: chat.id, revision: chat.revision }), ...(draft.inspect && { inspect: true }) }
    const ok = await ctx.save({ ...draft.send("chats/send", data), after: result => {
      state.id = result.id
      state.drafts.delete(draftId)
      state.query = ""
      state.archived = false
      state.position = null
      state.focus = true
      if (personal && !chat) ctx.selectInHub(project, "chat", result.id, { refresh: false })
    } }, project)
    if (!ok) send.disabled = input.disabled = false
  }
  const blocked = !can ? "需要项目派工权限才能发送消息。" :
    chat?.archived ? "恢复对话后可以继续。" :
    active(chat) ? states[chat.status] + "…" :
    (personal ? bot?.paused : board.intake?.paused) ? "项目已暂停接单。" :
    chat?.status === "failed" ? "本次回复失败，原对话已保留。可以新建对话重新提问。" :
    chat?.status === "unknown" ? "尚未确认执行结果，核对前请勿重复发送。" :
    chat && !bot ? "智能体不可用或调用权限已变更，历史消息仍可查看。" :
    !bot && (chat || !personal || !bots.length) ? "请选择可调用的智能体。" :
    chat && !chat.canSend ? "当前对话无法续接。请新建对话。" : null
  const content = chat ? conversation(ctx, chat, state) : choosing
    ? projectAgentList(ctx,bots,select) : welcome(bot, !rows.length, input, blocked, ctx)
  const status = blocked && chat && !active(chat) ? h("div", "chat-banner",
    icon(chat.archived ? "inbox" : "warning"), hint(blocked),
    chat.status === "failed" && !chat.archived && bots.length > 0 && button("新建对话", "plus", () => choose(null), "light"),
    !bot && button("管理智能体", "bot", () => ctx.navigate(personal ? "agents" : "bots"), "light")) : blocked && hint(blocked)
  const body = h("section", "chat-stage", head, content,
    h("div", "chat-width chat-bottom",
      choosing ? null : status || composer, h("small", "", "对话仅你可见。所选执行端会收到消息。")))
  const prior = document.querySelector("#chat-message")
  if (!blocked && (state.focus || (prior && document.activeElement === prior))) {
    const start = state.focus ? input.value.length : prior.selectionStart
    const end = state.focus ? start : prior.selectionEnd
    state.focus = false
    queueMicrotask(() => { if (input.isConnected) { input.focus(); input.setSelectionRange(start, end) } })
  }
  return page(body)
}
