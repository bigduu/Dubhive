import { badge, block, button, choice, empty, executionLocation, field, h, hint, icon, select, stamp, submit, tool, warning } from "./ui.js"
import { gitRecord, requiresRework, planPreview, runTimeline, stepLabel, workflowPicker } from "./runs.js"
import { execution, liveCard } from "./live.js"
import { laneControls } from "./columns.js"
import { popup } from "./popup.js"
import { movable } from "./dnd.js"
import { bindings } from "./harnesses.js"
import { sessionLabel, ticketThreads } from "./threads.js"
import { attributes, code as number, editTicket, humanDelivery, receipt, triageDecision } from "./ticket-edit.js"
import { runControls, intakeControls, runNotes } from "./control.js"
import { syncRouting } from "./routing.js"

export const phases = {
  handed_off: "已交接", returned: "自动打回", continued: "已继续", backlog: "待办", scheduled: "已预约", queued: "排队中", running: "进行中", unknown: "待核对",
  review: "待验收", accepted: "已验收", rework: "已退回", failed: "未执行", cancelled: "已取消",
  stopped: "已停止", resolved: "已核对",
}
const lanes = [
  ["待办", "backlog"], ["待执行", "queued", "scheduled"], ["进行中", "running", "unknown"],
  ["待验收", "review"], ["已验收", "accepted"],
]
const find = (list, id) => list.find(item => item.id === id)
const label = (b, ticket) => find(b.goals, ticket.goalId)?.title ?? "未归类"
const latest = (b, ticket) => b.assignments.findLast(a => a.ticketId === ticket.id)
const status = name => badge(phases[name], name)
export function ticketState(board, ticket) {
  if (ticket.status !== "backlog") return phases[ticket.status]
  return find(board.boardColumns, ticket.columnId ?? "backlog")?.name ?? phases.backlog
}
const source = a => [a.botName + " v" + a.botRevision, a.deviceName, a.harness].join(" · ")

export function createGoal({ dialog, filters }) {
  dialog({
    title: "新建目标",
    fields: [field("目标名称", "title", { maxLength: 160, placeholder: "这次希望达成什么结果？" })],
    actions: [submit("创建目标")],
    onSubmit: values => ({ path: "goals", data: { title: values.get("title") }, success: "目标已创建",
      after: item => { filters.goalId = item.id } }),
  })
}

export const createTicket = (ctx, goalId, columnId) => editTicket(ctx, null, { goalId, columnId })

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

