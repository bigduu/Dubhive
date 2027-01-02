import { button, h, hint, icon, stamp, submit, warning } from "./ui.js"
import { ticketDestination, ticketDestinations, scopeActions } from "./workspace-context.js"
import { code } from "./ticket-code.js"
import { editTicket } from "./ticket-edit.js"
import { receipt } from "./command.js"
import { picker } from "./picker.js"
import { priority, priorities } from "./project-display.js"

const phases = {
  idle: ["尚未分析", "triage"], queued: ["等待分析", "clock"], running: ["正在分析", "pulse"],
  suggested: ["分配建议", "triage"], applied: ["已分配", "check"],
  manual: ["人工处理", "person"], failed: ["分析失败", "warning"],
}
const kinds = { project:"建议项目", member: "成员", bot: "智能体", workflow: "工作流" }
const enabled = mode => mode === "suggest" || mode === "auto"
const destination = target => kinds[target.kind] + " · " + target.name

function proposedChanges(run) {
  if (!run?.classification || (!run.priorityChanged && !run.addedLabels.length)) return null
  return h("div", "routing-changes",
    h("span", "", run.classified ? "已分类" : "建议"),
    run.priorityChanged && priority(run.classification.priority),
    run.addedLabels.map(label => h("span", "routing-tag", icon("tag"), label)))
}

function reviewFields(run, ticket) {
  if (!run.canClassify) return null
  return h("div", "routing-review",
    run.addedLabels.length > 0 && h("div", "field",
      h("span", "", "新增标签"),
      h("div", "routing-checks", run.addedLabels.map(label =>
        h("label", "", h("input", { type:"checkbox", name:"addLabel", value:label, checked:true }), label)))),
    run.priorityChanged && picker("优先级", "priority", Object.entries(priorities), run.classification.priority),
    ticket.labels?.length > 0 && hint("保留原标签　" + ticket.labels.join("、")),
    ticket.priority && ticket.priority !== "none" && hint("保留原优先级　" + priorities[ticket.priority]))
}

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
  const only = decision === "classify"
  const review = apply || only
  const auto = settings?.mode === "auto"
  if (only ? !run?.canClassify : apply ? !run?.canApply || !run.target : !enabled(settings?.mode))
    return ctx.toast("当前分配设置或建议已变化，请重新核对。")
  const moving = apply && run.target.kind==="project"
  if (moving && (!ticket.canMove || ticket.moveBlocked)) return ctx.toast(ticket.moveBlocked || "请工单创建者或空间管理员确认移动。")
  const projects = moving && ticketDestinations(b).filter(p=>p.id && scopeActions(b,p.id)?.dispatch)
  const title = moving ? "确认项目归属" : only ? "只采用分类" : apply ? "采用分配建议" : run ? "重新分析" : "开始分析"
  const confirm = submit(moving ? "确认移动" : only ? "保存分类" : apply ? "确认分配" : auto ? "分析并自动分配" : "开始分析", review ? "check" : "triage")
  const save = receipt()
  confirm.id = "confirm-routing"
  ctx.dialog({
    title, eyebrow: ticketDestination(b).name + "　/　" + code(ticket),
    fields: [
      h("h3", "triage-subject", ticket.title),
      review ? h("div", "routing-confirm",
        only ? h("strong", "", "保留在待分配，不启动派工") : h("strong", "", icon("arrow"), destination(run.target)),
        run.reason && h("p", "prose", run.reason))
        : hint("将由「" + settings.botName + "」分析当前工单，可能产生模型费用。"),
      review && reviewFields(run, ticket),
      moving && picker("移到项目","projectId",projects.map(p=>[p.id,p.name]),run.target.id,true),
      moving && hint("移动后仅新项目的成员和访客可见，清空自定义字段。编号、标题和内容保持不变。"),
      moving && h("label","choice",h("input",{type:"checkbox",name:"triage"}),"同时按目标项目规则重新分析，可能直接派工并产生费用"),
      apply && !moving && run.target.kind !== "member" && warning("将直接派工，执行设备可能修改文件、调用模型并产生费用。交付后仍需人工验收。"),
      !review && settings.categorizes && hint("按分配规则建议分类，已有标签和已设置的优先级会保留。"),
      !review && (auto ? warning("已允许自动分配。分析后可能直接指派成员或启动智能体、工作流。")
        : hint("只生成建议，由你确认是否采用。")),
    ],
    actions: [confirm],
    watch: next => [next.projectId, next.tickets.find(t => t.id === ticket.id)?.version,
      next.routing?.[ticket.id], next.triageSettings?.revision, moving && next.projectActions],
    onSubmit: data => {
      if (moving) {
        const proposal = {runId:run.id,triage:data.has("triage")}
        if (run.canClassify) proposal.adjustment={labels:data.getAll("addLabel"),priority:data.get("priority") ?? run.classification.priority}
        return {...save("/tickets/"+encodeURIComponent(ticket.id)+"/move",{version:ticket.version,projectId:data.get("projectId"),proposal}),
          after:ctx.relocateTicket,success:"已确认工单归属"}
      }
      if (!review || !run.canClassify)
        return { ...command, success: apply ? "已采用分配建议" : "已提交分析请求" }
      const adjustment = { labels:data.getAll("addLabel"), priority:data.get("priority") ?? run.classification.priority }
      if (only && !adjustment.labels.length && (!run.priorityChanged || adjustment.priority === "none"))
        throw Error("请保留至少一项分类改动。")
      const { operationId, ...input } = command.data
      return { ...save(command.path, { ...input, adjustment }),
        success: only ? "已保存分类，等待人工分配" : "已确认分类和分配" }
    },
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
    suggested && run.target && !run.canApply && missingAcceptance && run.target.kind !== "member" &&
      action("edit", "补充验收标准", "edit", "light"),
    suggested && run.canClassify && action("classify", "只采用分类", "tag", run.canApply ? "quiet" : "light"),
    suggested && run.canApply && action("apply", "采用建议", "check", "light"),
  ].filter(Boolean)
  return h("section", { className: "routing-run", "data-routing-status": status, "aria-label": "分配助手" },
    h("div", "routing-details", h("div", "routing-summary",
      h("strong", "routing-state", icon(glyph), act && status === "applied" ? "上次分配" : suggested && !run.target ? "分类建议" : label),
      status === "manual" && run.target && h("span", "routing-origin", "原建议"),
      run?.target && h("span", "routing-destination", icon("arrow"), destination(run.target)),
      run?.botName && h("span", "routing-origin", run.botName),
      run?.updatedAt && h("time", { dateTime: run.updatedAt }, stamp(run.updatedAt))),
    proposedChanges(run),
    run?.reason && h("p", { className: "routing-reason", title: run.reason }, run.reason)),
    controls?.length > 0 && h("div", "routing-actions", controls))
}

// Update this region independently of a pending dispatch form and its drafts.
export function syncRouting(ctx, ticket, host) {
  const box = host.querySelector(".ticket-routing")
  if (!box) return
  const { triageSettings: settings, routing } = ctx.board
  const last = routing?.[ticket.id]
  const run = last?.status==="manual" && ticket.status!=="backlog" ? null : last
  const key = JSON.stringify([run, settings?.revision, ticket.needsTriage])
  if (box.key === key) return
  box.key = key
  const view = routingRun(run, settings?.mode,
    ticket.needsTriage && (decision => routingAction(ctx, ticket, decision, run)), !ticket.acceptance)
  box.hidden = !view
  box.replaceChildren(...(view ? [view] : []))
}
