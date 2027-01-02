import { squadStore } from './storage/assignment.js'
import { check, current } from './data.js'
import { hasNativeSession } from './threads.js'
import { parsePlan, squadBlock } from './squad-plan.js'

export function squadAutonomy(db,store,{allowed,createTicket,columns,summarize,update,activity}) {
  const squads = squadStore(db)
  const reason = (p,a)=>squadBlock(store,allowed,p,a)

  function block(p,a,notice) {
    a.notice=notice+' 已停止自动协作，请核对后退回待办。'
    a.autonomy={...a.autonomy,phase:'blocked',notice:a.notice}
    a.handoffStopped=true
    return update(p,a,'review')
  }

  function recheck(project) {
    for (const {project:p, assignment:a} of squads.active(project)) {
      if (a.handoffStopped) continue
      const notice=reason(p,a)
      if (!notice) continue
      if (a.status==='waiting') block(p,a,notice)
      else {
        a.handoffStopped=true
        a.notice=notice+' 当前执行结束后不会自动交接。'
        update(p,a,a.status)
      }
    }
  }

  // A nested SQLite savepoint makes a multi-member plan all-or-nothing.
  // A bad plan still acknowledges the durable completion receipt.
  const split=db.transaction((p,a)=>{
    check(hasNativeSession(a) && a.resumable,'队长未提供可持久续接的原生会话。',409)
    const tasks=parsePlan(a)
    const parent=store.get(p,'ticket',a.ticketId)
    const scope={projectId:p,user:squads.actor(a.actor),...columns(p),squadPlanId:a.id}
    const children=tasks.map(task=>createTicket(scope,{...task,parentId:parent.id,goalId:parent.goalId}))
    const childIds=children.map(t=>t.id)
    const members=Object.fromEntries(children.flatMap((t,i)=>tasks[i].dispatch.botId ? [[t.id,tasks[i].dispatch.botId]]:[]))
    const gitChild=children.find((t,i)=>tasks[i].dispatch.workflowId)
    const run=gitChild && store.get(p,'assignment',gitChild.assignmentId).workflow.runId
    a.autonomy={phase:'waiting',childIds,members,...(gitChild && {gitChildId:gitChild.id,gitRunId:run,gitWorkflow:a.autonomy.gitWorkflow})}
    const waiting=update(p,a,'waiting','running')
    activity(p,waiting,scope.user,'dispatched','队长「'+a.botName+'」已派出 '+children.length+' 张子单，等待逐张验收。')
  })

  function completed(p,a) {
    const notice=reason(p,a)
    if (notice) return block(p,a,notice)
    if (a.autonomy.phase==='summarizing') {
      a.autonomy.phase='review'
      return update(p,a,'review')
    }
    try { split(p,a) }
    catch (error) {
      if (![400,403,404,409].includes(error.status)) throw error
      return block(p,a,error.message)
    }
  }

  const resume=db.transaction((p,parent,plan,deliveries)=>{
    const next=summarize(p,parent,plan,deliveries)
    activity(p,store.get(p,'ticket',parent.id),squads.actor(plan.actor),'dispatched','子单全部通过验收，已续接队长「'+next.botName+'」的原会话汇总。')
  })

  // Only an accepted child in the frozen set is a barrier participant.
  // A duplicate receipt or a later assignment cannot cross the barrier twice.
  function participating(p,child) {
    if (!child.parentId) return
    const parent=store.get(p,'ticket',child.parentId)
    if (!parent.assignmentId) return
    const plan=store.get(p,'assignment',parent.assignmentId)
    if (plan.status==='waiting' && plan.autonomy?.childIds.includes(child.id)) return {parent,plan}
  }

  function detached(p,child) {
    const participant=participating(p,child)
    if (participant) block(p,participant.plan,'子单已移出原父工单。')
  }

  function accepted(p,child) {
    const participant=participating(p,child)
    if (!participant) return
    const {parent,plan}=participant
    const notice=reason(p,plan)
    if (notice) return block(p,plan,notice)
    const children=plan.autonomy.childIds.map(key=>store.get(p,'ticket',key))
    if (children.some(t=>t.parentId!==parent.id)) return block(p,plan,'子单已移出原父工单。')
    if (!children.every(t=>t.status==='accepted')) return
    const deliveries=[]
    for (const t of children) {
      const result=store.get(p,'assignment',t.assignmentId)
      if(plan.autonomy.gitChildId===t.id){
        const flow=result.workflow
        if(!flow || flow.runId!==plan.autonomy.gitRunId || result.squadPlanId!==plan.id ||
           result.status!=='accepted' || result.outcome!=='pass' || flow.index!==flow.steps.length-1 || !result.git?.head)
          return block(p,plan,'代码子单交付与已授权的工作流运行不一致。')
        deliveries.push({number:t.number,title:t.title,workflow:flow.name,head:result.git.head,
          check:result.git.check && {name:result.git.check.name,exitCode:result.git.check.exitCode},
          delivery:result.summary,review:result.note})
        continue
      }
      if (result.status!=='accepted' || result.botId!==plan.autonomy.members[t.id] || !result.summary ||
          !plan.squad.members.some(m=>m.botId===result.botId && m.botRevision===result.botRevision))
        return block(p,plan,'子单交付人与队长指定的成员不一致。')
      deliveries.push({number:t.number,title:t.title,member:result.botName,delivery:result.summary,review:result.note})
    }
    try { resume(p,parent,plan,deliveries) }
    catch (error) {
      if (![400,403,404,409].includes(error.status)) throw error
      block(p,plan,error.message)
    }
  }

  function stop(p,a,actor,input) {
    current(a.id,input.assignmentId)
    const ticket=block(p,a,'已由人工停止等待子单。')
    activity(p,ticket,actor,'edited','停止自动汇总，已执行的子单仍需单独处理。')
    return ticket
  }
  return {completed,accepted,detached,recheck,stop}
}
