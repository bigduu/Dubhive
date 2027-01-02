import { button, choice, field, h, hint, icon, select, stamp, submit, tool, warning } from "./ui.js"
import { bindings, mayInvoke } from "./harnesses.js"
import { dispatchable, agentPreview, planPreview } from "./runs.js"
import { code } from "./ticket-code.js"
import { receipt } from "./command.js"

// Keep the exact revision and the preview together. A Git device can only
// participate through a compatible workflow.
export function automationTarget(ctx) {
  const { board } = ctx
  const bots = bindings(board)
  const targets = new Map()
  for (const bot of bots.values()) {
    if (bot.device.git || (!board.projectId && !bot.workspaceShared)) continue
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
  const address = new URL((rule?.integration ? "/api/links/" : "/api/hooks/") + encodeURIComponent(result.id), location.origin).href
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
  const body = { eventId: "build-001", ...(rule?.eventType && {eventType:rule.eventType}), ...(rule?.sha && { sha: rule.sha, status: "success" }) }
  ctx.dialog({
    title: rule?.integration ? "保存项目连接" : rule?.sha ? "接入 CI 结果" : "接入 Webhook",
    fields: [
      hint("密钥只在这里显示一次，请保存到调用端的密钥管理中。重新生成后旧密钥将失效。"),
      part("POST 地址", address),
      part("Bearer 密钥", result.token, true),
      rule?.integration ? hint(rule.integration === "github" ?
        "将地址和密钥设置为签名适配器的 DUBHIVE_HOOK_URL 和 DUBHIVE_HOOK_TOKEN。GitHub Webhook 使用独立的签名密钥。" :
        "使用独立管理工具，配置 DUBHIVE_LINK_URL 和 DUBHIVE_LINK_TOKEN。") : h("div", "automation-code",
        h("strong", "", "请求示例"),
        h("pre", "", "Authorization: Bearer <密钥>\nContent-Type: application/json\n\n" + JSON.stringify(body, null, 2))),
      !rule?.integration && hint("每个事件使用唯一 eventId，重试时沿用原值。" +
        (rule?.sha ? "状态可填 pending、success 或 failure，仅接收当前绑定提交的结果。" : "")),
      rule?.sha && hint("接入 GitHub Actions 时，请将 workflow_run 事件发给签名验证服务，由它向此地址发送结果。" +
        (rule.ciMode === "repair" ? "修复后沿用同一地址和密钥，改用新提交的完整 SHA。" : "")),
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
  if (rule.kind === "ci") {
    const label = rule.ciMode === "repair" ? "CI 失败自动打回" : "CI 通过后续接"
    return label + " · " + rule.sha.slice(0, 8)
  }
  if (rule.kind === "reply") return (rule.memberName || "指定成员") + (rule.commentId ? "回复指定评论" : "发表评论")
  const children = board.tickets.filter(t => t.parentId === rule.ticketId)
  return "子工单全部验收 · " + children.filter(t => t.status === "accepted").length + " / " + children.length
}

export function actionLink(run, rule) {
  const match = /^https:\/\/github\.com\/[\w-]{1,100}\/[\w.-]{1,100}\/actions\/runs\/([1-9]\d{0,19})$/.exec(run.runUrl)
  if (!match) return null
  const status = run.ciStatus ?? (rule?.failedHeads?.includes(run.sha) ? "failure" :
    rule?.status === "fired" && run.sha === rule.sha ? "success" : null)
  const result = { success: "通过", failure: "失败", pending: "运行中" }[status]
  return h("a", { className: "ci-run", href: run.runUrl, target: "_blank", rel: "noopener noreferrer",
    title: run.reason }, result && result + " · ", "GitHub Actions #" + match[1], run.sha && " · " + run.sha.slice(0, 8))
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
  const latest = resume && b.assignments.find(a => a.id === ticket.assignmentId)
  const sha = latest?.git?.head
  const flow = latest?.workflow
  const budget = Math.min(2, (flow?.maxReworks ?? 2) - (flow?.reworks ?? 0))
  const repairable = sha && flow && resume.git?.mode === "write" && resume.git.head === sha && !latest.handoffStopped &&
    latest.outcome === "pass" && flow.index + 1 === flow.steps.length && budget > 0
  const children = b.tickets.filter(t => t.parentId === ticket.id)
  const choices = [
    ["children", "全部子工单通过验收"],
    ["reply", "指定成员回复"],
    ...(sha ? [["ci", "当前提交的 CI 结果"]] : []),
  ]
  const trigger = select("等待条件", "kind", choices, children.length ? "children" : sha ? "ci" : "reply")
  trigger.lastChild.options[0].disabled = !children.length
  const members = (b.waitMembers || []).map(m => [m.id, m.name])
  const person = select("指定成员", "memberId", [["", "选择成员"], ...members], "")
  const comments = b.activity.filter(a => a.kind === "comment" && a.ticketId === ticket.id).reverse()
    .map(a => [a.id, a.actorName + " · " + a.body.replace(/\s+/g," ").slice(0, 52)])
  const reply = select("回复范围", "commentId", [["", "此工单下任意新评论"], ...comments], "", false)
  const condition = h("div", "wait-options")
  const connection = (b.connections || []).find(c => c.kind === "github" && c.alias === resume?.git?.repository)
  const source = connection && select("CI 来源","source",[[connection.id,connection.repo],["hook","单独回调"]],connection.id)
  const repo=connection && b.repositories?.find(r=>r.id===connection.alias)
  const writer=connection && b.devices.find(d=>d.id===resume.deviceId && !d.revoked)
  const dest=writer?.git?.publish
  const canPublish=connection && ctx.can("manage") && repo?.deviceIds.includes(writer?.id) &&
    dest?.repo===connection.repo && dest.prefix===connection.prefix
  const publication=connection && (canPublish ?
    choice("autoPublish","yes",false,"由 "+writer.name+" 自动发布交付分支",
      (dest.transport==="ssh"?"推送至 GitHub · "+dest.repo:"仅推送至本机镜像")+"。修复并完成所有步骤后，继续发布新提交。") :
    hint("当前需手动发布。自动发布需要管理员、项目仓库映射和开发机的发布授权。"))
  if(source) source.lastChild.onchange=()=>{
    const manual=source.lastChild.value==="hook"
    publication.hidden=manual
    if(canPublish) publication.firstChild.checked=false
  }
  const mode = select("收到 CI 结果后", "ciMode", [
    ["continue", "通过后续接，失败时人工处理"],
    ["repair", "失败时自动打回，通过后人工验收"],
  ], "continue")
  mode.lastChild.options[1].disabled = !repairable
  const instruction = field("续接指令", "instruction", { rows: 3, maxLength: 4000, placeholder: "满足条件后，请智能体做什么？" })
  const repair = field("打回时的修复要求", "instruction", { rows: 3, maxLength: 4000, placeholder: "请复现失败的测试，修复后重新提交并说明原因。" })
  const message = h("div")
  const policy = hint("")
  const command = receipt()
  const target = !resume && automationTarget(ctx)
  const day = 86400000
  const now = Date.now()
  const date = field("等待截止时间（本机时区）", "deadline", {
    type: "datetime-local", min: localTime(now), value: localTime(now + day), max: localTime(now + 365 * day),
  })
  const confirm = submit("", "clock")
  confirm.disabled = !!target && !target.available
  function refreshPolicy() {
    const autoRepair = trigger.lastChild.value === "ci" && mode.lastChild.value === "repair"
    confirm.replaceChildren(icon("clock"), autoRepair ? "开启 CI 自动打回" : resume ? "确认等待并自动续接" : "确认等待并自动派工")
    message.replaceChildren(autoRepair ? repair : instruction)
    policy.textContent = autoRepair ? "修复后检查新提交。最多打回 " + budget + " 次，超限或超时转人工核对。" :
      "满足条件后仅触发一次。超时或工单版本变化时转人工核对。"
  }
  function refresh() {
    const kind = trigger.lastChild.value
    refreshPolicy()
    condition.replaceChildren(...(kind === "reply" ? [person, reply,
      hint("仅统计创建等待之后的评论。指定一条评论后，只认直接回复。")] :
      kind === "ci" ? [mode, source || "", publication || "", h("code", "wait-sha", sha), hint(connection ? "项目回调分支为 "+connection.prefix+flow.runId+"，选择单独回调可另建密钥。" : repairable ? "保存后显示 CI 回调地址与密钥。" :
        budget <= 0 ? "已达工作流返工上限，无法自动打回。" : "自动打回需要完成 Git 工作流，并能续接当前提交的开发会话。")] :
      [hint("当前 " + children.filter(t => t.status === "accepted").length + " / " + children.length +
        " 张已验收。包含后续新增的直属子工单。移出子工单后需人工核对。")]))
  }
  mode.lastChild.onchange = refreshPolicy
  trigger.lastChild.onchange = refresh
  refresh()
  ctx.dialog({
    title: "设置等待条件", eyebrow: code(ticket) + " · " + ticket.title, className: "wait-editor",
    fields: [trigger, condition, date, policy,
      h("div", "rule"),
      resume ? [h("div", "row", icon("chat"), h("strong", "", "续接 " + resume.botName + " 的原会话")), message] :
        [target.field, target.preview]],
    actions: [confirm],
    watch: next => [next.tickets.find(t => t.id === ticket.id)?.version, rules(next, ticket).filter(active),
      next.devices.map(d=>[d.id,d.checkoutId,d.repositoryUnavailable]),
      next.connections, next.repositories, next.waitMembers, next.bots.map(bot => [bot.id, bot.revision, bot.canInvoke]),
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
      if (kind === "ci") {
        data.sha = sha
        if (connection && values.get("source") === connection.id) data.connectionId = connection.id
        if(data.connectionId && canPublish && values.get("autoPublish")==="yes") data.publishRevision=repo.revision
        if (values.get("ciMode") === "repair") data.ciMode = "repair"
      }
      return { ...command("automations", data), success: "已设置等待条件",
        ...(kind === "ci" && !data.connectionId && receiveHook(data)) }
    },
  })
}

function changeRule(ctx, rule, rotate) {
  const command = receipt()
  const cancel = rule.ciMode === "repair" ? "将解除 CI 验收限制并停止自动打回。已派发的修复任务会继续执行。" :
    "将停止监听这条条件，保留工单与原执行记录。"
  ctx.dialog({
    title: rotate ? "重新生成 CI 密钥？" : "取消等待？",
    fields: [h("strong", "", waitLabel(ctx.board, rule)), hint(rotate ?
      "原密钥将立即失效。请同步更新 CI 配置。" : cancel)],
    actions: [submit(rotate ? "重新生成" : "确认取消等待")],
    watch: next => next.automations.find(r => r.id === rule.id)?.revision,
    onSubmit: () => ({ ...command("automations/" + rule.id + (rotate ? "/rotate" : "/cancel"),
      { revision: rule.revision }), ...(rotate ? receiveHook(rule) : { success: "已取消等待" }) }),
  })
}

export function ticketWait(ctx, ticket) {
  const { board } = ctx
  const entries = rules(board, ticket)
  const gate = board.ciBlocked?.[ticket.id] && entries.find(r => r.ciMode === "repair" && (active(r) || r.status === "attention"))
  const last = gate || entries.find(active) || entries.sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
  const live = last && active(last)
  const manage = (live || gate) && (last.actor === board.user.id || ctx.can("manage"))
  const setup = canWait(board, ticket) && button("设置等待条件", "clock", () => createWait(ctx, ticket), "quiet", "wait-setup")
  const host = h("section", { id: "ticket-wait", "aria-label": "等待条件" })
  for (const pr of board.pulls || []) if(pr.ticketId===ticket.id)
    host.append(h("a",{href:pr.url,rel:"noopener noreferrer",target:"_blank",className:"ci-run"},
      "PR #"+pr.number+" · "+({open:"开放",merged:"已合并",closed:"已关闭"}[pr.state])+" · "+pr.sha.slice(0,8)))
  if (!last || last.status === "cancelled") {
    if (setup) host.append(setup)
    else host.hidden = !host.childNodes.length
    return host
  }
  const published = last.publication?.sha===last.sha && last.publication
  const publisher = last.publisher
  const retryPublish = () => {
    const op=receipt()
    ctx.dialog({title:"重试发布",fields:[hint("将从 "+publisher.deviceName+" 重新发布 "+last.sha.slice(0,8)+" 到 "+last.branch+"。")],
      actions:[submit("确认重试","refresh")],
      onSubmit:()=>op("repositories/retry",{ruleId:last.id,revision:last.revision})})
  }
  const state = { waiting:"等待中", paused:"已暂停", attention:"待人工核对", fired:"已触发" }[last.status]
  const repair = last.ciMode === "repair"
  const historical = repair && last.status === "fired" && last.latestId !== ticket.assignmentId
  const phase = historical ? "上次交付的 CI 已通过" : live && last.phase === "repairing" ? "原会话修复中" : live ? "等待 CI 结果" : last.status === "fired" ? "CI 已通过" : state
  const links = last.runs.map(run => actionLink(run, last)).filter(Boolean)
  const title = repair ? [phase, last.sha.slice(0, 8), last.repairs > 0 && "已打回 " + last.repairs + " 次"].filter(Boolean).join(" · ") :
    state + " · " + waitLabel(board, last)
  host.dataset.status = last.status
  host.append(h("div", "row wait-summary",
    icon(last.status === "attention" ? "warning" : last.status === "fired" ? "check" : "clock"),
    h("div", "grow", h("strong", "", title),
      hint([last.targetName, live && "截止 " + stamp(last.deadline),
        repair && last.status === "fired" ? stamp(last.lastRunAt) : last.reason].filter(Boolean).join(" · ")),
      last.branch && hint("交付分支 "+last.branch),
      publisher && live && last.phase!=="repairing" && h("div","row",
        hint(publisher.deviceName+" · "+(publisher.transport==="ssh"?"GitHub":"本机镜像")+" · "+
          (published ? published.status==="published"?"发布已确认":"发布未确认，请核对远端和 Client 授权":"等待开发机空闲后发布")),
        published?.status==="failed" && ctx.can("manage") && button("重试发布","refresh",retryPublish,"quiet")),
      links.length > 0 && h("div", "ci-links", links)),
    setup, manage && live && !last.connectionId && last.kind === "ci" && tool("重新生成 CI 密钥", "refresh", () => changeRule(ctx, last, true)),
    manage && button("取消等待", null, () => changeRule(ctx, last, false), "quiet", "wait-cancel")))
  return host
}
