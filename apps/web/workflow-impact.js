import { ticketCode } from "./ticket-code.js"
import { h, hint } from "./ui.js"

// Only count the current assignment. History can contain several visits to a
// step, and even several runs of the same definition for a single ticket.
export function revisionImpact(b,flow) {
  const active = new Map(b.tickets.filter(t=>t.assignmentId && !["accepted","backlog"].includes(t.status))
    .map(t=>[t.assignmentId,t]))
  const pinned = b.assignments.flatMap(a => {
    const t = active.get(a.id)
    return t && a.workflow?.id===flow.id ? [{number:t.number, title:t.title, revision:a.workflow.revision}] : []
  })
  const bound = x => x?.kind==="workflow" && x.id===flow.id && x.revision===flow.revision
  const references = [
    ...b.boardColumns.filter(c=>bound(c.handoff)).map(c=>"列「"+c.name+"」"),
    ...(b.automations || []).filter(r=>["waiting","paused"].includes(r.status) &&
      r.dispatch?.workflowId===flow.id && r.dispatch.workflowRevision===flow.revision).map(r=>"自动化「"+r.name+"」"),
    ...(b.triageSettings?.targets?.some(bound)?["智能分配"]:[]),
  ]
  return {pinned,references,defaultFlow:b.workflowSettings.defaultId===flow.id}
}

function changes(old,draft) {
  const labels = []
  for (let i=0;i<Math.max(old.steps.length,draft.steps.length);i++) {
    const a = old.steps[i], b = draft.steps[i]
    const items = []
    if (!a) items.push("新增 "+b.name)
    else if (!b) items.push("移除 "+a.name)
    else {
      if (a.name!==b.name) items.push(a.name+" → "+b.name)
      if ((a.boardStage||a.name)!==(b.boardStage||b.name)) items.push("看板阶段")
      if (a.botId!==b.botId || a.botRevision!==b.botRevision) items.push("智能体绑定")
      if ((a.mode||"text")!==b.mode || a.instructions!==b.instructions) items.push("执行方式或指引")
      if ((a.onFailure??null)!==b.onFailure) items.push("返工路径")
      if (!!a.reviewRequired!==!!b.reviewRequired ||
          ["name","instructions","memberId"].some(k=>a.humanStep?.[k]!==b.humanStep?.[k])) items.push("人工交接")
    }
    if (items.length) labels.push("第 "+(i+1)+" 步 · "+items.join("、"))
  }
  if (old.name!==draft.name) labels.push("工作流名称")
  if ((old.maxReworks??2)!==draft.maxReworks) labels.push("自动返工上限")
  return labels
}

export function impactPreview(flow,read) {
  const root = h("section","wf-impact")
  function refresh(board) {
    const expanded = root.querySelector('details')?.open
    const {pinned,references,defaultFlow} = revisionImpact(board,flow)
    const draft = read()
    const diff = changes(flow,draft)
    if (flow.steps.some((step,index)=>{
      const bot=board.bots.find(b=>b.id===draft.steps[index]?.botId)
      const device=bot && board.devices.find(d=>d.id===bot.deviceId)
      return device && step.checkoutId!==device.checkoutId
    })) diff.push("保存后使用当前项目的新仓库绑定。")
    const route = draft.steps.flatMap(s=>[s.boardStage || s.name || "未命名",
      ...(s.reviewRequired ? [s.humanStep?.name || "人工审查"] : [])])
    const space = board.projectId == null
    root.replaceChildren(h("h3","","保存影响 · v"+flow.revision+" → v"+(flow.revision+1)),
      h("p","",route.concat("人工验收").join(" → ")),
      ...diff.map(hint),
      hint((defaultFlow?(space?"工作空间默认流程将更新。":"项目默认流程将更新。"):"")+
        "新派工使用新版本，"+(space?"工作空间中 ":"")+pinned.length+" 张进行中的工单保留原版本。"),
      space && hint("引用该工作流的项目会使用新定义。项目需要对每一步的智能体有使用权限。"),
      ...(pinned.length?[h("details",{open:expanded},h("summary","","查看原版本工单"),
        pinned.map(t=>hint(ticketCode(t.number)+" · v"+t.revision+" · "+t.title)))]:[]),
      ...(references.length?[h("p","wf-alert","以下绑定不会自动升级，保存后需重新确认。"+references.join("、"))]:[]))
  }
  return {root,refresh}
}
