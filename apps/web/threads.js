import { formError } from "./form-kit.js"
import { phases } from "./ticket-display.js"
import { button, h, hint, icon, stamp, warning } from "./ui.js"
import { execution } from "./live.js"
import { decisionLabel, gitRecord } from "./runs.js"
import { mayInvoke } from "./harnesses.js"

const modes = { new: "新会话", resumed: "原会话续接", loaded: "原生会话恢复", restored: "从本地历史恢复（旧版）" }
function storage(item) {
  if (item?.resumable === true) return "原生持久化"
  if (item?.resumable === false) return "仅进程内可用"
  if (item?.sessionMode || item?.sessionId) return "旧记录，不支持原生恢复"
}
export const sessionLabel = item => [modes[item.sessionMode], storage(item)].filter(Boolean).join(" · ")
const threadId = item => item.thread?.id ?? item.id
const stage = item => item.workflow?.steps[item.workflow.index]
function label(item) {
  const step = stage(item)?.name
  if (!step || item.botName === step || item.botName.startsWith(step + " · ")) return item.botName
  return step + " · " + item.botName
}
const check = item => item.git?.mode === "test"

function message(kind, glyph, author, caption, time, ...body) {
  return h("article", "thread-message " + kind, h("span", "thread-avatar", icon(glyph)),
    h("div", "thread-content", h("header", "", h("strong", "", author),
      caption && h("span", "", caption), time && h("time", { dateTime: time }, stamp(time))), body))
}

function decision(item) {
  if (!item.decision) return null
  return message("human", "person", item.reviewer, decisionLabel(item.decision),
    item.reviewedAt, item.note && h("p", "prose", item.note))
}

function result(item, render) {
  const text = item.outcome === "fail" ? item.summary?.replace(/^DUBHIVE_REWORK(?:\r?\n|$)/, "").trimStart() : item.summary
  return [text && h("div", "prose", render(text)), gitRecord(item)]
}

// Cross-step feedback is quoted in the receiving thread, never merged with
// that agent's own turns. Disjoint runs of the same bot remain separate.
function feedback(item, render) {
  const failed = item.status === "returned" || item.outcome === "fail"
  const content = result(item, render)
  return [message("handoff", failed ? "back" : "workflow", label(item), failed ? "要求返工" : "交付记录",
    item.completedAt, failed ? content : h("details", "", h("summary", "", "查看交付"), content)), decision(item)]
}

function conversation(ticket, items, render) {
  const first = items[0].item
  ticket = first.requirements ?? ticket
  const task = message("human", "tasks", "工单任务", stage(first)?.name, first.createdAt,
    ticket.description && h("p", "prose", ticket.description),
    h("p", "prose", "验收标准　" + ticket.acceptance),
    stage(first)?.instructions && h("details", "", h("summary", "", "本步指引"),
      h("p", "prose", stage(first).instructions)))
  return h("div", "thread-log", task, items.map(({ item, source }) => [
    source && feedback(source, render),
    item.instruction && message("human", "person", "人工消息", "继续执行", item.createdAt,
      h("p", "prose", item.instruction)),
    message("agent", check(item) ? "pulse" : "bot", item.botName,
      [check(item) && "自动检查", modes[item.sessionMode], phases[item.status]].filter(Boolean).join(" · "),
      item.completedAt ?? item.startedAt ?? item.createdAt,
      item.notice && warning(item.notice), execution(item), result(item, render)),
    decision(item),
  ]))
}

function readOnly(ctx, ticket, item) {
  if (item.pendingReview) return "请回到工单审查交付。需要修改时可选择「打回原会话修复」。"
  if (!ctx.can("dispatch")) return "需要派工权限才能发送消息。"
  if (ticket.status === "duplicate") return "请先取消重复标记。"
  if (ticket.status === "accepted") return "工单已验收。"
  if (!mayInvoke(ctx.board,item)) return "继续此会话需要相应智能体的调用权限。"
  if (["queued", "scheduled", "running", "unknown"].includes(ticket.status)) return "请等当前任务结束后再继续。"
  if (item.status === "failed") return "请检查本机执行端状态，再从详情重新派工。"
  if (check(item)) return "自动检查不接收消息。"
  if (item.resumable == null) return ticket.status === "review" ? "如需继续，请先退回再重新派工。" : "请从详情重新派工。"
  return "此会话暂不可继续，请核对最新交付和智能体绑定。"
}

