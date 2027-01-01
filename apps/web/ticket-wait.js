import { button, field, h, hint, icon, select, stamp, submit, tool, warning } from "./ui.js"
import { bindings, mayInvoke } from "./harnesses.js"
import { dispatchable, agentPreview, planPreview } from "./runs.js"
import { code, receipt } from "./ticket-edit.js"

// Keep the exact revision and the preview together. A Git device can only
// participate through a compatible workflow.
export function automationTarget(ctx) {
  const { board } = ctx
  const bots = bindings(board)
  const targets = new Map()
  for (const bot of bots.values()) {
    if (bot.device.git) continue
    targets.set("bot:" + bot.id, {
      label: "智能体 · " + bot.name + " · " + bot.device.name,
      dispatch: { botId: bot.id, botRevision: bot.revision },
      preview: () => agentPreview(bot),
    })
  }
  for (const flow of board.workflows) {
    if (!dispatchable(bots, flow)) continue
    targets.set("workflow:" + flow.id, {
      label: "工作流 · " + flow.name + " · " + flow.steps.length + " 步",
      dispatch: { workflowId: flow.id, workflowRevision: flow.revision },
      preview: () => planPreview(bots, flow),
    })
  }
  const available = targets.size > 0
  const choices = [["", available ? "选择智能体或工作流" : "暂无可用的派工目标"],
    ...Array.from(targets, ([id, target]) => [id, target.label])]
  const picker = select("自动派给", "automationTarget", choices, "")
  const input = picker.lastChild
  const preview = h("div", "automation-preview")
  input.disabled = !available
  input.onchange = () => {
    const target = targets.get(input.value)
    preview.hidden = !!available && !target
    preview.replaceChildren(...(target ? [target.preview()] : available ? [] :
      [warning("需要有调用权限的智能体或工作流。请检查执行设备与授权。")]))
  }
  input.onchange()
  function payload() {
    const target = targets.get(input.value)
    if (!target) throw new Error("请选择派工目标。")
    return target.dispatch
  }
  return { field: picker, preview, available, payload }
}

export function showHook(ctx, result, rule) {
  if (!result?.token) {
    ctx.toast("密钥只显示一次，如未保存请重新生成。")
    return
  }
  const address = new URL("/api/hooks/" + encodeURIComponent(result.id), location.origin).href
  const part = (label, text, hidden = false) => {
    const input = h("input", { value: text, type: hidden ? "password" : "text",
      readOnly: true, "aria-label": label, autocomplete: "off" })
    const copy = tool("复制" + label, "copy", async () => {
      try {
        await navigator.clipboard.writeText(text)
        ctx.toast("已复制" + label)
      } catch {
        input.focus()
        input.select()
        ctx.toast("请手动复制选中的内容。")
      }
    })
    const reveal = hidden && button("显示", null, () => {
      const show = input.type === "password"
      input.type = show ? "text" : "password"
      reveal.textContent = show ? "隐藏" : "显示"
    }, "quiet")
    return h("div", "field", label, h("div", "row automation-copy", input, reveal, copy))
  }
  const body = { eventId: "build-001", ...(rule?.sha && { sha: rule.sha, status: "success" }) }
  ctx.dialog({
    title: rule?.sha ? "接入 CI 结果" : "接入 Webhook",
    fields: [
      hint("密钥只在这里显示一次，请保存到调用端的密钥管理中。重新生成后旧密钥将失效。"),
      part("POST 地址", address),
      part("Bearer 密钥", result.token, true),
      h("div", "automation-code",
        h("strong", "", "请求示例"),
        h("pre", "", "Authorization: Bearer <密钥>\nContent-Type: application/json\n\n" + JSON.stringify(body, null, 2))),
      hint("每个事件使用唯一 eventId，重试时沿用原值。" +
        (rule?.sha ? "状态可填 pending、success 或 failure，仅接收此提交的结果。" : "")),
    ],
    actions: [button("完成", "check", ctx.closeModal, "primary")],
  })
}

