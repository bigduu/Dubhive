import { button, h, hint, icon, select, submit, warning } from "./ui.js"
import { bindings } from "./harnesses.js"
import { resources, dispatchable, planPreview } from "./runs.js"
import { code } from "./ticket-code.js"

export function squadConfirmation(board,squad) {
  const roster = [squad.leader,...squad.members]
  const resolve = board => {
    const bots = bindings(board)
    return roster.map(member=>{
      const bot = bots.get(member.botId)
      return bot?.revision===member.botRevision && !bot.device.git ? bot : null
    })
  }
  const bots = resolve(board)
  const ready = bots.every(Boolean)
  const confirm = submit("确认指派","send")
  confirm.disabled = !!board.intake?.paused
  const scope = h("strong")
  const note = h("div","hint")
  const available=bindings(board)
  const flows=board.workflows.filter(w=>w.steps[0]?.mode==="write" && dispatchable(available,w))
  const workflow=select("额外授权代码工作流","gitWorkflow",[["","不授权"],...flows.map(w=>[w.id,w.name+" · v"+w.revision])],"",false)
  const preview=h("div","stack")
  const grant=h("section","stack",workflow,preview)
  const selected=()=>flows.find(w=>w.id===workflow.lastChild.value)
  workflow.lastChild.onchange=()=>{
    const flow=selected()
    preview.replaceChildren(...(flow?[hint("允许队长派出一张代码子单。下列步骤会使用本机权限写入代码、执行检查。"),planPreview(available,flow)]:[]))
  }
  function update(auto) {
    grant.hidden=!auto
    if(!auto) { workflow.lastChild.value="";preview.replaceChildren() }
    scope.textContent = auto ? "授权范围 · 队长和 "+squad.members.length+" 名成员" : "执行者 · 仅队长"
    note.textContent = auto ? "队长可直接派出最多 12 张子单。逐张验收后，队长续接原会话汇总，主单仍需人工验收。" :
      "队长直接提交结果。成员只会在你另行邀请后参与。"
    confirm.replaceChildren(icon("send"),auto?"授权并自动拆单":"确认指派")
  }
  const option = (value,text,auto) => h("label","squad-mode",h("input",{
    name:"squadMode",type:"radio",value,checked:!auto,disabled:auto && !ready,
    onchange:()=>update(auto),
  }),text)
  function member(row,i) {
    const bot = bots[i]
    const access = bot && resources(bot)
    const label = i ? row.role : "队长"
    const description = bot ? [bot.harness.name,bot.device.name,!bot.device.online && "离线排队"].filter(Boolean).join(" · ") :
      "调用权限、绑定或版本已变化"
    return h("div",{className:"squad-person","data-available":!!bot},
      icon(i?"bot":"group"),h("div","grow",h("strong","",row.name),h("small","hint"," v"+row.botRevision),
        h("span","squad-role",label),hint(description),
        access?.length>0 && h("details","",h("summary","","查看 Skill 与 MCP"),access)))
  }
  update(false)
  return {confirm,ready,selected,bindings:b=>[resolve(b).map(bot=>bot && [bot.id,bot.device.id,bot.harness.name]),
    b.workflows.map(w=>[w.id,w.revision,w.disabled]),b.repositories],
    fields:[
      h("div",{className:"squad-modes",role:"radiogroup","aria-label":"小队执行方式"},
        option("leader","仅队长执行",false),option("autonomous","队长自动拆单",true)),note,
      h("section","squad-scope",scope,roster.map(member)),
      flows.length>0 && grant,
      !ready && warning("存在不可调用的成员，请先核对小队配置。当前只能指派队长。"),
      board.intake?.paused ? warning("项目已暂停接单，请恢复后再指派。") :
        hint("本次立即派工。智能体将使用已配置的工具和权限，可能修改文件并产生费用。")
    ]}
}

const phases = {
  planning:"队长拆单中",waiting:"等待子单验收",summarizing:"队长汇总中",review:"汇总待验收",blocked:"小队协作中断",
}
export function squadState(ticket,assignment) {
  if (ticket.assignmentId!==assignment?.id || !["queued","running","review"].includes(ticket.status)) return
  const phase = assignment?.autonomy?.phase
  if (!phase) return
  if (ticket.status==="queued") return phase==="summarizing"?"等待队长汇总":"等待队长拆单"
  return phases[phase]
}

