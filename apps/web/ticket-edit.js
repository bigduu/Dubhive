import { choice, field, filterBox, h, hint, icon, select, submit } from "./ui.js"
import { deadline } from "./deadline.js"
import { priorities, priority } from "./project-profile.js"
import { createDispatch } from "./create-dispatch.js"

export const code = ticket => "D-" + String(ticket.number).padStart(3, "0")

export function triageDecision(ticket, decision) {
  return { path: "tickets/" + encodeURIComponent(ticket.id) + "/triage",
    data: { version: ticket.version, operationId: crypto.randomUUID(), decision },
    success: decision === "return" ? "已送回待分配" : "已移出待分配，保留在原看板列" }
}

// Retries in the same editor reuse an operation ID only for an unchanged command.
export function receipt() {
  let payload, operationId
  return (path, data) => {
    const key = JSON.stringify([path, data])
    if (key !== payload) operationId = crypto.randomUUID()
    payload = key
    return { path, data: { ...data, operationId } }
  }
}

export function due(ticket) {
  const result = deadline(ticket.dueDate, ticket.status)
  return result && h("time", { className: "ticket-due " + result.tone, dateTime: ticket.dueDate, title: ticket.dueDate },
    icon("calendar"), result.label)
}

export function attributes(ticket) {
  const important = ticket.priority && ticket.priority !== "none"
  const blocked = ticket.blockedBy?.length
  if (!important && !ticket.assigneeName && !ticket.dueDate && !blocked && !ticket.needsTriage) return null
  return h("div", "ticket-attributes",
    important && priority(ticket.priority), due(ticket),
    ticket.needsTriage && h("span", "triage-mark", icon("triage"), "待分配"),
    !!blocked && h("span", { className: "ticket-blocked", title: "等待 " + blocked + " 张前置工单通过验收" }, icon("lock"), String(blocked)),
    ticket.assigneeName && h("span", { className: "ticket-owner", title: "负责人 · " + ticket.assigneeName },
      icon("person"), h("span", "truncate", ticket.assigneeName)))
}

function dependencies(board, ticket) {
  const options = board.tickets.filter(row => row.id !== ticket?.id).reverse()
  if (!options.length) return null
  const chosen = new Set(ticket?.dependencyIds)
  const list = h("div", "dependency-list", options.map(row =>
    choice("dependencyIds", row.id, chosen.has(row.id), code(row) + "　" + row.title,
      row.status === "accepted" ? "已验收" : "未验收")))
  const count = h("span")
  list.onchange = () => {
    const size = list.querySelectorAll("input:checked").length
    count.textContent = size ? "已选 " + size + " / 64" : "无前置工单"
    for (const input of list.querySelectorAll("input")) input.disabled = size >= 64 && !input.checked
  }
  list.onchange()
  const contents = filterBox("搜索工单编号或标题", list)
  contents[0].onkeydown = event => { if (event.key === "Enter") event.preventDefault() }
  return h("details", "dependency-picker", h("summary", "", icon("workflow"), "前置工单", count, icon("chevron")),
    hint("勾选的工单全部通过验收后，才可派工或提交人工交付。"), contents)
}