function composer(ctx, ticket, form, target, refresh) {
  const { drafts, selected } = form.threads
  const draft = drafts.get(selected)
  const stale = draft && (draft.id !== target?.id || ticket.version !== draft.version)
  if (stale) return h("div", "thread-stale",
    warning("工单已变化，原草稿不能发送。请复制需要的内容，再核对最新交付。"),
    h("textarea", { readOnly: true, rows: 3, "aria-label": "原草稿", value: draft.text }),
    button("清除原草稿", null, () => { drafts.delete(selected); refresh() }, "light"))
  const flow = target.workflow
  const rest = flow && flow.index + 1 < flow.steps.length
  const error = formError()
  const input = h("textarea", { name: "instruction", rows: 2, maxLength: 4000, value: draft?.text ?? "",
    placeholder: "给 " + target.botName + " 补充要求…", "aria-label": "追加消息" })
  const send = button("发送并继续", "send", () => {
    const current = drafts.get(selected)
    if (!current?.text.trim()) return
    ctx.submitCommand({
      path: "tickets/" + encodeURIComponent(ticket.id) + "/continue",
      data: { version: current.version, assignmentId: current.id, instruction: current.text.trim(), operationId: current.operationId },
      success: "已派工，等待设备接单",
      after: () => { drafts.delete(selected); send.disabled = true; input.value = "" },
    }, error, form.querySelector("fieldset"))
  }, "primary", "continue-thread")
  send.disabled = !input.value.trim()
  input.oninput = () => {
    error.hidden = true
    send.disabled = !input.value.trim()
    if (input.value) drafts.set(selected, { id: target.id, version: ticket.version, text: input.value, operationId: crypto.randomUUID() })
    else drafts.delete(selected)
  }
  input.onkeydown = event => {
    if (!event.isComposing && (event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault()
      send.click()
    }
  }
  return h("div", "thread-compose", error, input,
    h("div", "row", hint((target.resumable === false ? "仅原进程仍在运行时可续接。" : "") +
      "发送即再次派工" + (rest ? "，后续步骤将重跑" : "") + "，可能产生费用。"), send))
}

// Keep state on this ticket's form, not in browser storage. A board redraw
// carries the selection and draft forward only within the exact same scope.
export function ticketThreads(ctx, ticket, form, previous, history, render) {
  const scope = [ctx.board.user.id, ctx.board.projectId, ticket.id].join("/")
  const state = form.threads = previous?.threads?.scope === scope ? previous.threads : { scope, open: false, drafts: new Map() }
  const groups = new Map()
  for (const [index, item] of history.entries()) {
    if (item.kind === "human") continue
    const id = threadId(item)
    const before = history[index - 1]
    const source = item.workflow && before?.workflow?.runId === item.workflow.runId && threadId(before) !== id ? before : null
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push({ item, source })
  }
  // Only accept a DubHive thread belonging to this ticket. A link contains
  // neither the provider session id nor any message or draft content.
  const params = new URL(location.href).searchParams
  if (previous?.threads !== state && params.get("ticket") === ticket.id && groups.has(params.get("thread"))) {
    state.open = true
    state.selected = params.get("thread")
  }
  function address(id) {
    const url = new URL(location.href)
    if (url.searchParams.get("ticket") !== ticket.id) return
    if (id) url.searchParams.set("thread", id)
    else url.searchParams.delete("thread")
    if (url.href !== location.href) window.history.replaceState(window.history.state, "", url)
  }
  if (!groups.size) return
  const latest = history.findLast(item => item.kind !== "human")
  const target = ctx.can("dispatch") && history.find(item => item.canContinue && mayInvoke(ctx.board,item))
  const current = threadId(target || latest)
  const content = form.querySelector(".issue-fields")
  const actions = form.querySelector(".issue-actions")
  const hasActions = !actions.hidden
  const panel = h("section", { id: "thread-panel", "aria-label": "工单会话" })
  const detail = button("详情", "doc", () => show(false), "thread-tab", "ticket-summary")
  const sessions = button(["会话", h("span", "", String(groups.size))], "chat", () => show(true), "thread-tab", "ticket-sessions")
  const resume = button("继续会话", "send", () => {
    state.selected = current
    show(true)
    panel.querySelector("textarea")?.focus()
  }, "quiet", "open-continue")
  const tabs = h("nav", { className: "thread-tabs", "aria-label": "工单视图" }, detail, sessions, resume)
  content.before(tabs, panel)
  function show(open) {
    state.open = open
    content.hidden = open
    actions.hidden = open || !hasActions
    resume.hidden = open || !target
    detail.setAttribute("aria-pressed", String(!open))
    sessions.setAttribute("aria-pressed", String(open))
    panel.hidden = !open
    if (open) draw()
    else { address(null); panel.replaceChildren() }
  }
  function draw() {
    if (!groups.has(state.selected)) state.selected = current
    address(state.selected)
    const items = groups.get(state.selected)
    const { item } = items.at(-1)
    const session = items.findLast(row => row.item.sessionMode || row.item.sessionId)?.item
    const active = item === target
    const options = Array.from(groups, ([id, rows], i) => new Option(
      (groups.size > 1 ? (i + 1) + ". " : "") + [label(rows[0].item), rows.length + " 轮",
        id === current && (target ? "可继续" : "最新")].filter(Boolean).join(" · "), id, false, id === state.selected))
    const picker = h("select", { id: "thread-select", "aria-label": "切换会话", disabled: groups.size === 1 }, options)
    picker.onchange = () => { state.selected = picker.value; draw(); panel.querySelector("select").focus({ preventScroll: true }) }
    const viewCurrent = state.selected !== current && button(target ? "切到可继续会话" : "查看最新",
      "arrow", () => { state.selected = current; draw() }, "quiet")
    const original = state.drafts.has(state.selected)
    const log = conversation(ticket, items, render)
    if (active && item !== latest) log.append(...feedback(latest, render).filter(Boolean))
    panel.replaceChildren(
      h("div", "thread-head", h("div", "row", picker, viewCurrent),
        h("div", "thread-meta", icon("lock"), [item.thread ? "工单内隔离" : "历史记录",
          item.harness, item.machine || item.deviceName, storage(session)].filter(Boolean).join(" · "))),
      log,
      active || original ? composer(ctx, ticket, form, active && item, draw) :
        h("div", "thread-readonly", icon("lock"), "只读 · " + (viewCurrent ? "请选择最新会话。" : readOnly(ctx, ticket, item))))
  }
  show(state.open)
}