// Only children selected by the frozen plan contribute to the summary.
export function squadOrigin(board,ticket,parent) {
  if (!parent) return
  const plan = board.assignments.find(a=>a.id===parent.assignmentId)
  if (plan?.autonomy?.phase!=="waiting" || plan.status!=="waiting") return
  if (plan.autonomy.gitChildId===ticket.id)
    return hint("本轮授权工作流 · "+plan.autonomy.gitWorkflow.name+" v"+plan.autonomy.gitWorkflow.workflowRevision+"。验收后向队长提供交付摘要、提交编号和测试结论。")
  const member = plan.squad.members.find(m=>m.botId===plan.autonomy.members?.[ticket.id])
  if (!member) return
  const current = board.assignments.find(a=>a.id===ticket.assignmentId)
  const expected = member.name+" v"+member.botRevision
  if (ticket.status==="backlog") return hint("本轮由 "+expected+" 负责。请派给同一版本的成员，以便队长汇总。")
  if (current && (current.botId!==member.botId || current.botRevision!==member.botRevision))
    return warning("本轮指定成员是 "+expected+"。此交付与原计划不符，验收后将中断自动汇总。")
  return hint("由「"+plan.squad.name+"」拆分。全部子单通过验收后，队长将续接原会话汇总。")
}

function stop(ctx,ticket,assignment) {
  const operationId = crypto.randomUUID()
  ctx.dialog({
    title:"停止自动汇总？",eyebrow:code(ticket)+" · "+ticket.title,
    fields:[hint("未开始的子单将退回待办，正在执行的子单需要单独处理。主单会停止等待，可填写意见退回返工。")],
    actions:[submit("确认停止汇总",null,"stop","danger")],
    watch:b=>b.tickets.find(t=>t.id===ticket.id)?.version,
    onSubmit:()=>({path:"tickets/"+ticket.id+"/stop",
      data:{version:ticket.version,assignmentId:assignment.id,operationId},success:"已停止自动汇总"}),
  })
}

export function squadProgress(ctx,ticket,assignment,ticketState) {
  const {board} = ctx
  const {phase,childIds,notice} = assignment.autonomy
  const title = squadState(ticket,assignment) ?? (ticket.status==="accepted"?"小队交付已验收":"本轮小队协作已结束")
  const children = childIds.map(id=>board.tickets.find(t=>t.id===id))
  const accepted = children.filter(t=>t?.status==="accepted").length
  const leader = assignment.squad?.leader.name ?? assignment.botName
  const active = ticket.status==="running" && phase==="waiting"
  const next = children.find(t=>t?.status==="review")
  const retry = children.some(t=>t?.status==="backlog")
  const guidance = {
    planning:"队长会根据工单要求和成员职责创建子单。",
    waiting:retry ? "有子单退回待办。请打开子单，核对原成员与版本后重新派工。" : next ? "打开子单核对交付。全部验收后，队长将续接原会话汇总。" : "全部子单验收后，队长将续接原会话汇总。",
    summarizing:"队长将通过原会话整理子单结果，完成后可验收主单。",
    review:"请根据下方汇总结果验收主单。",
    blocked:ctx.can("review")?"请在下方填写返工意见。":"等待验收人核对执行记录。",
  }
  const child = t=>{
    if (!t) return warning("有一张子单当前不可见，请核对项目权限。")
    const job = board.assignments.find(a=>a.id===t.assignmentId)
    const member = assignment.squad?.members.find(m=>m.botId===assignment.autonomy.members?.[t.id])
    const line = button([h("i","point "+t.status),h("code","",code(t)),h("span","grow truncate",t.title),
      h("span","hint truncate",job?.botName ?? member?.name ?? t.assigneeName ?? "待分配"),
      h("span","squad-child-state",ticketState(board,t)),icon("right")],null,
      event=>{ctx.closeModal();ctx.openTicket({projectId:board.projectId,id:t.id},"board",event)},"squad-child")
    line.dataset.child = t.id
    line.title = t.title
    return line
  }
  const count = children.length
  return h("section",{className:"squad-progress","data-phase":phase,"aria-label":"小队进度"},
    h("div","row",icon("group"),h("strong","grow truncate",assignment.squad?.name ?? "小队协作"),hint("队长 · "+leader),
      active && ctx.can("dispatch") && button("停止自动汇总","stop",()=>stop(ctx,ticket,assignment),"quiet","squad-stop")),
    h("div","row",h("strong",{"aria-live":"polite",className:"grow"},title),
      count>0 && [h("progress",{max:count,value:accepted,"aria-label":"子单验收进度"}),hint(accepted+" / "+count+" 已验收")]),
    notice && warning(notice),squadState(ticket,assignment) && hint(guidance[phase]),
    count>0 && h("div","squad-children",children.map(child)))
}