function compose(form, save) {
  const title = form.elements.namedItem("title")
  const description = form.elements.namedItem("description")
  const validate = () => description.setCustomValidity(
    description.value.trim() || title.value.trim() ? "" : "请填写任务描述或工单标题。")
  title.oninput = description.oninput = validate
  validate()

  save.setAttribute("aria-keyshortcuts", "Meta+Enter Control+Enter")
  save.append(h("kbd", { "aria-hidden": true }, /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ ↵" : "Ctrl ↵"))
  form.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
    event.preventDefault()
    if (!event.repeat && save.matches(":enabled")) form.requestSubmit(save)
  }
}

export function editTicket(ctx, ticket, options = {}) {
  const { board, filters } = ctx
  const command = receipt()
  const manual = (board.boardColumns ?? []).filter(c => c.stage === "backlog" && !c.hidden)
  const owners = (board.members ?? []).map(m => [m.id, m.name])
  if (ticket?.assigneeId && !owners.some(([id]) => id === ticket.assigneeId))
    owners.push([ticket.assigneeId, (ticket.assigneeName || "原负责人") + "（已无权限）"])
  const goalId = ticket ? ticket.goalId : options.goalId ?? filters.goalId
  const owner = select("负责人", "assigneeId", [["", ticket && !ticket.needsTriage && !ticket.assigneeId
    ? "未指派" : "未指派 · 待分配"], ...owners], ticket?.assigneeId ?? options.assigneeId ?? "", false)
  const mode = board.triageSettings?.mode
  const automatic = !ticket && (mode === "auto" || mode === "suggest")
  const message = automatic && h("div", "routing-notice", icon("triage"),
    hint(board.triageSettings.problem ? "分配助手需要重新配置，未指派工单将等候手动分配。" : mode === "auto"
      ? "留空负责人将触发自动分配，可能直接指派成员或启动智能体、工作流。"
      : "留空负责人后，分配助手将分析工单，供你在待分配收件箱中确认。"))
  if (automatic) {
    owner.onchange = () => { message.hidden = !!owner.lastChild.value }
    owner.onchange()
  }
  const save = submit(ticket ? "保存更改" : "创建工单")
  save.id = "save-ticket"
  const title = field("工单标题", "title", { value: ticket?.title, maxLength: 160, optional: !ticket,
    placeholder: ticket ? "写下可独立交付的一件事" : "留空时从任务描述中提取标题" })
  const description = field("任务描述", "description", { value: ticket?.description, rows: 3, maxLength: 4000,
    optional: !!ticket, required: false, placeholder: ticket ? "补充背景和工作范围" : "用一段话描述想解决的问题" })
  const acceptance = field("验收标准", "acceptance", { value: ticket?.acceptance, rows: 2, maxLength: 2000,
    optional: true, placeholder: "派工或提交交付前必填，说明如何验收" })
  const prior = dependencies(board, ticket)
  const dispatch = !ticket && createDispatch(board, owner, acceptance, save, prior)
  ctx.dialog({
    title: ticket ? "编辑工单" : "新建工单", eyebrow: ticket && code(ticket), wide: true,
    className: ticket ? "" : "ticket-compose",
    fields: [
      ticket ? [title, description] : [description, title],
      acceptance,
      message,
      h("div", "ticket-edit-grid", owner, select("优先级", "priority", Object.entries(priorities), ticket?.priority || options.priority || "none")),
      dispatch?.panel,
      h("div", "ticket-edit-grid",
        field("截止日期", "dueDate", { type: "date", value: ticket?.dueDate, optional: true }),
        select("所属目标", "goalId", [["", "未归类"], ...board.goals.map(g => [g.id, g.title])], goalId ?? "", false),
        !ticket && manual.length > 0 && select("放入列", "columnId", manual.map(c => [c.id, c.name]), options.columnId ?? "backlog")),
      prior,
    ],
    actions: [save],
    init: form => {
      if (!ticket) compose(form, save)
      if (options.focus) queueMicrotask(() => form.elements.namedItem(options.focus)?.focus())
    },
    watch: next => ticket ? next.tickets.find(t => t.id === ticket.id)?.version :
      [next.triageSettings?.revision, dispatch?.changed(next)],
    onSubmit: data => {
      const values = Object.fromEntries(data)
      for (const key of ["goalId", "assigneeId", "dueDate"]) values[key] ||= null
      values.dependencyIds = data.getAll("dependencyIds")
      if (ticket) {
        const changes = {}
        for (const [key, value] of Object.entries(values)) {
          const unchanged = key === "dependencyIds"
            ? value.length === (ticket.dependencyIds?.length ?? 0) && value.every(id => ticket.dependencyIds.includes(id))
            : value === (ticket[key] ?? null)
          if (!unchanged) changes[key] = value
        }
        if (!Object.keys(changes).length) return ctx.closeModal()
        return { ...command("tickets/" + encodeURIComponent(ticket.id) + "/edit", { version: ticket.version, ...changes }),
          success: "已更新工单" }
      }
      if (!values.title.trim()) delete values.title
      values.routingRevision = board.triageSettings?.revision
      dispatch?.apply(values)
      const success = values.dispatch ? "已创建工单并派工" : values.assigneeId || automatic ? "工单已创建" : "已创建工单，进入待分配收件箱"
      return { ...command("tickets", values), success, after: item => {
        if (filters.goalId !== item.goalId) filters.goalId = ""
        filters.status = filters.query = ""
      } }
    },
  })
}

export function humanDelivery(ctx, ticket) {
  const command = receipt()
  const save = submit("提交验收", "send")
  save.id = "confirm-human"
  ctx.dialog({
    title: "提交人工交付", eyebrow: code(ticket) + "　/　" + ticket.title, wide: true,
    fields: [
      h("div", "requirements", h("h3", "", "验收标准"), h("p", "prose", ticket.acceptance)),
      field("交付说明", "summary", { rows: 7, maxLength: 32000, placeholder: "说明完成了什么，如何验证，是否有遗留问题" }),
      field("交付依据", "source", { rows: 2, maxLength: 2000, optional: true, placeholder: "例如变更链接、文档位置、提交编号" }),
      hint("将以「" + ctx.board.user.name + "」的身份提交，工单进入待验收。"),
    ],
    actions: [save],
    watch: next => next.tickets.find(t => t.id === ticket.id)?.version,
    onSubmit: values => ({ ...command("tickets/" + encodeURIComponent(ticket.id) + "/submit",
      { version: ticket.version, summary: values.get("summary"), source: values.get("source") }),
      success: "已提交，等待验收" }),
  })
}
