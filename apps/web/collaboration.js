import { ticketCode } from "./ticket-code.js"
import { h, button, tool, hint, field, submit, icon, empty } from "./ui.js"
import { picker } from "./triage-picker.js"
import { squadConfirmation } from "./squad.js"
import { bindings } from "./harnesses.js"

const executors = board => [...bindings(board).values()].filter(b=>!b.device.git)
const rosterChoices = b => executors(b).filter(bot=>b.projectId || bot.workspaceShared)
const editable = (ctx,squad) => squad?.workspace || !ctx.board.projectId
  ? !ctx.board.projectId && (!squad || ctx.board.user.admin || squad.creatorId===ctx.board.user.id)
  : ctx.can("manage")
const botRef = bot => ({botId:bot.id,botRevision:bot.revision})
const squadRef = squad => ({squadId:squad.id,squadRevision:squad.revision})
const entity = item => item ? {id:item.id,revision:item.revision} : {}
const label = ticket => ticketCode(ticket.number)+" · "+ticket.title
const targetsKey = b=>[b.bots.map(a=>[a.id,a.revision,a.canInvoke]),b.squads,b.quickActions?.map(a=>[a.id,a.revision])]
const paths = {squads:"collaboration/squads",actions:"collaboration/actions"}
const locate = (list,id)=>list.find(a=>a.id===id)

export function assistants(board) {
  if (!board.permissions.includes("dispatch")) return []
  const bots = executors(board)
  const eligible = (board.squads ?? []).filter(s=>!s.archived && !s.unavailable &&
    locate(bots,s.leader.botId)?.revision===s.leader.botRevision)
  return [
    ...eligible.map(s=>({name:s.name,description:"小队 · "+s.leader.name,ref:squadRef(s),id:s.id})),
    ...bots.map(bot=>({name:bot.name,description:"智能体 · "+bot.device.name,ref:botRef(bot),id:bot.id})),
  ]
}

function executorFor(board,quick) {
  const candidate=locate(assistants(board),quick.squadId ?? quick.botId)
  if (candidate && candidate.ref.botRevision===quick.botRevision && candidate.ref.squadRevision===quick.squadRevision)
    return candidate
}

function command(path,data,success,reopen) {
  return {path,data:{...data,operationId:crypto.randomUUID()},success,reopen}
}

function squadEditor(ctx,current,reopen) {
  const bots=rosterChoices(ctx.board)
  const leader=picker("队长","leader",bots.map(b=>[b.id,b.name+" · "+b.device.name]),current?.leader.botId,bots.length>6)
  const roster=bots.map(bot=>{
    const existing=current?.members.find(m=>m.botId===bot.id)
    const select=h("input",{type:"checkbox",name:"member",value:bot.id,checked:!!existing,"aria-label":"选择 "+bot.name})
    const role=h("input",{name:"role-"+bot.id,placeholder:"填写职责",maxLength:200,required:true,
      "aria-label":bot.name+" 的职责",value:existing?.role || ""})
    const row=h("div","squad-member",h("label","row",select,h("span","truncate",bot.name)),role)
    const sync=()=>{
      row.hidden=bot.id===leader.lastChild.value
      select.disabled=row.hidden
      role.disabled=row.hidden||!select.checked
    }
    select.onchange=sync
    sync()
    return {row,sync}
  })
  leader.lastChild.onchange=()=>roster.forEach(r=>r.sync())
  const gone=current?.members.filter(m=>!locate(bots,m.botId))
  ctx.dialog({
    eyebrow:ctx.board.projectId ? "项目小队" : "工作空间 · 智能体小队",title:current?"编辑小队":"新建小队",
    fields:[field("小队名称","name",{value:current?.name ?? "",maxLength:80,placeholder:"例如，交付质量小队"}),
      leader,hint("指派工单时可选择仅由队长执行，或授权队长自动拆单给下列成员。这里只列出可调用的普通执行设备。"),
      h("div","stack",h("strong","","成员与职责"),...roster.map(r=>r.row)),
      gone?.length>0 && hint("保存后将移除不可用成员："+gone.map(m=>m.name).join("、"))],
    actions:[submit(current?"保存小队":"创建小队","check")],watch:targetsKey,
    onSubmit(data){
      const members=data.getAll("member").map(id=>({...botRef(locate(bots,id)),role:data.get("role-"+id)}))
      if (!members.length) throw Error("请至少选择一名成员并填写职责。")
      return command(paths.squads,{...entity(current),name:data.get("name"),members,
        leader:botRef(locate(bots,data.get("leader")))},"小队已保存",reopen)
    },
  })
}

