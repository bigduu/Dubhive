import { h, hint, submit, warning } from "./ui.js"
import { bindings } from "./harnesses.js"
import { agentPreview, dispatchable, planPreview } from "./runs.js"

export function handoffChoices(board) {
  const options = new Map()
  const lead = board.profiles[board.projectId]
  const members = board.members ?? []
  if (members.some(m=>m.id===lead.leadId)) options.set("lead", {
    rule:{kind:"lead"}, choice:lead.leadId, label:"项目负责人 · "+lead.leadName,
  })
  for (const m of members) options.set("member:"+m.id,{
    rule:{kind:"member",id:m.id}, choice:m.id, label:"成员 · "+m.name,
  })
  const bots = bindings(board)
  for (const bot of bots.values()) if (!bot.device.git) {
    const choice="bot:"+bot.id
    options.set(choice,{rule:{kind:"bot",id:bot.id,revision:bot.revision},
      choice,label:"智能体 · "+bot.name,preview:()=>agentPreview(bot)})
  }
  for (const flow of board.workflows) if (dispatchable(bots,flow)) {
    const choice="workflow:"+flow.id
    options.set(choice,{rule:{kind:"workflow",id:flow.id,revision:flow.revision},
      choice,label:"工作流 · "+flow.name,preview:()=>planPreview(bots,flow)})
  }
  return options
}

const keyOf = rule => rule.kind==="lead" ? "lead" : rule.kind+":"+rule.id
export function selection(options,rule) {
  if (!rule) return
  const item = options.get(keyOf(rule))
  return item?.rule.revision===rule.revision ? item : null
}

export function handoffSelect(options, column) {
  const option = h("select", { name:"handoff", "aria-label":"进入时交给" },
    new Option("仅移动",""), ...Array.from(options, ([key,o])=>new Option(o.label,key)))
  if (column.handoff) {
    if (selection(options,column.handoff)) option.value=keyOf(column.handoff)
    else option.add(new Option("失效 · 请重新选择","invalid",true,true))
  }
  option.onchange = () => {
    if (option.value==="invalid") return
    option.setCustomValidity("")
    if (option.value) column.handoff=options.get(option.value).rule
    else delete column.handoff
  }
  return option
}

// Preserve the exact destination and order from the drag until confirmation.
export function confirmHandoff(ctx, column, ticket, path, data) {
  const b=ctx.board
  const target=selection(handoffChoices(b),column.handoff)
  if (!target) return ctx.toast("交接对象已变化，请项目管理员重新绑定此列。")
  const error=target.preview && (b.intake.paused ? "项目已暂停接单。" :
    !ticket.acceptance ? "请先打开工单填写验收标准。" :
    ticket.blockedBy?.length ? "请等待前置工单通过验收。" : null)
  const handoff={ ...target.rule, id:target.rule.id ?? target.choice }
  ctx.dialog({
    title:"移入「"+column.name+"」",eyebrow:"确认交接",
    fields:[h("strong","",ticket.title),hint("进入时交给 "+target.label),
      target.preview?.(),error ? warning(error) : hint(target.preview ?
        "确认后立即派工，工单将进入待执行列。取消后保留原位置。" :
        "工单将移入该列并更新负责人。")],
    actions:error ? [] : [submit(target.preview ? "确认并派工" : "移动并指派")],
    watch:next=>[next.ticketOrder[column.id],next.columnRevision,next.profiles[next.projectId]?.leadId,
      next.tickets.find(t=>t.id===ticket.id)?.version,next.intake?.revision],
    onSubmit:error ? undefined : ()=>({path,data:{...data,handoff},success:"已交给 "+target.label})
  })
}
