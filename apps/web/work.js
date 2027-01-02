import { workspaceTicket } from "./ticket-entry.js"
import { ticketContent } from "./ticket-content.js"
import { badge, block, button, choice, empty, field, h, hint, icon, select, stamp, submit, tool, warning } from "./ui.js"
import { executionLocation } from "./execution-location.js"
import { agentPreview, decisionLabel, gitRecord, requiresRework, planPreview, resources, runTimeline, stepLabel, workflowPicker } from "./runs.js"
import { execution, liveCard } from "./live.js"
import { laneControls } from "./columns.js"
import { swimBoard, swimControl } from "./swimlanes.js"
import { collectionPage } from "./view-toolbar.js"
import { sections, ticketColumns } from "./view-model.js"
import { peek, tableView, tags, workRows } from "./view-table.js"
import { gantt } from "./view-gantt.js"
import { movable } from "./dnd.js"
import { bindings } from "./harnesses.js"
import { sessionLabel, ticketThreads } from "./threads.js"
import { attributes, code as number, editTicket, humanDelivery, receipt, triageDecision } from "./ticket-edit.js"
import { runControls, intakeControls, runNotes } from "./control.js"
import { squadEntry } from "./collaboration.js"
import { squadProgress, squadState } from "./squad.js"
import { ticketDestination, unscoped, contextRoot } from "./workspace-context.js"
import { syncRouting } from "./routing.js"

export const phases = {
  waiting: "等待子单验收", handed_off: "已交接", returned: "自动打回", continued: "已继续", backlog: "待办", scheduled: "已预约", queued: "排队中", running: "进行中", unknown: "待核对",
  review: "待验收", accepted: "已验收", duplicate: "重复", rework: "已退回", failed: "未执行", cancelled: "已取消",
  stopped: "已停止", resolved: "已核对",
}
const find = (list, id) => list.find(item => item.id === id)
const label = (b, ticket) => unscoped(b.projectId) ? "工作空间所有成员可见" : find(b.goals, ticket.goalId)?.title ?? "未归类"
const latest = (b, ticket) => b.assignments.findLast(a => a.ticketId === ticket.id)
const status = a => badge(a.autonomy?.phase==="blocked" && a.status==="review" ? "需退回" : a.pendingReview ? "待人工审查" :
  a.decision === "return" ? "人工打回" : phases[a.status], a.status)