function quickEditor(ctx,current,reopen) {
  const targets=assistants(ctx.board)
  const existing=current && executorFor(ctx.board,current)
  const choices=[["private","仅我可用"]]
  if (ctx.can("manage")) choices.push(["project","项目派工成员"])
  const target=picker("执行者","executor",targets.map(t=>[t.id,t.name+" · "+t.description]),existing?.id,targets.length>6)
  if(current && !existing) {
    target.lastChild.selectedIndex=-1
    target.lastChild.dispatchEvent(new Event("change"))
  }
  ctx.dialog({
    eyebrow:"工单快捷操作",title:current?"编辑快捷操作":"新建快捷操作",watch:targetsKey,
    fields:[field("名称","name",{value:current?.name ?? "",maxLength:80,placeholder:"例如，生成验收清单"}),
      target,current&&!existing&&hint("原执行者已变化，请重新选择。"),
      current ? hint(current.visibility==="project"?"项目派工成员可用":"仅我可用") :
        picker("可见范围","visibility",choices,"private"),
      field("提示词","prompt",{rows:5,maxLength:3000,value:current?.prompt ?? "",
        placeholder:"结合工单验收标准和最近交付，列出尚需确认的事项。"}),
      hint("执行时附上工单要求和最近交付摘要。操作名称、补充说明及回复会公开到工单，请勿填写敏感信息。")],
    actions:[submit(current?"保存操作":"创建操作","check")],
    onSubmit(data){
      const executor=locate(targets,data.get("executor"))
      if (!executor) throw Error("请选择执行者。")
      return command(paths.actions,{...entity(current),...executor.ref,name:data.get("name"),
        visibility:current?.visibility ?? data.get("visibility"),prompt:data.get("prompt")},"快捷操作已保存",reopen)
    },
  })
}

function runAction(ctx,ticket,action) {
  const executor=executorFor(ctx.board,action)
  ctx.dialog({
    title:action.name,eyebrow:label(ticket),
    fields:[h("div","row",icon(executor.ref.squadId?"group":"bot"),h("strong","",executor.name),hint(executor.description)),
      h("p","prose",action.prompt),field("补充说明","body",{optional:true,rows:2,maxLength:3600}),
      hint("将发送工单要求和最近交付摘要。执行者将公开回复，主负责人和工单状态保持不变。")],
    actions:[submit("执行并公开回复","play")],
    watch:b=>[locate(b.tickets,ticket.id)?.version,targetsKey(b)],
    onSubmit:data=>command("collaboration/ask",{actionId:action.id,actionRevision:action.revision,
      confirm:true,ticketId:ticket.id,version:ticket.version,body:data.get("body")},"已请求协助"),
  })
}

function assign(ctx,ticket,squad) {
  const plan = squadConfirmation(ctx.board,squad)
  ctx.dialog({title:"指派给「"+squad.name+"」",eyebrow:label(ticket),
    fields:plan.fields,actions:[plan.confirm],
    watch:b=>[locate(b.tickets,ticket.id)?.version,targetsKey(b),b.intake?.paused,plan.bindings(b)],
    onSubmit:values=>{
      const autonomous=values.get("squadMode")==="autonomous"
      if (autonomous && !plan.ready) throw Error("请检查成员版本和调用权限。")
      const flow=autonomous && plan.selected()
      return command("collaboration/assign",{confirm:true,ticketId:ticket.id,version:ticket.version,
        ...(flow && {gitWorkflow:{workflowId:flow.id,workflowRevision:flow.revision}}),
        ...squadRef(squad),...(autonomous && {autonomous:true})},autonomous?"已交给队长拆单":"已派给队长")
    },
  })
}

