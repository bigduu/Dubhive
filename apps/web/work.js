import { badge, block, button, choice, empty, field, h, hint, icon, select, stamp, submit, tool, warning } from "./ui.js"

const phases = {
  backlog: "待安排", scheduled: "已预约", queued: "排队中", running: "进行中", unknown: "待核对",
  review: "待验收", accepted: "已验收", rework: "已退回", failed: "未执行", cancelled: "已取消",
}
const lanes = [
  ["待安排", "backlog"], ["待执行", "queued", "scheduled"], ["进行中", "running", "unknown"],
  ["待验收", "review"], ["已验收", "accepted"],
]
const number = item => "D-" + String(item.number).padStart(3, "0")
const find = (list, id) => list.find(item => item.id === id)
const label = (b, ticket) => find(b.goals, ticket.goalId)?.title ?? "未归类"
const latest = (b, ticket) => b.assignments.findLast(a => a.ticketId === ticket.id)
const status = name => badge(phases[name], name)
const source = a => [a.botName + " v" + a.botRevision, a.deviceName, a.harness].join(" · ")

// Retries in the same dialog reuse an operation ID only for an unchanged command.
function receipt() {
  let payload, operationId
  return (path, data) => {
    const key = JSON.stringify([path, data])
    if (key !== payload) operationId = crypto.randomUUID()
    payload = key
    return { path, data: { ...data, operationId } }
  }
}

export function createGoal({ dialog, filters }) {
  dialog({
    title: "新建目标",
    fields: [field("目标名称", "title", { maxLength: 160, placeholder: "这次希望达成什么结果？" })],
    actions: [submit("创建目标")],
    onSubmit: values => ({ path: "goals", data: { title: values.get("title") }, success: "目标已创建",
      after: item => { filters.goalId = item.id } }),
  })
}

export function createTicket({ board, dialog, filters }, goalId) {
  const command = receipt()
  dialog({
    title: "新建工单", wide: true,
    fields: [
      field("工单标题", "title", { maxLength: 160, placeholder: "写下可独立交付的一件事" }),
      select("所属目标", "goalId", [["", "未归类"], ...board.goals.map(g => [g.id, g.title])],
        goalId ?? filters.goalId, false),
      field("任务描述", "description", { rows: 4, maxLength: 4000, optional: true, placeholder: "补充背景和工作范围" }),
      field("验收标准", "acceptance", { rows: 3, maxLength: 2000, placeholder: "说明要交付什么，以及如何验证" }),
    ],
    actions: [submit("创建工单")],
    onSubmit: values => ({
      ...command("tickets", { ...Object.fromEntries(values), goalId: values.get("goalId") || null }),
      success: "工单已创建", after: item => {
        if (filters.goalId !== item.goalId) filters.goalId = ""
        filters.status = ""
        filters.query = ""
      },
    }),
  })
}

function goals(ctx) {
  const { board: b, can, filters, navigate } = ctx
  const dispatch = can("dispatch")
  const groups = [...b.goals]
  if (b.tickets.some(t => !t.goalId)) groups.push({ id: null, title: "未归类" })
  return [
    block("项目目标", "进度按已验收的工单数计算。",
      dispatch && button("新建目标", "plus", () => createGoal(ctx), "primary", "new-goal")),
    groups.length ? h("div", "cards", groups.map(goal => {
      const tickets = b.tickets.filter(t => t.goalId === goal.id)
      const accepted = tickets.filter(t => t.status === "accepted").length
      const open = () => {
        Object.assign(filters, { goalId: goal.id || "none", status: "", query: "" })
        navigate("board")
      }
      return h("article", "panel goal-card",
        h("div", "row", icon("flag"), h("h3", "grow", goal.title),
          dispatch && tool("添加工单", "plus", () => createTicket(ctx, goal.id || ""))),
        h("progress", { "aria-label": "验收进度", max: Math.max(1, tickets.length), value: accepted }),
        h("div", "row", h("span", "hint grow", accepted + " / " + tickets.length + " 已验收"),
          button("查看工单", "arrow", open, "link")))
    })) : empty("target", "还没有项目目标", "可以先整理目标，也可以直接创建一张未归类工单。"),
  ]
}

function resources(data) {
  const lines = [
    ["Skill 指引", data.skills?.map(s => s.id + " v" + s.version)],
    ["MCP 连接", data.mcp?.map(m => m.id + "（" + m.tools.join("、") + "）")],
    ["附加知识", data.knowledge?.map(k => k.title + " v" + k.revision)],
    ["项目概述", data.overviewRevision ? ["v" + data.overviewRevision] : []],
  ]
  return lines.filter(([, items]) => items?.length)
    .map(([name, items]) => h("p", "hint", name + "　" + items.join("、")))
}

