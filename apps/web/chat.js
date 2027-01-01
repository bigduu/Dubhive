import { avatar, button, field, h, hint, icon, stamp, submit, tool, warning } from "./ui.js"
import { proposal } from "./agent-builder.js"
import { bindings } from "./harnesses.js"
import { execution } from "./live.js"
import { code, receipt } from "./ticket-edit.js"

const states = { queued: "等待执行端", running: "正在回复", failed: "执行失败", unknown: "待核对" }
const modes = { new: "新会话", loaded: "已恢复原会话", resumed: "续接原会话" }
const active = chat => ["queued", "running"].includes(chat?.status)
const limit = (text, n) => [...text].slice(0, n).join("")

function ticketPreview(ctx, chat, turn) {
  const { board } = ctx
  const project = board.projects.find(p => p.id === board.projectId)
  const command = receipt()
  const title = limit(turn.summary.trim().split("\n")[0].replace(/^#+\s*/, ""), 160)
  const description = limit(turn.summary, 4000)
  let ticketId
  ctx.dialog({
    eyebrow: project.name, title: "从回复创建工单",
    fields: [
      hint("只有下面的内容会分享给项目成员。确认后，工单将按项目规则进入分配。"),
      field("标题", "title", { value: title, maxLength: 160 }),
      field("说明", "description", { value: description, optional: true, rows: 6, maxLength: 4000 }),
      description !== turn.summary && hint("回复较长，仅填入前 4,000 字。请核对后再分享。"),
      field("验收标准", "acceptance", { optional: true, rows: 3, maxLength: 2000 }),
    ],
    actions: [submit("确认创建并分享", "plus")],
    watch: next => [next.triageSettings?.revision, next.chats.find(c => c.id === chat.id)?.revision],
    onSubmit(data) {
      return { ...command("chats/ticket", { chatId: chat.id, turnId: turn.id, ...Object.fromEntries(data),
          confirm: true, routingRevision: board.triageSettings?.revision }),
        after: result => { ticketId = result.id }, success: "已创建项目工单",
        reopen: next => next.openTicket({ id: ticketId, projectId: board.projectId }) }
    },
  })
}

function message(ctx, chat, turn) {
  const ticket = turn.ticketId && ctx.board.tickets.find(t => t.id === turn.ticketId)
  const draft = ctx.can("manage") && turn.status === "completed" && turn.summary && proposal(turn.summary)
  const copy = tool("复制回复", "copy", async () => {
    try { await navigator.clipboard.writeText(turn.summary); ctx.toast("已复制回复") }
    catch { ctx.toast("无法访问剪贴板，请手动复制。") }
  })
  const share = ticket
    ? button(code(ticket) + " " + ticket.title, "tasks",
      () => ctx.openTicket({ id: ticket.id, projectId: ctx.board.projectId }), "quiet truncate")
    : !turn.ticketId && ctx.can("dispatch") && turn.status === "completed" &&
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

function historyPane(ctx, state, selected, choose) {
  const list = h("div", "chat-list")
  const search = h("input", { type: "search", name: "chatSearch", placeholder: "搜索标题或智能体",
    "aria-label": "搜索对话", value: state.query })
  const tabs = [false, true].map(archived =>
    button(archived ? "已归档" : "最近", null, () => {
      state.archived = archived
      render()
    }, "quiet"))
  function render() {
    for (const [i, el] of tabs.entries()) el.setAttribute("aria-pressed", String(Boolean(i) === state.archived))
    const q = state.query.trim().toLocaleLowerCase()
    const chats = ctx.board.chats.filter(c => Boolean(c.archived) === state.archived &&
      (c.title + " " + c.botName).toLocaleLowerCase().includes(q))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    list.replaceChildren(...chats.map(c => {
      const item = button([avatar({ name: c.botName }),
        h("span", "grow",
          h("span", "row", c.pinned && icon("star"), h("span", "truncate", c.title)),
          h("small", "row", h("span", "grow truncate", states[c.status] || c.botName), stamp(c.updatedAt)))],
        null, () => choose(c.id), "chat-item")
      item.title = c.title
      if (c.id === selected?.id) item.setAttribute("aria-current", "true")
      return item
    }))
    if (!chats.length) list.append(hint(q ? "没有匹配的对话" : state.archived ? "暂无归档" : "还没有对话"))
  }
  search.oninput = () => { state.query = search.value; render() }
  render()
  return h("aside", "chat-history", h("header", "row", h("strong", "grow", "个人对话"),
    tool("新建对话", "new", () => choose(null), "chat-new")),
    h("label", "search", icon("search"), search), h("div", "row chat-tabs", tabs), list)
}

function conversation(ctx, chat, state) {
  const host = h("div", { className: "chat-scroll", "aria-live": "polite" })
  const cache = state.history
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
  if (cache?.id === chat.id) {
    show(cache.turns)
    if (chat.revision === cache.revision && chat.progressSeq === cache.progressSeq) return host
  }
  else host.append(hint("正在读取对话…"))
  ctx.api("/projects/" + ctx.board.projectId + "/chats/" + chat.id + "/read", {}).then(({ turns }) => {
    if (!host.isConnected) return
    state.history = { id: chat.id, revision: chat.revision, progressSeq: chat.progressSeq, turns }
    show(turns)
  }).catch(error => {
    if (!host.isConnected) return
    state.history = null
    host.replaceChildren(warning(error.message), button("重新加载", "refresh", ctx.redraw))
  })
  return host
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
  const bots = [...bindings(board).values()].filter(b => can && b.canInvoke !== false && !b.device.git)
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
  const selected = chat?.botId ?? state.botId ?? board.leadBotId ?? bots[0]?.id
  const bot = bots.find(b => b.id === selected)
  const isLead = board.leadBotId === selected && !!selected
  const draftId = chat?.id || "new/" + selected
  if (!state.drafts.has(draftId)) state.drafts.set(draftId, { message: "", send: receipt() })
  const draft = state.drafts.get(draftId)
  const choose = id => {
    state.id = id
    state.position = null
    state.focus = true
    state.history = null
    state.collapsed = false
    if (!id) {
      state.archived = false
      state.query = ""
      state.botId = null
    }
    ctx.redraw()
  }
  const history = historyPane(ctx, state, chat, choose)
  const toggle = tool("切换对话记录", "panel", () => {
    state.collapsed = !state.collapsed
    history.hidden = state.collapsed
  })
  history.hidden = !!state.collapsed
  const picker = h("select", { id: "chat-agent", "aria-label": "选择智能体" },
    !bot && new Option("选择智能体", "", true, true),
    bots.map(b => new Option(b.name, b.id, false, b.id === selected)))
  picker.onchange = () => { state.botId = picker.value; state.focus = true; ctx.redraw() }
  const lead = bot && button(isLead ? "我的首选" : "设为首选", "star", () =>
    ctx.save({ path: "chats/lead", data: { botId: isLead ? null : bot.id, operationId: crypto.randomUUID() },
      success: isLead ? "已清除首选智能体" : "新对话将默认使用 " + bot.name }), "quiet chat-lead")
  if (lead) {
    lead.title = isLead ? "取消首选智能体" : "仅用于我在此项目的新对话"
    lead.setAttribute("aria-pressed", String(isLead))
  }
  const update = (changes, after) => ctx.save({ path: "chats/update",
    data: { chatId: chat.id, revision: chat.revision, operationId: crypto.randomUUID(), ...changes }, after })
  const head = h("header", "row chat-head", toggle,
    chat ? h("strong", "truncate", chat.botName) : bots.length ? picker : null,
    lead, h("span", "grow"),
    chat && tool(chat.pinned ? "取消置顶" : "置顶对话", chat.pinned ? "down" : "up",
      () => update({ pinned: !chat.pinned })),
    chat && tool(chat.archived ? "恢复对话" : "归档对话", chat.archived ? "history" : "inbox",
      () => update({ archived: !chat.archived }, () => { state.archived = !chat.archived })),
    tool("开始新对话", "plus", () => choose(null)))
  const input = h("textarea", { rows: 2, maxLength: 12000, value: draft.message, id: "chat-message",
    placeholder: "输入消息，Shift + Enter 换行", "aria-label": "消息", autoComplete: "off" })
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
    input, h("div", "row", inspect,
      h("small", "grow truncate", bot && bot.device.name + " · " + bot.harness.name), send))
  input.oninput = () => {
    draft.message = input.value
    send.disabled = !draft.message.trim()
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
    } })
    if (!ok) send.disabled = input.disabled = false
  }
  const blocked = !can ? "需要项目派工权限才能发送消息。" :
    chat?.archived ? "恢复对话后可以继续。" :
    active(chat) ? states[chat.status] + "…" :
    board.intake?.paused ? "项目已暂停接单。" :
    chat && !bot ? "智能体不可用或调用权限已变更，历史消息仍可查看。" :
    !bot ? "请选择可调用的智能体。" :
    chat && !chat.canSend ? "当前对话无法续接。请新建对话。" : null
  const empty = h("div", "chat-empty",
    bot ? avatar(bot) : icon("chat"),
    h("h2", "", bot ? "和 " + bot.name + " 聊聊" : "新建对话"),
    hint(bot ? "讨论方案、检查项目进展，或从回复中创建工单。" :
      !can ? "请联系项目管理员申请派工权限。" :
      bots.length ? "先选择智能体。" : "需要有调用权限且绑定普通执行端的智能体。"),
    can && !bots.length && (ctx.can("manage")
      ? button("创建智能体", "plus", () => ctx.newAgent())
      : button("查看智能体", "bot", () => ctx.navigate("bots"))))
  const body = h("section", "chat-stage", head, chat ? conversation(ctx, chat, state) : empty,
    h("div", "chat-width chat-bottom",
      blocked ? hint(blocked) : composer, h("small", "", "对话仅你可见。所选执行端会收到消息。")))
  const prior = document.querySelector("#chat-message")
  if (!blocked && (state.focus || (prior && document.activeElement === prior))) {
    const start = state.focus ? input.value.length : prior.selectionStart
    const end = state.focus ? start : prior.selectionEnd
    state.focus = false
    queueMicrotask(() => { if (input.isConnected) { input.focus(); input.setSelectionRange(start, end) } })
  }
  return h("section", { id: "project-chat" }, history, body)
}