export function squadEntry(ctx,ticket) {
  return ticket.canEdit && ctx.can("dispatch") &&
    button("指派小队","group",()=>library(ctx,"squads",ticket),"quiet","assign-squad")
}

function library(ctx,kind,ticket) {
  const b=ctx.board,squads=kind==="squads",title=squads?"智能体小队":"快捷操作"
  const records=(squads?b.squads:b.quickActions) ?? []
  const canManage=item=>squads?editable(ctx,item):item?.visibility==="project"?ctx.can("manage"):ctx.can("dispatch")
  const reopen=next=>library(next,kind,ticket&&locate(next.board.tickets,ticket.id))
  const edit=item=>(squads?squadEditor:quickEditor)(ctx,item,reopen)
  const targets=assistants(b)
  const ready=squads ? rosterChoices(b).length>=2 : executors(b).length>0
  function lifecycle(item) {
    const action=item.archived?"恢复":"归档"
    ctx.dialog({title:action+"「"+item.name+"」？",fields:[hint(item.archived?
      "恢复后请检查执行者和调用权限。":"归档后不能发起新的调用。已派出的任务和历史记录将保留。")],
      actions:[submit("确认"+action,"check")],watch:targetsKey,
      onSubmit:()=>command(paths[kind],{...entity(item),archived:!item.archived},"已"+action,reopen)})
  }
  function row(item) {
    const target=squads?locate(targets,item.id):executorFor(b,item)
    const use=ticket&&target&&!item.archived
    const caption=squads?(item.workspace?"工作空间 · ":"")+"队长 "+item.leader.name+" · "+item.members.length+" 名成员":
      [(item.visibility==="private"?"仅我":"项目"),target?.name,"已用 "+item.uses+" 次"].filter(Boolean).join(" · ")
    const details=h("details","collab-row",h("summary","row",icon(squads?"group":"play"),
      h("div","grow",h("strong","",item.name),hint(caption)),icon("down")),
      h("div","collab-content",squads?item.members.map(m=>h("p","",m.name+" · "+m.role)):h("p","prose",item.prompt),
        !target&&!item.archived&&hint("执行者不可用，请检查版本及调用权限。"),
        canManage(item)&&h("div","row",!item.archived&&ready&&button("编辑","edit",()=>edit(item),"quiet"),
          button(item.archived?"恢复":"归档",null,()=>lifecycle(item),"quiet"))))
    return h("div","collab-line",details,use&&button(squads?"指派":"执行",null,
      ()=>squads?assign(ctx,ticket,item):runAction(ctx,ticket,item),"light"))
  }
  const active=records.filter(x=>!x.archived),archived=records.filter(x=>x.archived)
  ctx.dialog({title,eyebrow:ticket?label(ticket):b.projectId?"项目协作":"工作空间",className:"collab-library",
    fields:[active.length?active.map(row):empty(squads?"group":"play","暂无"+title,
      squads?"选择队长和成员，明确各自职责。":"保存常用提示词和执行者，从工单直接发起协助。"),
      archived.length>0&&h("details","",h("summary","hint","已归档 · "+archived.length),archived.map(row)),
      !ready&&hint(squads?"需要至少两个可以调用的普通智能体。":"请先绑定一个可调用的普通智能体。"),
      squads&&button("管理工作空间小队","group",()=>ctx.navigate("squads"),"quiet")],
    actions:[canManage()&&ready&&button(squads?"新建小队":"新建快捷操作","plus",()=>edit(),"primary")],
    watch:targetsKey,live:reopen})
}