export function ticketState(board, ticket) {
  const current = ticket.assignmentId && ["queued","running","review"].includes(ticket.status) && latest(board,ticket)
  const squad = squadState(ticket,current)
  if (squad) return squad
  if (ticket.humanStage || (current?.pendingReview && current.workflow.steps[current.workflow.index].humanStep)) return "待人工处理"
  if (ticket.pendingReview || current?.pendingReview) return "待人工审查"
  if (ticket.status === "review" && board.ciBlocked?.[ticket.id]) return "等待 CI 通过"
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

export const createTicket = (ctx, goalId = ctx.filters.goalId, columnId) =>
  workspaceTicket(ctx, ctx.board.projectId, { goalId, columnId })

function goals(ctx) {
  const { board: b, can, filters, navigate } = ctx
  const dispatch = can("dispatch")
  const groups = [...b.goals]
  if (b.tickets.some(t => !t.goalId)) groups.push({ id: null, title: "未归类" })
  return [
    block("项目目标", "进度按已验收的工单数计算。",
      dispatch && button("新建目标", "plus", () => createGoal(ctx), "primary", "new-goal")),
    groups.length ? h("div", "cards", groups.map(goal => {
      const tickets = b.tickets.filter(t => t.goalId === goal.id && t.status !== "duplicate")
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
    h("div", "row", h("h3", "grow", item.workflow ? stepLabel(item.workflow) + " · 交付记录" : "第 " + item.generation + " 轮"), status(item)),
    human ? h("p", "byline", "人工交付 · " + item.submitterName + " · " + stamp(item.createdAt))
      : h("p", "byline", [source(item), sessionLabel(item)].filter(Boolean).join(" · "), executionLocation(item)),
    resources(item),
    item.instruction && h("div", "decision", h("strong", "", "追加消息"), h("p", "prose", item.instruction)),
    item.notice && item.autonomy?.notice!==item.notice && warning(item.notice), gitRecord(item), execution(item),
    !human && runNotes(item),
    item.summary && (item.autonomy && ["waiting","blocked"].includes(item.autonomy.phase) ?
      h("details","ids",h("summary","","查看队长原始回复"),h("div","delivery prose",delivery(item.summary))) :
      h("div", "delivery prose", delivery(item.summary))),
    human && item.source && h("div", "decision", h("strong", "", "交付依据"), h("p", "prose", item.source)),
    item.decision && h("div", "decision",
      h("strong", "", decisionLabel(item.decision)),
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
  const shared = unscoped(b.projectId)
  const makeAgent = shared ? null : can("manage") && button("新建智能体", "plus", () => ctx.newAgent((fresh, id) => {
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
    if (shared) {
      const manage = button("管理智能体", "arrow", () => navigate("agents"), "light", "dispatch-agent")
      return {
        fields: [h("div", "dispatch-empty", h("span", "hint grow",
          "尚无可派工的智能体。可创建自己的智能体，或请所有者开启「允许工作空间派工」。"), manage)],
        actions: [],
      }
    }
    const limited = b.bots.some(bot => bot.canInvoke === false)
    const message = limited ? "暂无你可以调用的智能体，请联系项目管理员确认调用权限。" :
      can("manage") ? "派工前需要将智能体绑定到可用的执行端。" : "请联系项目管理员绑定可用的执行端。"
    const target = devices.length ? "bots" : "devices"
    const configure = button(devices.length ? "配置智能体" : "注册设备", "arrow", () => navigate(target), "light")
    if (!move && ticket.canSubmit) return {
      fields: [h("div", "dispatch-empty", h("span", "hint grow", "可直接提交人工交付。" + message),
        can("manage") && configure, makeAgent)],
      actions: [],
    }
    return {
      fields: [warning(message), makeAgent],
      actions: can("manage") ? [configure] : [],
    }
  }
  const direct = [...bots.values()].filter(bot => !bot.device.git)
  const target = select("执行智能体", "botId", [["", "选择智能体和执行位置"], ...direct.map(bot =>
    [bot.id, [bot.name + " v" + bot.revision, bot.harness.name, bot.device.machine, bot.device.name].filter(Boolean).join(" · ")])])
  const notes = b.knowledge.length ? h("fieldset", "choices",
    h("legend", "", (shared ? "附加工作空间共享文档" : "附加知识") + "（可选，最多 8 条、合计 24 KB）"),
    b.knowledge.map(note => h("div", "note-choice",
      choice("knowledgeIds", note.id, false, note.title + " v" + note.revision),
      h("details", {ontoggle:async event=>{
        const panel=event.currentTarget
        if (!panel.open || panel.dataset.loading) return
        panel.dataset.loading="true"
        try {
          const row=await ctx.api(contextRoot(b.projectId)+"/knowledge/history",{id:note.id,revision:note.revision})
          if (panel.isConnected) panel.lastChild.textContent=row.content
        } catch (err) {
          panel.lastChild.textContent=err.message
          delete panel.dataset.loading
        }
      }},h("summary", "", "查看"),h("p","prose","正在读取文档…"))))) : null
  const scheduled = choice("scheduled", "yes", false, "指定时间派工")
  const date = field("预约时间（本机时区）", "runAt", { type: "datetime-local", step: 1 })
  const info = h("div", "stack")
  const extras = h("div", "stack dispatch-extras",
    !shared && b.overview && h("div", "note-choice",
      choice("overview", "yes", false, "附加项目概述"),
      h("details", "", h("summary", "", "查看"), h("p", "prose", b.overview))),
    notes, scheduled, date,
    hint("从派工或预约时间起，1 小时内未开始的工单将退回待办。"))
  const send = submit("确认派工", "send", "dispatch")
  send.id = "dispatch"
  const update = () => {
    const flow = picker.selected()
    const input = target.querySelector("select")
    input.disabled = target.hidden = !!flow
    const bot = bots.get(input.value)
    extras.hidden = !flow && !bot
    const later = scheduled.querySelector("input").checked
    date.hidden = date.querySelector("input").disabled = !later
    send.disabled = flow ? !picker.valid(flow) : !bot
    const title = later ? "确认预约" : "确认派工"
    send.replaceChildren(icon(later ? "clock" : "send"), flow ? title + " · " + flow.steps.length + " 步" : title)
    info.replaceChildren()
    if (flow) {
      info.append(planPreview(bots, flow))
      if (previous) info.append(hint("本次仅附带上次退回意见，不转发上次交付。"))
      return
    }
    if (!bot) {
      if (!direct.length)
        info.append(hint("本项目只有 Git 设备。请从工作流库配置 Git 流程，或选择已绑定的 Git 工作流。"))
      return
    }
    info.append(agentPreview(bot, previous))
  }
  scheduled.onchange = target.onchange = picker.selector.onchange = update
  update()
  return {
    fields: [h("div", "row", h("h3", "grow", "派工设置"), !move && squadEntry(ctx,ticket), picker.manage, makeAgent),
      h("div","dispatch-target",picker.field,target), info, extras],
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
      if (!shared && values.has("overview")) data.overviewRevision = b.profiles[b.projectId].revision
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

export function ticketActions(ctx, id, move, { page = false } = {}) {
  const { board: b, can } = ctx
  const ticket = find(b.tickets, id)
  if (!ticket) return
  const history = b.assignments.filter(a => a.ticketId === id).reverse()
  const [last, ...older] = history
  const sameRun = a => last.workflow && a.workflow?.runId === last.workflow.runId
  const prior = older.filter(a => !sameRun(a))
  const current = ticket.status
  const ciBlocked = b.ciBlocked?.[id]
  const waiting = ["scheduled", "queued"].includes(current)
  const device = last && find(b.devices, last.deviceId)
  const preconditions = (ticket.dependencyIds ?? []).map(id => find(b.tickets, id)).filter(Boolean)
  const external = (ticket.crossDependencyIds ?? []).map(id=>find(b.workIndex,id)).filter(Boolean)
  const blocked = !!ticket.blockedBy?.length
  const ready = ticket.acceptance?.trim() && !blocked
  const fields = [h("div", "row issue-labels", badge(ticketState(b, ticket), current), h("span", "hint grow", label(b, ticket)),
    !move && ticket.canEdit && !ticket.assigneeId && button(ticket.needsTriage ? "留在待办" : "送回待分配", "triage",
      () => ctx.save({ ...triageDecision(ticket, ticket.needsTriage ? "defer" : "return"), after: ctx.closeModal }), "quiet",
      ticket.needsTriage ? "defer-triage" : "return-triage"),
    !move && ticket.canEdit && button("编辑工单", "edit", () => editTicket(ctx, ticket), "quiet", "edit-ticket")),
    attributes(ticket),
    (b.ticketFields || []).map(f=>ticket.attributes?.[f.id] && hint(f.name+" · "+ticket.attributes[f.id])),
    !move && h("div", { className: "ticket-routing", hidden: true }),
    page ? ticketContent(ctx, ticket, "description") : ticket.description && h("p", "prose", ticket.description),
    (preconditions.length || external.length || ticket.restrictedBlocker) ? h("div", "prerequisites", h("h3", "", "前置工单"),
      preconditions.map(t => button([h("code", "", number(t)), h("span", "truncate grow", t.title), ticketState(b, t)],
        t.status === "accepted" ? "accept" : "lock", event => ctx.openTicket({ projectId: b.projectId, id: t.id }, "board", event), "quiet")),
      external.map(t=>button([h("code","",number(t)),h("span","truncate grow",t.title),t.columnName],
        t.status==="accepted" ? "accept" : "lock", event=>ctx.openTicket(t,"board",event),"quiet")),
      ticket.restrictedBlocker && hint("存在尚未验收的受限前置工单。")) : null,
    (current!=="duplicate" || ticket.acceptance) && h("div", "requirements", h("h3", "", "验收标准"),
      page && ticket.canEdit ? ticketContent(ctx, ticket, "acceptance") : ticket.acceptance
      ? h("p", "prose", ticket.acceptance) : hint("待补充。派工或提交人工交付前需填写验收标准。"))]
  if (blocked && current!=="duplicate") fields.push(warning(ticket.restrictedBlocker ? "前置工单尚未通过验收，暂不能派工或交付。" : "还有 " + ticket.blockedBy.length + " 张前置工单未通过验收，暂不能派工或交付。"))
  if (b.intake?.paused && (waiting || current === "backlog")) {
    fields.push(warning("已暂停接单。新派工仍会排队，恢复接单前设备不会领取，排队时限不变。"))
  }
  if (waiting) fields.push(hint((last.runAt ? "预约 " + stamp(last.runAt) : "等待设备接单") +
    (device?.online ? "" : " · 设备离线") + (last.expiresAt ? " · 最晚开始 " + stamp(last.expiresAt) : "")))
  if (current === "unknown") fields.push(warning("请在原执行端核对任务状态。确认前不会重复派工。"))
  const squad = last?.id===ticket.assignmentId && last?.autonomy
  if (squad) fields.push(squadProgress(ctx,ticket,last,ticketState))
  if (last?.workflow) fields.push(runTimeline(last, older.filter(sameRun), evidence, phases, ciBlocked))
  if (last) fields.push(evidence(last))
  if (move?.stageTarget) fields.push(hint(move.prompt+" · 目标阶段「"+move.label+"」"))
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
  } else if (last?.pendingReview && current === "review") {
    const { index, steps } = last.workflow
    const next = steps[index + 1]
    const human = steps[index].humanStep
    const assigned = !human || human.memberId === b.user.id
    const commit = last.git ? "提交 " + last.git.head.slice(0, 10) : "本次交付"
    const end = move?.action === "rework" || last.authorityLost || last.handoffStopped
    fields.push(h("section", "requirements", h("h3", "", human ? human.name + " · " + human.memberName : "人工审查 · " + steps[index].name),
      human && h("p", "prose", human.instructions),
      hint(end ? "退回待办会中止工作流。重新派工时须再次确认执行计划。" :
        move?.action==="return" ? "将意见发给「"+steps[last.returnIndex].name+"」的 "+steps[last.returnIndex].botName+"，续接原会话修复并重新检查。" :
        "通过后将" + commit + "交给「" + next.name + "」的 " + next.botName + "。完成后仍需最终验收。")))
    if (can("review") && (assigned || can("manage"))) {
      fields.push(field(!assigned ? "中止原因" : human ? "人工处理结果" : "审查意见（退回时必填）", "note",
        { rows: 3, required: !!end || !!human || move?.action === "return", maxLength: 2000,
        placeholder: "说明审查结论或要修复的问题" }))
      if (!move || end) actions.push(submit(end ? "中止并退回待办" : "退回待办", null, "rework", "quiet"))
      if (!assigned) fields.push(hint("等待「"+human.memberName+"」提交结果。管理员可中止流程并退回待办。"))
      if (!end && assigned) {
        if (!move || move.action==="return") actions.push(submit("打回原会话修复", "back", "return", move?"primary":"light"))
        if (!move || move.action==="approve") actions.push(submit((human ? "提交结果并交给 " : "通过并交给 ") + next.name, "check", "approve"))
        fields.push(hint("打回修复会续接原会话并重新审查。无法续接时，可退回待办结束本轮。"))
      }
    } else fields.push(hint(human ? "等待「"+human.memberName+"」提交结果。" : "等待具备验收权限的成员审查。"))
  } else if (current === "review" && can("review")) {
    const blocked = requiresRework(last) || (squad && squad.phase!=="review")
    if (blocked && !squad) fields.push(warning((last.git ? "Git " : "") + "工作流尚未通过。请核对记录，填写意见并退回返工。"))
    else if (ciBlocked) fields.push(hint("CI 通过后才能验收。若需人工接管，请在工单详情中取消 CI 等待。"))
    else if (last.handoffStopped && !squad) fields.push(warning("流程提前停止。若要人工验收通过，请在意见中说明原因。"))
    fields.push(field(squad?.phase==="blocked" ? "返工意见（必填）" : move?.action === "rework" ? "返工意见" : move ? "验收意见" : last.handoffStopped ? "处理意见（必填）" : "验收意见（退回时必填）",
      "note", { rows: 3, required: move?.action === "rework" || !!last.handoffStopped, maxLength: 2000, placeholder: "说明仍需改进的内容或验收结论" }))
    if (move?.action !== "accept") actions.push(submit(move ? "确认退回返工" : "退回返工", "back", "rework", move ? "primary" : "light"))
    if (!blocked && !ciBlocked && move?.action !== "rework") actions.push(submit(move ? "确认验收通过" : "验收通过", "check", "accept"))
  }
  if (prior.length) fields.push(h("details", "history", h("summary", "", "更早的交付记录 · " + prior.length),
    prior.map(evidence)))
  const command = receipt()
  const agentHistory = history.filter(a => a.kind !== "human")
  return {
    title: ticket.title, eyebrow: ticketDestination(b).name + "　/　" + number(ticket), drawer: true, fields, actions,
    init: form => syncRouting(ctx, ticket, form),
    sync: (fresh, form) => syncRouting(fresh, ticket, form),
    threads: agentHistory.length ? (form, previous) => ticketThreads(ctx, ticket, form, previous, agentHistory.toReversed(), phases, delivery) : null,
    // A read receipt or a follow toggle must not invalidate an in-progress review.
    watch: next => [{ ...find(next.tickets, id), unread: undefined, subscribed: undefined }, latest(next, ticket),
      squad && squad.childIds.map(key=>{
        const child=find(next.tickets,key)
        return [child?.version, child?.status, next.ciBlocked?.[key]]
      }),
      next.ciBlocked?.[id], preconditions.map(row => find(next.tickets, row.id)?.version),
      next.assignments.find(a => a.ticketId === id && a.canContinue)?.id,
      prepareWork && [next.profiles[next.projectId]?.revision, next.bots, next.knowledge, next.workflows, next.workflowSettings,
        next.devices.map(item => [item.id, item.revoked, item.defaultHarnessId, item.harnesses,item.checkoutId,item.repositoryUnavailable])],
      (waiting || current === "running") && find(next.devices, last.deviceId)?.online,
      (waiting || current === "backlog") && next.intake?.revision, (move?.columnId || current === "backlog") && next.boardColumns],
    live: !move && (waiting || ciBlocked || ["running", "unknown"].includes(current)) ? next => detail(next, id) : null,
    onSubmit: (data, action) => {
      if (!action || (move && action !== move.action)) return
      const values = { version: ticket.version }
      if (move?.stageTarget) Object.assign(values,{stageTarget:move.stageTarget,assignmentId:last.id})
      if (move?.columnId && (action === "cancel" || action === "rework")) values.columnId = move.columnId
      if (action === "dispatch") {
        if (!config.payload) return
        Object.assign(values, config.payload(data))
      }
      if (["accept", "rework", "approve", "return"].includes(action)) {
        values.note = data.get("note").trim()
        if (last.pendingReview) values.assignmentId = last.id
        if (!values.note && ["rework", "return"].includes(action)) throw new Error("请说明退回返工的原因。")
        values.decision = action
        action = "review"
      }
      return { ...command("tickets/" + encodeURIComponent(id) + "/" + action, values),
        reopen: move?.stageTarget ? undefined : next => detail(next, id) }
    },
  }
}

function ticketCard(ctx, item) {
  const { board:b, view:{ model:m,value:v } }=ctx
  const show=key=>v.props.includes(key)
  const last=m.local?latest(b,item):null
  const issue=last && ["rework","failed","unknown","cancelled","stopped","resolved"].includes(last.status)
  const metadata = { ...item, priority:show("priority")?item.priority:"none",
    dueDate:show("dueDate")?item.dueDate:null, assigneeName:show("assignee")?item.assigneeName:null }
  const agent=last?.kind==="human" && last.submitterId===item.assigneeId?"人工交付":
    last?[last.botName,last.harnessId && last.harness].filter(Boolean).join(" · "):item.botName
  const tag=(glyph,name,extra="")=>h("div","tag "+extra,icon(glyph),h("span","truncate",name))
  return h("button",{className:"ticket",type:"button","data-ticket":item.id,
    onclick:e=>ctx.openTicket(item,ctx.tab,e)},
    h("div","ticket-top",h("code","",item.code), (v.mode==="board" && v.boardGroup!=="status")
      ? h("span","hint",item.status==="backlog"?item.columnName:ticketState(b,item)) : badge(ticketState(b,item),item.status)),
    h("strong","",item.title),
    show("description") && item.description && h("p","card-description",item.description),
    attributes(metadata),
    show("startDate") && item.startDate && tag("calendar",item.startDate+" 开始"),
    show("labels") && tags(item),
    show("childCount") && item.childCount>0 && tag("stack","子工单 "+item.childAccepted+" / "+item.childCount),
    show("project") && tag("folder",item.project,"project-tag"),
    show("workflow") && (last?.workflow || item.workflowName) &&
      tag(item.humanStage?"person":"workflow",item.humanStage ? item.humanStage+" · "+item.handlerName :
        [item.workflowName || last?.workflow?.name,
          item.workflowStage && ["running","scheduled","queued"].includes(item.status) && (v.mode!=="board" || v.boardGroup!=="stage") && item.workflowStage]
          .filter(Boolean).join(" · "),"run-tag"),
    m.attributes.map(f=>show(f.id) && item[f.id] && tag("tag",f.name+" · "+item[f.id])),
    show("goal") && item.goalTitle && tag("flag",item.goalTitle),
    issue && h("div","alert-text",[phases[last.status],last.notice || last.note].filter(Boolean).join(" · ")),
    item.status==="scheduled" && h("div","attachment",icon("clock"),stamp(item.runAt)),
    last?.status==="running" && liveCard(last),
    show("bot") && agent && h("div","ticket-meta",icon(last?.kind==="human"?"person":"bot"),
      h("span","truncate",agent),last && !last.workflow && h("span","","第 "+last.generation+" 轮")),
    show("createdAt") && tag("clock",stamp(item.createdAt)))
}

function statusColumns(ctx,items) {
  const {board:b,view:{model:m,value:v}}=ctx
  if (!m.local) return sections(m,items,"status",v.empty).filter(s=>!v.hidden.includes(s.id))
    .map(s=>({id:s.id,name:s.label,cards:s.items,stage:s.id}))
  const ids=new Map(items.map(t=>[t.id,t]))
  const byColumn=new Map()
  for (const t of items) {
    if (!byColumn.has(t.columnId)) byColumn.set(t.columnId,[])
    byColumn.get(t.columnId).push(t)
  }
  const relevant=v.tree.op==="and"?v.tree.nodes.filter(n=>n.key==="column" || n.key==="status"):[]
  const includes=(node,id)=>node.not !== node.values.includes(id)
  const columns = ticketColumns(b,items)
  return columns.filter(c=>!c.hidden && !v.hidden.includes(c.id) && relevant.every(node=>{
    if (node.key==="column") return includes(node,c.id)
    const states=c.stage==="queued"?["queued","scheduled"]:c.stage==="running"?["running","unknown"]:[c.stage]
    return states.some(s=>includes(node,s))
  })).map(c=>({ ...c, cards:v.sort==="manual" && c.stage!=="duplicate" ? b.ticketOrder[c.id].ids.map(id=>ids.get(id)).filter(Boolean) :
    byColumn.get(c.id) || [] })).filter(c=>v.empty || c.cards.length)
}

function ticketBoard(ctx,items) {
  const { model:m,value:v,collapsed }=ctx.view
  const swim=v.mode==="swimlane"
  const status=swim || v.boardGroup==="status"
  const staged=m.local && !swim && v.boardGroup==="stage"
  const controlled=m.local && (status || staged)
  const columns=status?statusColumns(ctx,items):sections(m,items,v.boardGroup,v.boardGroup==="stage" && v.empty).map(s=>({id:s.id,name:s.label,cards:s.items,stage:staged?"workflow":"group"}))
  if (!columns.length || (items.length && !columns.some(c=>c.cards.length))) {
    return empty("board","对应的看板列已隐藏",null,button("切换到列表","list",()=>ctx.view.layout("list")))
  }
  const heading=({id,name,cards,stage})=>h("div","lane-head",h("span","dot"),h("h3",{title:name},name),
    h("span","count",cards.length),controlled && ctx.can("dispatch") && stage==="backlog" &&
      tool("添加工单","plus",()=>createTicket(ctx,undefined,id)))
  const preview=(entry,item)=>{
    const wrap = entry.matches(".ticket-wrap") ? entry : h("div","ticket-preview",entry)
    wrap.append(peek(ctx,item))
    return wrap
  }
  const cards=(row,column)=>column.cards.map((item,index)=>preview(controlled && item.status!=="duplicate"?
    movable(ctx,ticketCard(ctx,item),row,column,index,move=>detail(ctx,item.id,move)):ticketCard(ctx,item),item))
  if (swim && m.local) return swimBoard(ctx,columns,heading,cards)
  if (swim) {
    const header=h("div","swim-head swim-grid",columns.map(c=>h("div","lane "+c.stage,heading(c))))
    const rows=sections(m,items,v.rows)
    const cells=rows.map(r=>{
      const key=v.rows+"/"+r.id
      const ids=new Set(r.items.map(t=>t.id))
      const body=h("div",{className:"swim-grid",hidden:collapsed.has(key)},columns.map(c=>{
        const subset=c.cards.filter(t=>ids.has(t.id))
        return h("div",{"data-lane":c.id,className:"lane "+c.stage},subset.map(t=>preview(ticketCard(ctx,t),t)))
      }))
      const toggle=button([h("strong","truncate",r.label),h("small","",r.items.length)],"right",()=>{
        if (body.hidden) collapsed.delete(key)
        else collapsed.add(key)
        body.hidden=!body.hidden
        toggle.setAttribute("aria-expanded",String(!body.hidden))
      },"swim-toggle")
      toggle.setAttribute("aria-expanded",String(!body.hidden))
      return h("section",{"data-swimlane":r.id},toggle,body)
    })
    return h("div","lanes swimlanes",h("div","swim-track",header,cells))
  }
  const grid=h("div",columns.length===1?"lanes single":"lanes",columns.map(c=>
    h("section",{className:"lane "+c.stage,"data-lane":c.id},heading(c),
      c.cards.length?cards(columns,c):h("p","lane-empty","暂无工单"))))
  if (controlled && !staged) laneControls(ctx,grid)
  return grid
}

function emptyWork(ctx) {
  const { model, value, saved } = ctx.view
  const create = (!model.local || ctx.can("dispatch")) && button("新建工单","plus",ctx.newTicket)
  const browse = () => button("查看全部工单","tasks",()=>{
    if (model.tab !== "issues") return ctx.navigate("issues")
    value.base = "issues"
    ctx.redraw()
  })
  if (saved) return empty("filter","这个视图中还没有工单","符合视图条件且你有权限查看的工单会出现在这里。")
  switch (value.base) {
    case "mine":
      return empty("person","没有指派给我的未完成工单","你负责的工单会显示在这里，验收后自动移出。",
        button("查看我创建的工单","new",()=>ctx.navigate("created")))
    case "created":
      return empty("new","你还没有创建工单","在工作空间记录需求，项目和负责人可以稍后再选。",create)
    case "subscribed":
      return empty("bell","还没有订阅工单","打开工单，点击右上角的铃铛即可订阅进展。",browse())
    case "scheduled":
      return empty("clock","没有已预约的工单","派工时勾选「指定时间派工」，在这里查看或取消预约。",browse())
    case "running":
      return empty("bot","没有正在执行的工单","智能体接单后，在这里查看执行进度和会话。",browse())
    case "checks":
      return empty("check","没有待核对的执行","设备离线、等待停止或结果不明的执行会显示在这里。",
        button("查看运行中的工单","bot",()=>ctx.navigate("running")))
    case "unfiled":
      return empty("inbox","还没有无项目工单","可以先记录需求，之后再归入项目。",create)
    case "board":
      return empty("tasks","这个项目还没有工单",null,create)
    default:
      return empty("tasks","还没有工单","输入一段需求即可创建。项目可选，负责人可以留给待分配队列。",create)
  }
}

export function renderWork(ctx,topbar) {
  if (ctx.tab==="goals") return goals(ctx)
  const {model:m,value:v}=ctx.view
  if (m.local && v.mode==="swimlane") ctx.boardControls.append(swimControl(ctx,ctx.redraw))
  return collectionPage(ctx,topbar || ctx.boardControls,(items,clear,change)=>{
    if (!items.length && clear && (v.term || v.tree.nodes.length || ctx.view.saved)) return empty("search","没有匹配的工单",null,
      button(ctx.view.saved ? "恢复视图筛选" : "清除筛选","refresh",clear))
    if (!items.length && (!m.local || !["board","swimlane"].includes(v.mode))) return emptyWork(ctx)
    if (v.mode==="list") return workRows(ctx,items)
    if (v.mode==="table") return tableView(ctx,items,change)
    if (v.mode==="gantt") return gantt(ctx,items)
    return ticketBoard(ctx,items)
  },m.local && intakeControls(ctx))
}