function bodyText(text) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g)
  return parts.map((part, index) => {
    if (index % 2 === 0) return part
    return part.startsWith("`") ? h("code", "", part.slice(1, -1)) : h("strong", "", part.slice(2, -2))
  })
}

function evidence(item) {
  const ids = h("details", "ids", h("summary", "", "执行记录"),
    h("code", "", "派工 ID　" + item.id),
    item.sessionId && h("code", "", "会话 ID　" + item.sessionId),
    h("code", "", "设备 ID　" + item.deviceId),
    hint("派工时间　" + stamp(item.createdAt)),
    item.runAt && hint("预约时间　" + stamp(item.runAt)))
  return h("article", "evidence",
    h("div", "row", h("h3", "grow", "第 " + item.generation + " 轮"), status(item.status)),
    h("p", "byline", source(item)), resources(item),
    item.notice && warning(item.notice),
    item.summary && h("div", "delivery prose", bodyText(item.summary)),
    item.decision && h("div", "decision",
      h("strong", "", item.decision === "accept" ? "验收通过" : "退回返工"),
      h("span", "hint", " · " + item.reviewer + " · " + stamp(item.reviewedAt)),
      item.note && h("p", "prose", item.note)),
    ids)
}

function prepare(ctx, previous) {
  const { board: b, navigate, can } = ctx
  const devices = b.devices.filter(d => !d.revoked)
  const bots = b.bots.filter(bot => find(devices, bot.deviceId))
  if (!bots.length) {
    const target = devices.length ? "bots" : "devices"
    return {
      fields: [warning(can("manage") ? "派工前请先绑定 Bot 和执行设备。" : "需要项目管理员绑定 Bot 和执行设备后才能派工。")],
      actions: can("manage") ? [button(devices.length ? "配置 Bot" : "注册设备", "arrow", () => navigate(target), "primary")] : [],
    }
  }
  const target = select("执行 Bot", "botId", [["", "选择 Bot 和执行位置"], ...bots.map(bot => {
    const device = find(devices, bot.deviceId)
    return [bot.id, bot.name + " v" + bot.revision + " · " + device.name + " · " + device.harness]
  })])
  const notes = b.knowledge.length ? h("fieldset", "choices",
    h("legend", "", "附加知识（可选，最多 8 条、合计 24 KB）"),
    b.knowledge.map(note => h("div", "note-choice",
      choice("knowledgeIds", note.id, false, note.title + " v" + note.revision),
      h("details", "", h("summary", "", "查看"), h("p", "prose", note.content))))) : null
  const scheduled = choice("scheduled", "yes", false, "指定时间派工")
  const date = field("预约时间（本机时区）", "runAt", { type: "datetime-local", step: 1 })
  const info = h("div", "stack")
  const send = submit("确认派工", "send", "dispatch")
  send.id = "dispatch"
  const update = () => {
    const bot = find(bots, target.querySelector("select").value)
    const later = scheduled.querySelector("input").checked
    date.hidden = date.querySelector("input").disabled = !later
    send.disabled = !bot
    send.replaceChildren(icon(later ? "clock" : "send"), later ? "确认预约" : "确认派工")
    info.replaceChildren()
    if (!bot) return
    const device = find(devices, bot.deviceId)
    info.append(h("div", "preview",
      h("div", "row", h("strong", "grow", device.name + " / " + device.workspace + " / " + device.harness),
        device.online ? badge("在线", "green") : badge("离线排队", "amber")),
      ...resources(bot),
      h("details", "", h("summary", "", "查看 Bot 指引"), h("p", "prose", bot.instructions)),
      previous && hint("将附带第 " + previous.generation + " 轮退回意见，不含该轮交付正文。"),
      hint("工单、指引和勾选的资料将发送至该设备。真实执行可能修改文件、调用模型并产生费用。")))
  }
  scheduled.onchange = target.onchange = update
  update()
  return {
    fields: [h("h3", "", "派工设置"), target, info,
      b.overview && h("div", "note-choice",
        choice("overview", "yes", false, "附加项目概述"),
        h("details", "", h("summary", "", "查看"), h("p", "prose", b.overview))),
      notes, scheduled, date,
      hint("从派工或预约时间起，1 小时内未开始的工单将退回待安排。")],
    actions: [send],
    payload: values => {
      const bot = find(bots, values.get("botId"))
      if (!bot) throw new Error("请选择 Bot。")
      const knowledgeIds = values.getAll("knowledgeIds")
      const knowledgeRevisions = Object.fromEntries(knowledgeIds.map(id => [id, find(b.knowledge, id).revision]))
      const data = { botId: bot.id, botRevision: bot.revision, knowledgeIds, knowledgeRevisions }
      if (values.has("overview")) data.overviewRevision = b.profiles[b.projectId].revision
      if (values.has("scheduled")) {
        const at = new Date(values.get("runAt"))
        if (!(at.getTime() > Date.now())) throw new Error("请选择未来的时间。")
        data.runAt = at.toISOString()
      }
      return data
    },
  }
}