// Roster management is always scoped to the workspace, even with no projects.
export function squadPage(ctx,topbar) {
  const b=ctx.board
  const count=rosterChoices(b).length
  const ready=count>=2
  const archived=ctx.filters.archivedSquads===true
  const rows=b.squads.filter(item=>item.archived===archived)
  const create=()=>squadEditor(ctx)
  topbar.append(h("span","grow"),ready ? button("新建小队","plus",create,"primary","create-squad")
    : button("管理智能体","bot",()=>ctx.navigate("agents"),"light"))
  function inspect(item) {
    const live=next=>{
      const fresh=locate(next.board.squads,item.id)
      if (fresh) squadDetails(next,fresh)
      else next.closeModal()
    }
    squadDetails(ctx,item)
    function squadDetails(current,squad) {
      const action=squad.archived?"恢复":"归档"
      const edit=editable(current,squad)
      const change=()=>current.dialog({title:action+"「"+squad.name+"」？",
        fields:[hint(squad.archived?"恢复后将再次检查智能体授权。":"后续自动拆单和汇总会停止，已有工单和交付记录会保留。")],
        actions:[submit("确认"+action,"check")],watch:targetsKey,
        onSubmit:()=>command(paths.squads,{...entity(squad),archived:!squad.archived},"已"+action)})
      current.dialog({title:squad.name,eyebrow:"工作空间小队 · v"+squad.revision,drawer:true,
        fields:[hint("创建者 · "+squad.creatorName),h("h3","","队长"),h("div","row",icon("bot"),squad.leader.name),
          h("h3","","成员与职责"),squad.members.map(m=>h("div","squad-person",icon("bot"),h("div","",m.name,hint(m.role)))),
          squad.unavailable && hint("成员权限或版本已变化，请核对后重新保存。")],
        actions:edit?[button(action,null,change,"quiet"),!squad.archived&&rosterChoices(current.board).length>=2&&
          button("编辑小队","edit",()=>squadEditor(current,squad,live),"primary")]:[],watch:targetsKey,live})
    }
  }
  return h("section",{id:"squads",className:"project-tools"},
    h("div","row",h("span","grow hint","可直接指派无项目工单。项目需要分别授权队长和所有成员。"),
      button(archived?"当前小队":"已归档","history",()=>{ctx.filters.archivedSquads=!archived;ctx.redraw()},"quiet")),
    rows.length ? h("div","section-list",rows.map(item=>button([
      icon("group"),h("div","grow",h("strong","",item.name),
        hint("队长 "+item.leader.name+" · "+item.members.length+" 名成员 · "+item.creatorName+" 创建")),
      item.unavailable && hint("需更新"),icon("right")],null,()=>inspect(item),"resource"))) :
      empty("group",archived?"暂无已归档小队":"还没有智能体小队",
        archived?null:ready?"创建小队后，派工时可选择仅队长执行或自动拆单。":
          "已有 "+count+" 个可选智能体。请为至少两个绑定普通执行环境的智能体开启「允许工作空间派工」。",
        !archived && !ready && button("查看智能体","bot",()=>ctx.navigate("agents"),"primary")))
}

export function directoryTools(ctx) {
  return [button("小队","group",()=>library(ctx,"squads"),"light","agent-squads"),
    ctx.can("dispatch")&&button("快捷操作","play",()=>library(ctx,"actions"),"light","agent-actions")]
}

export function assistanceTools(ctx,ticket,invite) {
  if (!ctx.can("dispatch")) return []
  const b=ctx.board
  const squad=locate(b.assignments,ticket.assignmentId)?.squad
  const controls=[button("快捷操作","play",()=>library(ctx,"actions",ticket),"quiet","ticket-actions-list")]
  if (squad) {
    controls.push(button(squad.name,"group",()=>{
      ctx.dialog({title:squad.name,eyebrow:"本次派工 · v"+squad.revision,
        fields:[h("strong","","队长 · "+squad.leader.name),squad.members.map(m=>{
          const current=locate(assistants(b),m.botId)
          return h("div","row",h("span","grow",m.name+" · "+m.role),
            current?.ref.botRevision===m.botRevision ? button("邀请协助","chat",()=>{ctx.closeModal();invite(current)}) : hint("绑定已变化或无权调用"))
        })]})
    },"quiet","ticket-squad"))
  }
  return controls
}