// Keep code and agent output inert even when a delivery contains markup.
function delivery(text) {
  const parts = []
  const fence = /^```([^\n`]*?)\r?\n([\s\S]*?)^```[ \t]*\r?$/gm
  let start = 0
  for (const match of text.matchAll(fence)) {
    if (match.index > start) parts.push(prose(text.slice(start, match.index)))
    parts.push(h("pre", "delivery-code", h("code", "", match[2].trimEnd())))
    start = match.index + match[0].length
  }
  if (start < text.length) parts.push(prose(text.slice(start)))
  return parts
}

function prose(text) {
  const lines = text.split(/\r?\n/)
  const cells = line => /^\|.*\|$/.test(line?.trim()) ? line.trim().slice(1, -1).split("|").map(s => s.trim()) : []
  const parts = []
  let start = 0
  for (let i = 0; i + 2 < lines.length; i++) {
    const headers = cells(lines[i])
    if (headers.length < 2 || headers.length > 20) continue
    const rule = cells(lines[i + 1])
    if (headers.length !== rule.length || !rule.every(cell => /^:?-{3,}:?$/.test(cell))) continue
    const rows = []
    for (let j = i + 2; j < lines.length && rows.length < 200; j++) {
      const row = cells(lines[j])
      if (row.length !== rule.length) break
      rows.push(h("tr", "", row.map(value => h("td", "", bodyText(value)))))
    }
    if (!rows.length) continue
    if (i > start) parts.push(bodyText(lines.slice(start, i).join("\n")))
    parts.push(h("div", "delivery-table", h("table", "",
      h("thead", "", h("tr", "", headers.map(value => h("th", "", bodyText(value))))), h("tbody", "", rows))))
    i += rows.length + 1
    start = i + 1
  }
  parts.push(bodyText(lines.slice(start).join("\n")))
  return parts
}

function evidence(item) {
  const human = item.kind === "human"
  const snapshot = item.requirements
  const ids = h("details", "ids", h("summary", "", human ? "提交记录" : "执行记录"),
    h("code", "", (human ? "交付 ID　" : "派工 ID　") + item.id),
    item.sessionId && h("code", "", "会话 ID　" + item.sessionId),
    item.deviceId && h("code", "", "设备 ID　" + item.deviceId),
    hint((human ? "提交时间　" : "派工时间　") + stamp(item.createdAt)),
    item.runAt && hint("预约时间　" + stamp(item.runAt)))
  return h("article", { className: "evidence", "data-assignment": item.id, tabIndex: -1 },
    h("div", "row", h("h3", "grow", item.workflow ? stepLabel(item.workflow) + " · 交付记录" : "第 " + item.generation + " 轮"), status(item.status)),
    human ? h("p", "byline", "人工交付 · " + item.submitterName + " · " + stamp(item.createdAt))
      : h("p", "byline", [source(item), sessionLabel(item)].filter(Boolean).join(" · "), executionLocation(item)),
    resources(item),
    item.instruction && h("div", "decision", h("strong", "", "追加消息"), h("p", "prose", item.instruction)),
    item.notice && warning(item.notice), gitRecord(item), execution(item),
    !human && runNotes(item),
    item.summary && h("div", "delivery prose", delivery(item.summary)),
    human && item.source && h("div", "decision", h("strong", "", "交付依据"), h("p", "prose", item.source)),
    item.decision && h("div", "decision",
      h("strong", "", item.decision === "accept" ? "验收通过" : "退回返工"),
      h("span", "hint", " · " + item.reviewer + " · " + stamp(item.reviewedAt)),
      item.note && h("p", "prose", item.note)),
    snapshot && h("details", "ticket-snapshot", h("summary", "", "当时的工单要求 · v" + snapshot.version),
      h("strong", "", snapshot.title), snapshot.assigneeName && hint("负责人　" + snapshot.assigneeName),
      snapshot.dueDate && hint("截止日期　" + snapshot.dueDate),
      snapshot.description && h("p", "prose", snapshot.description),
      h("p", "prose", "验收标准　" + snapshot.acceptance)),
    ids)
}

function prepare(ctx, previous, ticket, move) {
  const { board: b, navigate, can } = ctx
  const devices = b.devices.filter(d => !d.revoked)
  const bots = bindings(b)
  const picker = workflowPicker(ctx, bots)
  const makeAgent = can("manage") && button("新建智能体", "plus", () => ctx.newAgent((fresh, id) => {
    if (fresh.tab !== "ticket" || move) detail(fresh, ticket.id, move)
    const field = document.querySelector('#modal[open] [name=botId], #ticket-detail [name=botId]')
    if (field && fresh.board.bots.find(b => b.id === id)?.deviceId) {
      const mode = field.form.elements.namedItem("workflowId")
      if (mode) mode.value = ""
      field.value = id
      field.dispatchEvent(new Event("change", { bubbles: true }))
    }
  }), "quiet", "dispatch-agent")
  if (!bots.size) {
    const target = devices.length ? "bots" : "devices"
    const configure = button(devices.length ? "配置智能体" : "注册设备", "arrow", () => navigate(target), "light")
    if (!move && ticket.canSubmit) return {
      fields: [h("div", "agent-empty", h("span", "hint grow", "可直接提交人工交付。" +
        (can("manage") ? "如需智能体执行，请先完成绑定。" : "项目暂无可用的智能体。")),
        can("manage") && configure, makeAgent)],
      actions: [],
    }
    return {
      fields: [warning(can("manage") ? "派工前需要将智能体绑定到可用的执行端。" : "请联系项目管理员绑定可用的执行端。"), makeAgent],
      actions: can("manage") ? [configure] : [],
    }
  }
  const direct = [...bots.values()].filter(bot => !bot.device.git)
  const target = select("执行智能体", "botId", [["", "选择智能体和执行位置"], ...direct.map(bot =>
    [bot.id, [bot.name + " v" + bot.revision, bot.harness.name, bot.device.machine, bot.device.name].filter(Boolean).join(" · ")])])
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
    const flow = picker.selected()
    const input = target.querySelector("select")
    input.disabled = target.hidden = !!flow
    const bot = bots.get(input.value)
    const later = scheduled.querySelector("input").checked
    date.hidden = date.querySelector("input").disabled = !later
    send.disabled = flow ? !picker.valid(flow) : !bot
    const title = later ? "确认预约" : "确认派工"
    send.replaceChildren(icon(later ? "clock" : "send"), flow ? title + " · " + flow.steps.length + " 步" : title)
    info.replaceChildren()
    if (flow) {
      info.append(planPreview(bots, flow, resources))
      if (previous) info.append(hint("本次仅附带上次退回意见，不转发上次交付。"))
      return
    }
    if (!bot) {
      if (!direct.length)
        info.append(hint("本项目只有 Git 设备。请从工作流库配置 Git 流程，或选择已绑定的 Git 工作流。"))
      return
    }
    const { device } = bot
    info.append(h("div", "preview",
      h("div", "row", h("strong", "grow", bot.harness.name + " / " + device.name + " / " + device.workspace),
        device.online ? badge("在线", "green") : badge("离线排队", "amber")),
      executionLocation(device), ...resources(bot),
      h("details", "", h("summary", "", "查看智能体指引"), h("p", "prose", bot.instructions)),
      previous && hint("将附带第 " + previous.generation + " 轮退回意见，不含该轮交付正文。"),
      hint("工单、指引和勾选的资料将发送至该设备。真实执行可能修改文件、调用模型并产生费用。")))
  }
  scheduled.onchange = target.onchange = picker.selector.onchange = update
  update()
  return {
    fields: [h("div", "row", h("h3", "grow", "派工设置"), picker.manage, makeAgent), picker.field, target, info,
      b.overview && h("div", "note-choice",
        choice("overview", "yes", false, "附加项目概述"),
        h("details", "", h("summary", "", "查看"), h("p", "prose", b.overview))),
      notes, scheduled, date,
      hint("从派工或预约时间起，1 小时内未开始的工单将退回待办。")],
    actions: [send],
    payload: values => {
      const flow = picker.selected()
      const bot = bots.get(values.get("botId"))
      if (!flow && !bot) throw new Error("请选择智能体。")
      if (flow && !picker.valid(flow)) throw new Error("请更新工作流绑定。")
      const knowledgeIds = values.getAll("knowledgeIds")
      const knowledgeRevisions = Object.fromEntries(knowledgeIds.map(id => [id, find(b.knowledge, id).revision]))
      const selection = flow ? { workflowId: flow.id, workflowRevision: flow.revision }
        : { botId: bot.id, botRevision: bot.revision }
      const data = { ...selection, knowledgeIds, knowledgeRevisions }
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

export function detail(ctx, id, move) {
  const config = ticketActions(ctx, id, move)
  if (!config) return
  if (!move) {
    const open = () => ctx.openTicket({ projectId: ctx.board.projectId, id })
    config.expand = tool("打开工单详情", "expand", open)
    if (config.threads) config.fields[0].append(button("查看会话", "chat", async () => {
      await open()
      document.querySelector("#ticket-sessions")?.click()
    }, "quiet"))
  }
  ctx.dialog(config)
}

export function ticketActions(ctx, id, move) {
  const { board: b, can } = ctx
  const ticket = find(b.tickets, id)
  if (!ticket) return
  const history = b.assignments.filter(a => a.ticketId === id).reverse()
  const [last, ...older] = history
  const sameRun = a => last.workflow && a.workflow?.runId === last.workflow.runId
  const prior = older.filter(a => !sameRun(a))
  const current = ticket.status
  const waiting = ["scheduled", "queued"].includes(current)
  const device = last && find(b.devices, last.deviceId)
  const preconditions = (ticket.dependencyIds ?? []).map(id => find(b.tickets, id)).filter(Boolean)
  const blocked = !!ticket.blockedBy?.length
  const ready = ticket.acceptance?.trim() && !blocked
  const fields = [h("div", "row issue-labels", badge(ticketState(b, ticket), current), h("span", "hint grow", label(b, ticket)),
    !move && ticket.canEdit && !ticket.assigneeId && button(ticket.needsTriage ? "留在待办" : "送回待分配", "triage",
      () => ctx.save({ ...triageDecision(ticket, ticket.needsTriage ? "defer" : "return"), after: ctx.closeModal }), "quiet",
      ticket.needsTriage ? "defer-triage" : "return-triage"),
    !move && ticket.canEdit && button("编辑工单", "edit", () => editTicket(ctx, ticket), "quiet", "edit-ticket")),
    attributes(ticket),
    !move && h("div", { className: "ticket-routing", hidden: true }),
    ticket.description && h("p", "prose", ticket.description),
    preconditions.length > 0 && h("div", "prerequisites", h("h3", "", "前置工单"),
      preconditions.map(t => button([h("code", "", number(t)), h("span", "truncate grow", t.title), ticketState(b, t)],
        t.status === "accepted" ? "accept" : "lock", event => ctx.openTicket({ projectId: b.projectId, id: t.id }, "board", event), "quiet"))),
    h("div", "requirements", h("h3", "", "验收标准"), ticket.acceptance
      ? h("p", "prose", ticket.acceptance) : hint("待补充。派工或提交人工交付前需填写验收标准。"))]
  if (blocked) fields.push(warning("还有 " + ticket.blockedBy.length + " 张前置工单未通过验收，暂不能派工或交付。"))
  if (b.intake?.paused && (waiting || current === "backlog")) {
    fields.push(warning("项目已暂停接单。新派工仍会排队，恢复接单前设备不会领取，排队时限不变。"))
  }
  if (waiting) fields.push(hint((last.runAt ? "预约 " + stamp(last.runAt) : "等待设备接单") +
    (device?.online ? "" : " · 设备离线") + (last.expiresAt ? " · 最晚开始 " + stamp(last.expiresAt) : "")))
  if (current === "unknown") fields.push(warning("请在原执行端核对任务状态。确认前不会重复派工。"))
  if (last?.workflow) fields.push(runTimeline(last, older.filter(sameRun), evidence, phases))
  if (last) fields.push(evidence(last))
  if (move?.columnId) fields.push(hint("确认后移至「" + move.label + "」。"))
  if (move?.action === "dispatch" && ready) fields.push(hint("确认派工后进入待执行，设备接单后自动转为进行中。"))
  const actions = []
  const prepareWork = current === "backlog" && can("dispatch") && !!ready
  const config = prepareWork && prepare(ctx, history.find(a => a.status === "rework"), ticket, move)
  if (!move && ["running", "unknown"].includes(current)) {
    const control = runControls(ctx, ticket, last)
    if (control) actions.push(control)
  }
  if (!move && ticket.canSubmit) {
    const send = button("提交人工交付", "person", () => humanDelivery(ctx, ticket), config.payload ? "light" : "primary", "submit-human")
    send.disabled = !ready
    actions.push(send)
  } else if (!move && current === "backlog" && can("dispatch") && ticket.assigneeName && ticket.assigneeId !== b.user.id)
    fields.push(hint("人工交付由负责人「" + ticket.assigneeName + "」提交。"))
  if (prepareWork) {
    fields.push(...config.fields)
    actions.push(...config.actions)
  } else if (waiting && can("dispatch")) {
    const cancel = current === "scheduled" ? "取消预约" : "取消派工"
    actions.push(submit(move ? "确认" + cancel : cancel, "cross", "cancel", "light"))
  } else if (["running", "unknown"].includes(current) && can("dispatch") && last?.workflow &&
    !last.handoffStopped && (last.workflow.index + 1 < last.workflow.steps.length ||
      last.workflow.steps[last.workflow.index].onFailure != null)) {
    actions.push(h("details", "stop-handoff", h("summary", "", "停止后续交接"),
      hint("当前智能体会继续执行。收到交付后将转给人核对，不再启动后续步骤。"),
      submit("确认停止交接", null, "stop", "light")))
  } else if (current === "review" && can("review")) {
    const blocked = requiresRework(last)
    if (blocked) fields.push(warning("Git 工作流尚未通过。请核对记录，填写意见并退回返工。"))
    else if (last.handoffStopped) fields.push(warning("流程提前停止。若要人工验收通过，请在意见中说明原因。"))
    fields.push(field(move?.action === "rework" ? "返工意见" : move ? "验收意见" : last.handoffStopped ? "处理意见（必填）" : "验收意见（退回时必填）",
      "note", { rows: 3, required: move?.action === "rework" || !!last.handoffStopped, maxLength: 2000, placeholder: "说明仍需改进的内容或验收结论" }))
    if (move?.action !== "accept") actions.push(submit(move ? "确认退回返工" : "退回返工", "back", "rework", move ? "primary" : "light"))
    if (!blocked && move?.action !== "rework") actions.push(submit(move ? "确认验收通过" : "验收通过", "check", "accept"))
  }
  if (prior.length) fields.push(h("details", "history", h("summary", "", "更早的交付记录 · " + prior.length),
    prior.map(evidence)))
  const command = receipt()
  const agentHistory = history.filter(a => a.kind !== "human")
  return {
    title: ticket.title, eyebrow: find(b.projects, b.projectId).name + "　/　" + number(ticket), drawer: true, fields, actions,
    init: form => syncRouting(ctx, ticket, form),
    sync: (fresh, form) => syncRouting(fresh, ticket, form),
    threads: agentHistory.length ? (form, previous) => ticketThreads(ctx, ticket, form, previous, agentHistory.toReversed(), phases, delivery) : null,
    watch: next => [find(next.tickets, id), latest(next, ticket),
      preconditions.map(row => find(next.tickets, row.id)?.version),
      next.assignments.find(a => a.ticketId === id && a.canContinue)?.id,
      prepareWork && [next.profiles[next.projectId].revision, next.bots, next.knowledge, next.workflows, next.workflowSettings,
        next.devices.map(item => [item.id, item.revoked, item.defaultHarnessId, item.harnesses])],
      (waiting || current === "running") && find(next.devices, last.deviceId)?.online,
      (waiting || current === "backlog") && next.intake?.revision, (move?.columnId || current === "backlog") && next.boardColumns],
    live: !move && (waiting || ["running", "unknown"].includes(current)) ? next => detail(next, id) : null,
    onSubmit: (data, action) => {
      if (!action || (move && action !== move.action)) return
      const values = { version: ticket.version }
      if (move?.columnId && (action === "cancel" || action === "rework")) values.columnId = move.columnId
      if (action === "dispatch") {
        if (!config.payload) return
        Object.assign(values, config.payload(data))
      }
      if (action === "accept" || action === "rework") {
        values.note = data.get("note").trim()
        if (!values.note && action === "rework") throw new Error("请说明退回返工的原因。")
        values.decision = action
        action = "review"
      }
      return { ...command("tickets/" + encodeURIComponent(id) + "/" + action, values),
        reopen: next => detail(next, id) }
    },
  }
}

function ticketCard(ctx, item) {
  const { board: b } = ctx
  const last = latest(b, item)
  const goal = find(b.goals, item.goalId)
  const issue = last && ["rework", "failed", "unknown", "cancelled", "stopped", "resolved"].includes(last.status)
  return h("button", { className: "ticket", type: "button", "data-ticket": item.id,
    onclick: event => ctx.openTicket({ id: item.id, projectId: b.projectId }, "board", event) },
    h("div", "ticket-top", h("code", "", number(item)), badge(ticketState(b, item), item.status)),
    h("strong", "", item.title),
    attributes(item),
    last?.workflow && h("div", "tag run-tag", icon("workflow"), h("span", "truncate", last.workflow.name + " · " + stepLabel(last.workflow))),
    goal && h("div", "tag", icon("flag"), h("span", "truncate", goal.title)),
    issue && h("div", "alert-text", [phases[last.status], last.notice || last.note].filter(Boolean).join(" · ")),
    item.status === "scheduled" && h("div", "attachment", icon("clock"), stamp(item.runAt)),
    last?.status === "running" && liveCard(last),
    h("div", "ticket-meta", icon(last?.kind === "human" ? "person" : last ? "bot" : "clock"),
      h("span", "truncate", last?.kind === "human" && last.submitterId === item.assigneeId ? "人工交付" :
        last ? [last.botName, last.harnessId && last.harness].filter(Boolean).join(" · ") : stamp(item.createdAt)),
      last && !last.workflow && h("span", "", "第 " + last.generation + " 轮")))
}

function boardView(ctx) {
  const { board: b, filters, can } = ctx
  const dispatch = can("dispatch")
  const goal = select("筛选目标", "goal", [["", "全部目标"], ["none", "未归类"], ...b.goals.map(g => [g.id, g.title])],
    filters.goalId, false).lastChild
  const phase = select("筛选状态", "status", [["", "所有状态"],
    ...b.boardColumns.map(c => ["column:" + c.id, "列 · " + c.name + (c.hidden ? "（已隐藏）" : "")]),
    ...lanes.flatMap(([, ...states]) => states.map(key => [key, key === "backlog" ? "全部未派工" : phases[key]]))],
    filters.status, false).lastChild
  goal.setAttribute("aria-label", "筛选目标")
  phase.setAttribute("aria-label", "筛选状态")
  const input = h("input", { name: "ticketSearch", type: "search", placeholder: "搜索工单", "aria-label": "搜索工单", value: filters.query })
  const wrap = h("div", "ticket-board")
  const filter = tool("按目标或状态筛选", "filter", null, "filter-issues")
  const clear = () => { input.value = goal.value = phase.value = ""; draw() }
  const reset = tool("清除筛选", "cross", clear)
  const options = popup(filter, h("div", "project-filters", input, goal, phase), "filter-pop")
  ctx.boardControls.append(options, reset)
  const intake = intakeControls(ctx)
  if (intake) ctx.boardControls.append(intake)

  function draw() {
    const term = input.value.toLocaleLowerCase().trim()
    Object.assign(filters, { query: input.value, goalId: goal.value, status: phase.value })
    filter.classList.toggle("applied", !!(term || goal.value || phase.value))
    reset.hidden = !goal.value && !phase.value && !term
    const selected = b.boardColumns.find(c => phase.value === "column:" + c.id)
    const matchingIds = selected && new Set(b.ticketOrder[selected.id].ids)
    const items = [...b.tickets].reverse().filter(t =>
      (!goal.value || (t.goalId || "none") === goal.value) && (!phase.value || phase.value === t.status || matchingIds?.has(t.id)) &&
      (!term || [number(t), t.title, t.description, t.assigneeName].join(" ").toLocaleLowerCase().includes(term)))
    if (!items.length && (b.tickets.length || filters.mode === "list" || !reset.hidden)) {
      wrap.replaceChildren(empty("search", "没有匹配的工单", null, button("清除筛选", "refresh", clear)))
      return
    }
    if (filters.mode === "list") {
      wrap.replaceChildren(h("div", "ticket-list panel", items.map(item => ticketCard(ctx, item))))
      return
    }
    const columns = b.boardColumns
    const filtered = new Map(items.map(t => [t.id, t]))
    const visible = columns.filter(c => !c.hidden && (!phase.value ||
      (selected ? c.id === selected.id : c.stage === lanes.find(group => group.includes(phase.value))?.[1]))).map(column => {
      const ids = b.ticketOrder?.[column.id]?.ids
      const cards = ids ? ids.map(id => filtered.get(id)).filter(Boolean)
        : items.filter(t => lanes.find(group => group.includes(t.status))?.[1] === column.stage &&
          (t.status !== "backlog" || (t.columnId ?? "backlog") === column.id))
      return { ...column, cards }
    })
    const grid = h("div", visible.length === 1 ? "lanes single" : "lanes", visible.map(column => {
      const { id, name, cards, stage } = column
      return h("section", { className: "lane " + stage, "data-lane": id },
        h("div", "lane-head", h("span", "dot"), h("h3", "", name), h("span", "count", String(cards.length)),
          dispatch && stage === "backlog" && tool("添加工单", "plus", () => createTicket(ctx, undefined, id))),
        cards.length ? cards.map((item, index) => movable(ctx, ticketCard(ctx, item), visible, column, index,
          move => detail(ctx, item.id, move))) : h("p", "lane-empty", "暂无工单"))
    }))
    if (!visible.length) {
      wrap.replaceChildren(empty("board", "对应的看板列已隐藏", null, button("切换到列表", "list", () => {
        filters.mode = "list"
        ctx.redraw()
      })))
      return
    }
    laneControls(ctx, grid)
    wrap.replaceChildren(grid)
  }
  goal.onchange = phase.onchange = input.oninput = draw
  draw()
  return [wrap]
}

export function renderWork(ctx) {
  return ctx.tab === "goals" ? goals(ctx) : boardView(ctx)
}