export function detail(ctx, id) {
  const { board: b, dialog, can } = ctx
  const ticket = find(b.tickets, id)
  if (!ticket) return
  const history = b.assignments.filter(a => a.ticketId === id).reverse()
  const [last, ...prior] = history
  const current = ticket.status
  const waiting = ["scheduled", "queued"].includes(current)
  const device = last && find(b.devices, last.deviceId)
  const fields = [h("div", "row", status(current), h("span", "hint", label(b, ticket))),
    ticket.description && h("p", "prose", ticket.description),
    h("div", "requirements", h("h3", "", "验收标准"), h("p", "prose", ticket.acceptance))]
  if (waiting) fields.push(hint((last.runAt ? "预约 " + stamp(last.runAt) : "等待设备接单") +
    (device?.online ? "" : " · 设备离线") + (last.expiresAt ? " · 最晚开始 " + stamp(last.expiresAt) : "")))
  if (current === "unknown") fields.push(warning("请在原执行端核对任务状态。确认前不会重复派工。"))
  if (last) fields.push(evidence(last))
  const actions = []
  const prepareWork = current === "backlog" && can("dispatch")
  const config = prepareWork && prepare(ctx, history.find(a => a.status === "rework"))
  if (prepareWork) {
    fields.push(...config.fields)
    actions.push(...config.actions)
  } else if (waiting && can("dispatch")) {
    actions.push(submit(current === "scheduled" ? "取消预约" : "取消派工", "cross", "cancel", "light"))
  } else if (current === "review" && can("review")) {
    fields.push(field("验收意见（退回时必填）", "note", { rows: 3, required: false, maxLength: 2000, placeholder: "说明仍需改进的内容或验收结论" }))
    actions.push(submit("退回返工", "back", "rework", "light"), submit("验收通过", "check", "accept"))
  }
  if (prior.length) fields.push(h("details", "history", h("summary", "", "前 " + prior.length + " 轮交付记录"),
    prior.map(evidence)))
  const command = receipt()
  dialog({
    title: ticket.title, eyebrow: find(b.projects, b.projectId).name + "　/　" + number(ticket), drawer: true, fields, actions,
    watch: next => [find(next.tickets, id)?.version, latest(next, ticket),
      prepareWork && [next.profiles[next.projectId].revision, next.bots, next.knowledge, next.devices.map(item => [item.id, item.revoked])],
      waiting && find(next.devices, last.deviceId)?.online],
    live: (waiting || ["running", "unknown"].includes(current)) ? next => detail(next, id) : null,
    onSubmit: (data, action) => {
      if (!action) return
      const values = { version: ticket.version }
      if (action === "dispatch") Object.assign(values, config.payload(data))
      if (action === "accept" || action === "rework") {
        values.note = data.get("note").trim()
        if (!values.note && action === "rework") throw new Error("请说明退回返工的原因。")
        values.decision = action
        action = "review"
      }
      return { ...command("tickets/" + encodeURIComponent(id) + "/" + action, values),
        reopen: next => detail(next, id) }
    },
  })
}

function ticketCard(ctx, item) {
  const { board: b } = ctx
  const last = latest(b, item)
  const goal = find(b.goals, item.goalId)
  const issue = last && ["rework", "failed", "unknown"].includes(last.status)
  return h("button", { className: "ticket", type: "button", "data-ticket": item.id, onclick: () => detail(ctx, item.id) },
    h("div", "ticket-top", h("code", "", number(item)), status(last?.status ?? item.status)),
    h("strong", "", item.title),
    goal && h("div", "tag", icon("flag"), h("span", "truncate", goal.title)),
    issue && (last.notice || last.note) && h("div", "alert-text", last.notice || last.note),
    item.status === "scheduled" && h("div", "attachment", icon("clock"), stamp(item.runAt)),
    h("div", "ticket-meta", icon(last ? "bot" : "clock"),
      h("span", "truncate", last?.botName || stamp(item.createdAt)),
      last && h("span", "", "第 " + last.generation + " 轮")))
}

