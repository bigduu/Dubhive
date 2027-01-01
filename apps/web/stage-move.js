import { h, hint, submit } from "./ui.js"
import { bindings } from "./harnesses.js"
import { dispatchable, planPreview } from "./runs.js"

const stageOf = step => step && "step:" + (step.boardStage || step.name)
const denied = error => ({error})

function dispatchPreview(ctx,ticket,flow,lane,label) {
  const board = ctx.board
  const bots = bindings(board)
  if (!dispatchable(bots,flow)) return ctx.toast("工作流绑定已失效或无使用权限，请核对智能体。")
  const data = {
    operationId:crypto.randomUUID(),version:ticket.version,
    workflowId:flow.id,workflowRevision:flow.revision,
    stageTarget:{lane,settingsRevision:board.workflowSettings.revision,intakeRevision:board.intake.revision},
  }
  ctx.dialog({
    title:"进入「"+label+"」",eyebrow:"确认派工 · "+flow.name+" v"+flow.revision,
    fields:[h("strong","",ticket.title),hint("验收标准 · "+ticket.acceptance),
      planPreview(bots,flow),hint("将立即按上述流程派工。后续由执行结果驱动，最终交付仍需人工验收。")],
    actions:[submit("确认并派工","send")],
    watch:b=>[b.workflowSettings,b.intake.revision,b.tickets.find(t=>t.id===ticket.id)?.version,b.bots,
      b.workflows.find(f=>f.id===flow.id)?.revision,b.devices.map(d=>[d.id,d.revoked,d.harnesses,d.checkoutId,d.repositoryUnavailable])],
    onSubmit:()=>({path:"tickets/"+ticket.id+"/dispatch",data,success:"已交给 "+flow.name}),
  })
}

// This only proposes a command. The server resolves the same target from
// the current project default or the run's immutable execution plan.
export function stageDestination(ctx,source,target) {
  const b = ctx.board, t = source.cards[source.index], lane = target.id
  const manual = lane.startsWith("column:") && b.boardColumns.find(c=>c.id===lane.slice(7))
  if (source.id===lane) return denied("请在状态看板调整列内顺序。")
  if (t.status==="backlog") {
    if (!ctx.can("dispatch")) return denied("需要派工权限。")
    if (manual) return {sort:true,label:target.name}
    const flow = b.workflows.find(f=>f.id===b.workflowSettings.defaultId)
    if (!flow || flow.disabled) return denied("请先设置项目默认工作流。")
    if (stageOf(flow.steps[0])!==lane) return denied("请先进入「"+(flow.steps[0].boardStage || flow.steps[0].name)+"」，不能跳过工作流步骤。")
    if (b.intake.paused) return denied("项目已暂停接单。")
    if (!t.acceptance?.trim()) return denied("请先填写验收标准。")
    if (t.blockedBy?.length) return denied("请先完成前置工单。")
    return {prompt:"预览派工 · "+flow.name,confirm:()=>dispatchPreview(ctx,t,flow,lane,target.name)}
  }
  const a = b.assignments.find(a=>a.id===t.assignmentId)
  if (!a || t.status==="accepted") return denied("当前工单不可移动。")
  const flow = a.workflow
  const move = (action,prompt,index) => ({action,prompt,label:target.name,columnId:manual?.id,
    stageTarget:{lane,index,...(manual && {columnRevision:b.columnRevision})}})
  if (b.ciBlocked?.[t.id] && !a.pendingReview) return denied("请先等待 CI 通过，或在工单内处理等待条件。")
  if (manual?.handoff) return denied("请先退回未绑定交接的手动列。")
  if (["scheduled","queued"].includes(t.status) && manual && !flow?.sequence && !flow?.index && ctx.can("dispatch"))
    return move("cancel","确认取消派工")
  if (t.status!=="review") return denied("请等待执行端交付，不能手动跳过步骤。")
  if (!ctx.can("review")) return denied("需要验收权限。")
  const handler = a.pendingReview && flow.steps[flow.index].humanStep
  if (manual && (!handler || handler.memberId===b.user.id || ctx.can("manage"))) return move("rework","确认退回待办")
  if (a.handoffStopped || a.authorityLost || ["planning","waiting","summarizing","blocked"].includes(a.autonomy?.phase))
    return denied("当前流程已暂停或仍在协作，请在工单内核对。")
  if (a.pendingReview) {
    if (handler && handler.memberId!==b.user.id) return denied("请由指定处理人提交结果。")
    const next = flow.index+1, back = a.returnIndex
    const approve = stageOf(flow.steps[next])===lane
    const repair = stageOf(flow.steps[back])===lane
    if (approve && repair) return denied("下一步和返工步骤同名，请在工单内选择操作。")
    if (approve) return move("approve","审查并交给 "+flow.steps[next].name,next)
    if (repair) return move("return","打回原会话修复",back)
    return denied("请按当前交接顺序审查，不能跳过后续步骤。")
  }
  if (lane==="accepted" && (!flow || a.outcome==="pass" && flow.index===flow.steps.length-1))
    return move("accept","确认最终验收")
  return denied("请完成流程后再验收，或退回待办。")
}