function continuation(board, ticket) {
  if (ticket.status !== "review" || board.assignments.find(a => a.id === ticket.assignmentId)?.pendingReview) return
  return board.assignments.find(a => a.ticketId === ticket.id && a.canContinue && mayInvoke(board, a))
}
const active = rule => ["waiting", "paused"].includes(rule.status)
const rules = (board, ticket) => (board.automations ?? []).filter(r => r.ticketId === ticket.id &&
  ["children", "reply", "ci"].includes(r.kind))

export function canWait(board, ticket) {
  return board.permissions.includes("dispatch") && !!ticket.acceptance && !rules(board, ticket).some(active) &&
    (ticket.status === "backlog" || !!continuation(board, ticket))
}

export function waitLabel(board, rule) {
  if (rule.kind === "ci") return "CI 通过 · " + rule.sha.slice(0, 8)
  if (rule.kind === "reply") return (rule.memberName || "指定成员") + (rule.commentId ? "回复指定评论" : "发表评论")
  const children = board.tickets.filter(t => t.parentId === rule.ticketId)
  return "子工单全部验收 · " + children.filter(t => t.status === "accepted").length + " / " + children.length
}

function localTime(ms) {
  const date = new Date(ms)
  return new Date(ms - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function receiveHook(rule) {
  let saved
  return { after: result => { saved = result }, reopen: fresh => showHook(fresh, saved, rule) }
}

export function createWait(ctx, ticket) {
  const b = ctx.board
  if (!canWait(b, ticket)) return ctx.toast("请检查验收标准、工单状态和当前等待条件。")
  const resume = continuation(b, ticket)
  const sha = resume && b.assignments.find(a => a.id === ticket.assignmentId)?.git?.head
  const children = b.tickets.filter(t => t.parentId === ticket.id)
  const choices = [
    ["children", "全部子工单通过验收"],
    ["reply", "指定成员回复"],
    ...(sha ? [["ci", "当前提交的 CI 通过"]] : []),
  ]
  const trigger = select("等待条件", "kind", choices, children.length ? "children" : sha ? "ci" : "reply")
  trigger.lastChild.options[0].disabled = !children.length
  const members = (b.waitMembers || []).map(m => [m.id, m.name])
  const person = select("指定成员", "memberId", [["", "选择成员"], ...members], "")
  const comments = b.activity.filter(a => a.kind === "comment" && a.ticketId === ticket.id).reverse()
    .map(a => [a.id, a.actorName + " · " + a.body.replace(/\s+/g," ").slice(0, 52)])
  const reply = select("回复范围", "commentId", [["", "此工单下任意新评论"], ...comments], "", false)
  const condition = h("div", "wait-options")
  const command = receipt()
  const target = !resume && automationTarget(ctx)
  const day = 86400000
  const now = Date.now()
  const date = field("等待截止时间（本机时区）", "deadline", {
    type: "datetime-local", min: localTime(now), value: localTime(now + day), max: localTime(now + 365 * day),
  })
  const confirm = submit(resume ? "确认等待并自动续接" : "确认等待并自动派工", "clock")
  confirm.disabled = !!target && !target.available
  function refresh() {
    const kind = trigger.lastChild.value
    condition.replaceChildren(...(kind === "reply" ? [person, reply,
      hint("仅统计创建等待之后的评论。指定一条评论后，只认直接回复。")] :
      kind === "ci" ? [h("code", "wait-sha", sha), hint("保存后显示 CI 回调地址与密钥。失败时交由人工处理。")] :
      [hint("当前 " + children.filter(t => t.status === "accepted").length + " / " + children.length +
        " 张已验收。包含后续新增的直属子工单。移出子工单后需人工核对。")]))
  }
  trigger.lastChild.onchange = refresh
  refresh()
  ctx.dialog({
    title: "设置等待条件", eyebrow: code(ticket) + " · " + ticket.title, className: "wait-editor",
    fields: [trigger, condition, date, hint("满足条件后仅触发一次。超时或工单版本变化时转人工核对。"),
      h("div", "rule"),
      resume ? [h("div", "row", icon("chat"), h("strong", "", "续接 " + resume.botName + " 的原会话")),
        field("续接指令", "instruction", { rows: 3, maxLength: 4000, placeholder: "满足条件后，请智能体做什么？" })] :
        [target.field, target.preview]],
    actions: [confirm],
    watch: next => [next.tickets.find(t => t.id === ticket.id)?.version, rules(next, ticket).filter(active),
      next.waitMembers, next.bots.map(bot => [bot.id, bot.revision, bot.canInvoke]),
      next.workflows.map(w => [w.id, w.revision, w.disabled]),
      next.tickets.filter(t => t.parentId === ticket.id).map(t => [t.id,t.status])],
    onSubmit(values) {
      const kind = values.get("kind")
      const deadline = new Date(values.get("deadline"))
      if (!(deadline.getTime() > Date.now())) throw new Error("请选择未来的等待截止时间。")
      const data = { kind, ticketId: ticket.id, version: ticket.version, deadline: deadline.toISOString(),
        ...(resume ? { instruction: values.get("instruction").trim() } : { dispatch: target.payload() }) }
      if (kind === "reply") {
        data.memberId = values.get("memberId")
        if (values.get("commentId")) data.commentId = values.get("commentId")
      }
      if (kind === "ci") data.sha = sha
      return { ...command("automations", data), success: "已设置等待条件",
        ...(kind === "ci" && receiveHook(data)) }
    },
  })
}

function changeRule(ctx, rule, rotate) {
  const command = receipt()
  ctx.dialog({
    title: rotate ? "重新生成 CI 密钥？" : "取消等待？",
    fields: [h("strong", "", waitLabel(ctx.board, rule)), hint(rotate ?
      "原密钥将立即失效。请同步更新 CI 配置。" : "将停止监听这条条件，保留工单与原执行记录。")],
    actions: [submit(rotate ? "重新生成" : "确认取消等待")],
    watch: next => next.automations.find(r => r.id === rule.id)?.revision,
    onSubmit: () => ({ ...command("automations/" + rule.id + (rotate ? "/rotate" : "/cancel"),
      { revision: rule.revision }), ...(rotate ? receiveHook(rule) : { success: "已取消等待" }) }),
  })
}

export function ticketWait(ctx, ticket) {
  const { board } = ctx
  const entries = rules(board, ticket)
  const last = entries.find(active) ?? entries.sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
  const live = last && active(last)
  const manage = live && (last.actor === board.user.id || ctx.can("manage"))
  const setup = canWait(board, ticket) && button("设置等待条件", "clock", () => createWait(ctx, ticket), "quiet", "wait-setup")
  const host = h("section", { id: "ticket-wait", "aria-label": "等待条件" })
  if (!last || last.status === "cancelled") {
    if (setup) host.append(setup)
    else host.hidden = true
    return host
  }
  const state = { waiting:"等待中", paused:"已暂停", attention:"待人工核对", fired:"已触发" }[last.status]
  host.dataset.status = last.status
  host.append(h("div", "row wait-summary",
    icon(last.status === "attention" ? "warning" : last.status === "fired" ? "check" : "clock"),
    h("div", "grow", h("strong", "", state + " · " + waitLabel(board, last)),
      hint([last.targetName, live && "截止 " + stamp(last.deadline), last.reason].filter(Boolean).join(" · "))),
    setup, manage && last.kind === "ci" && tool("重新生成 CI 密钥", "refresh", () => changeRule(ctx, last, true)),
    manage && button("取消等待", null, () => changeRule(ctx, last, false), "quiet", "wait-cancel")))
  return host
}