function boardView(ctx) {
  const { board: b, filters, can, navigate } = ctx
  const dispatch = can("dispatch")
  const create = () => createTicket(ctx)
  const goal = select("筛选目标", "goal", [["", "全部目标"], ["none", "未归类"], ...b.goals.map(g => [g.id, g.title])],
    filters.goalId, false).lastChild
  const phase = select("筛选状态", "status", [["", "所有状态"],
    ["lane:queued", "待执行（含预约）"], ["lane:running", "进行中（含待核对）"],
    ...lanes.flatMap(([, ...states]) => states.map(key => [key, phases[key]]))], filters.status, false).lastChild
  goal.setAttribute("aria-label", "筛选目标")
  phase.setAttribute("aria-label", "筛选状态")
  const input = h("input", { name: "ticketSearch", type: "search", placeholder: "搜索工单", "aria-label": "搜索工单", value: filters.query })
  const wrap = h("div")
  const layout = h("div", "segmented")
  function draw() {
    const term = input.value.toLocaleLowerCase().trim()
    Object.assign(filters, { query: input.value, goalId: goal.value, status: phase.value })
    const lane = lanes.find(([, key]) => phase.value === "lane:" + key)
    const items = [...b.tickets].reverse().filter(t =>
      (!goal.value || (t.goalId || "none") === goal.value) && (!phase.value || phase.value === t.status || lane?.includes(t.status)) &&
      (!term || (number(t) + " " + t.title + " " + t.description).toLocaleLowerCase().includes(term)))
    for (const btn of layout.children) btn.setAttribute("aria-pressed", String(btn.value === (filters.mode || "board")))
    if (!items.length) {
      const clear = () => { input.value = goal.value = phase.value = ""; draw() }
      wrap.replaceChildren(empty("search", "没有匹配的工单", null, button("清除筛选", "refresh", clear)))
      return
    }
    if (filters.mode === "list") {
      wrap.replaceChildren(h("div", "ticket-list panel", items.map(item => ticketCard(ctx, item))))
      return
    }
    const visible = lanes.filter(group => !phase.value || group === lane || group.includes(phase.value))
    wrap.replaceChildren(h("div", visible.length === 1 ? "lanes single" : "lanes", visible.map(([title, ...states]) => {
      const cards = items.filter(t => states.includes(t.status))
      return h("section", "lane " + states[0],
        h("div", "lane-head", h("span", "dot"), h("h3", "", title), h("span", "count", String(cards.length)),
          dispatch && states[0] === "backlog" && tool("添加工单", "plus", create)),
        cards.length ? cards.map(item => ticketCard(ctx, item)) : h("p", "lane-empty", "暂无工单"))
    })))
  }
  goal.onchange = phase.onchange = input.oninput = draw
  for (const [key, title] of [["board", "看板布局"], ["list", "列表布局"]]) {
    const btn = tool(title, key, () => { filters.mode = key; draw() })
    btn.value = key
    layout.append(btn)
  }
  const add = dispatch && button("新建工单", "plus", create, "primary", "new-ticket")
  if (!b.tickets.length) {
    return [h("section", "start panel", h("div", "start-copy",
      h("h2", "", "从第一张工单开始"),
      hint(dispatch ? "先写清交付内容和验收标准，稍后再选择 Bot 和执行时间。" : "项目还没有工单。"),
      h("div", "actions", add, dispatch && button("新建目标", "flag", () => createGoal(ctx), "light", "new-goal"))),
      icon("hive")),
    h("div", "cards", [["goals", "目标", "flag", b.goals], ["bots", "项目 Bot", "bot", b.bots],
      ["devices", "执行设备", "device", b.devices.filter(d => !d.revoked)]].map(([key, text, glyph, list]) =>
      h("button", { type: "button", className: "project-card panel", onclick: () => navigate(key) },
        h("div", "glyph", icon(glyph)), h("strong", "grow", text), String(list.length), icon("right"))))]
  }
  draw()
  const accepted = b.tickets.filter(t => t.status === "accepted").length
  return [h("div", "board-head",
    h("div", "filters", h("label", "search", icon("search"), input), goal, phase),
    h("span", "hint", accepted + " / " + b.tickets.length + " 已验收"), layout, add), wrap]
}

export function renderWork(ctx) {
  return ctx.tab === "goals" ? goals(ctx) : boardView(ctx)
}
