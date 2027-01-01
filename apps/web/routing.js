import { button, h, hint, icon, stamp, submit, warning } from "./ui.js"
import { code, editTicket } from "./ticket-edit.js"

const phases = {
  idle: ["尚未分析", "triage"], queued: ["等待分析", "clock"], running: ["正在分析", "pulse"],
  suggested: ["分配建议", "triage"], applied: ["已分配", "check"],
  manual: ["人工处理", "person"], failed: ["分析失败", "warning"],
}
const kinds = { member: "成员", bot: "智能体", workflow: "工作流" }
const enabled = mode => mode === "suggest" || mode === "auto"
const destination = target => kinds[target.kind] + " · " + target.name

// The same ticket may have a newer analysis without a newer ticket version.
// A proposal is always acknowledged against its own run, including in dialogs.
export function routingAction(ctx, ticket, decision, run) {
  const { board: b } = ctx
  const settings = b.triageSettings
  if (!ticket.needsTriage || b.routing?.[ticket.id]?.id !== run?.id)
    return ctx.toast("分配进度已更新，请核对后再操作。")
  if (decision === "edit") return editTicket(ctx, ticket, { focus: "acceptance" })
  const command = { path: "tickets/" + encodeURIComponent(ticket.id) + "/routing",
    data: { operationId: crypto.randomUUID(), version: ticket.version, decision, runId: run?.id ?? null,
      ...(decision === "retry" && { settingsRevision: settings?.revision, runStatus: run?.status ?? null }) } }
  if (decision === "takeover")
    return ctx.save({ ...command, success: "已接管，请手动分配工单", after: ctx.closeModal })
  if (settings?.problem) return ctx.toast(settings.problem)
  const apply = decision === "apply"
  const auto = settings?.mode === "auto"
  if (apply ? !run?.canApply || !run.target : !enabled(settings?.mode))
    return ctx.toast("当前分配设置或建议已变化，请重新核对。")
  const title = apply ? "采用分配建议" : run ? "重新分析" : "开始分析"
  const confirm = submit(apply ? "确认分配" : auto ? "分析并自动分配" : "开始分析", apply ? "check" : "triage")
  confirm.id = "confirm-routing"
  ctx.dialog({
    title, eyebrow: b.projects.find(p => p.id === b.projectId).name + "　/　" + code(ticket),
    fields: [
      h("h3", "triage-subject", ticket.title),
      apply ? h("div", "routing-confirm",
        h("strong", "", icon("arrow"), destination(run.target)), run.reason && h("p", "prose", run.reason))
        : hint("将由「" + settings.botName + "」分析当前工单，可能产生模型费用。"),
      apply && run.target.kind !== "member" && warning("将直接派工，执行设备可能修改文件、调用模型并产生费用。交付后仍需人工验收。"),
      !apply && (auto ? warning("项目已允许自动分配。分析后可能直接指派成员或启动智能体、工作流。")
        : hint("只生成建议，由你确认是否采用。")),
    ],
    actions: [confirm],
    watch: next => [next.projectId, next.tickets.find(t => t.id === ticket.id)?.version,
      next.routing?.[ticket.id], next.triageSettings?.revision],
    onSubmit: () => ({ ...command, success: apply ? "已采用分配建议" : "已提交分析请求" }),
  })
}

export function routingRun(run, mode, act, missingAcceptance) {
  if (!run && !(act && enabled(mode))) return null
  const status = run?.status ?? "idle"
  const [label, glyph] = phases[status]
  const pending = status === "queued" || status === "running"
  const suggested = status === "suggested"
  const action = (key, label, glyph, style = "quiet") => {
    const control = button(label, glyph, () => act(key), style)
    control.dataset.routingAction = key
    return control
  }
  const controls = act && [
    (pending || suggested) && action("takeover", "人工接管", "person"),
    !pending && enabled(mode) && action("retry", run ? "重新分析" : "开始分析", run ? "refresh" : "triage"),
    suggested && !run.canApply && missingAcceptance && run.target?.kind !== "member" &&
      action("edit", "补充验收标准", "edit", "light"),
    suggested && run.canApply && action("apply", "采用建议", "check", "light"),
  ].filter(Boolean)
  return h("section", { className: "routing-run", "data-routing-status": status, "aria-label": "分配助手" },
    h("div", "routing-details", h("div", "routing-summary",
      h("strong", "routing-state", icon(glyph), act && status === "applied" ? "上次分配" : label),
      status === "manual" && run.target && h("span", "routing-origin", "原建议"),
      run?.target && h("span", "routing-destination", icon("arrow"), destination(run.target)),
      run?.botName && h("span", "routing-origin", run.botName),
      run?.updatedAt && h("time", { dateTime: run.updatedAt }, stamp(run.updatedAt))),
    run?.reason && h("p", { className: "routing-reason", title: run.reason }, run.reason)),
    controls?.length > 0 && h("div", "routing-actions", controls))
}

// Update this region independently of a pending dispatch form and its drafts.
export function syncRouting(ctx, ticket, host) {
  const box = host.querySelector(".ticket-routing")
  if (!box) return
  const { triageSettings: settings, routing } = ctx.board
  const run = routing?.[ticket.id]
  const key = JSON.stringify([run, settings?.revision, ticket.needsTriage])
  if (box.key === key) return
  box.key = key
  const view = routingRun(run, settings?.mode,
    ticket.needsTriage && (decision => routingAction(ctx, ticket, decision, run)), !ticket.acceptance)
  box.hidden = !view
  box.replaceChildren(...(view ? [view] : []))
}
