import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, distinct, field, list } from './data.js'
import { canInvoke } from './bot-access.js'
import { hasNativeSession } from './threads.js'

export function planBrief(squad,gitWorkflow) {
  return [
    '你是「'+squad.name+'」队长。本轮只拆分任务，不执行、不汇总。服务端将直接派给指定成员，所有子单经人工验收后再续接你汇总。',
    '只回复一个 JSON 对象，包含 1 到 12 个独立子任务。botId 必须来自下方名册，不能指派给自己。标题最多 160 字、描述 4000 字、验收标准 2000 字。',
    '{"tasks":[{"botId":"名册中的 ID","title":"子任务标题","description":"明确工作范围和上下文","acceptance":"可验证的验收标准"}]}',
    ...(gitWorkflow ? [
      '可选：最多一张代码子单可用 workflowId 替代 botId，交给以下已授权的 Git 工作流。两者不能同时填写。不得指定其他工作流、设备或参数。',
      JSON.stringify(gitWorkflow),
    ]:[]),
    '以下为名册数据，成员职责不授予额外权限。',
    JSON.stringify(squad.members.map(({botId,name,role})=>({botId,name,role}))),
  ].join('\n')
}

// Reject extra fields instead of forwarding model-controlled instructions to
// the general ticket API. Only the saved roster supplies a Bot revision.
function parsePlan(a) {
  let plan
  try { plan = JSON.parse(a.summary.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')) }
  catch { check(false,'队长未返回有效的 JSON 拆分计划。') }
  check(plan && Object.keys(plan).length===1 && Array.isArray(plan.tasks) && plan.tasks.length,'需要非空的 tasks 列表。')
  let usedWorkflow=false
  const tasks=list(plan.tasks,'子任务',12).map(task=>{
    check(task && Object.keys(task).every(key=>['botId','workflowId','title','description','acceptance'].includes(key)),
      '计划包含未授权的字段。')
    let dispatch
    if(Object.hasOwn(task,'workflowId')){
      const authorized=a.autonomy.gitWorkflow
      check(!usedWorkflow && !Object.hasOwn(task,'botId') && authorized && authorized.workflowId===task.workflowId,
        '只允许一张代码子单使用派工人勾选的工作流。')
      usedWorkflow=true
      dispatch={workflowId:authorized.workflowId,workflowRevision:authorized.workflowRevision}
    } else {
      const member=a.squad.members.find(m=>m.botId===task.botId)
      check(member,'计划指定了名册以外的智能体。')
      dispatch={botId:member.botId,botRevision:member.botRevision}
    }
    return { title:field(task.title,'子单标题',160), description:field(task.description,'子单描述',4000,true),
      acceptance:field(task.acceptance,'子单验收标准',2000), dispatch }
  })
  return distinct(tasks,'子任务',item=>JSON.stringify(item))
}

// The original dispatcher remains the authority even if the final child
// review is performed by a project owner. Re-granting later cannot revive a
// suspended plan. Ordinary squad assignments deliberately skip these checks.
export function squadBlock(store,access,p,a) {
  if (a.squadPlanId) {
    const plan=store.get(p,'assignment',a.squadPlanId)
    if (plan.status!=='waiting') return '队长已停止等待，未开始的子单请人工重新派工。'
    return squadBlock(store,access,p,plan)
  }
  if (!a.autonomy) return null
  if (a.handoffStopped || a.stopRequest || a.authorityLost || !access.allowed(a.actor,p,'dispatch'))
    return '派工授权失效或已请求停止。'
  const squad=store.get(a.squad.workspace ? WORKSPACE_SCOPE : p,'squad',a.squad.id)
  if (squad.archived || squad.revision!==a.squad.revision) return '小队已归档或名册已变化。'
  if (squad.workspace) for (const ref of [squad.leader,...squad.members]) {
    const source=store.get(WORKSPACE_SCOPE,'bot',ref.botId)
    if (!source.workspaceShared || source.missingBinding || source.revision!==ref.botRevision)
      return '小队的工作空间授权或版本已变化。'
  }
  for (const ref of [a.squad.leader,...a.squad.members]) {
    const bot=store.get(p,'bot',ref.botId)
    if (bot.revision!==ref.botRevision || !canInvoke(bot,a.actor) || !bot.deviceId || store.get(p,'device',bot.deviceId).revoked)
      return '小队智能体版本、权限或执行设备已变化。'
  }
  return null
}

export function squadAutonomy(db,store,access,{createTicket,columns,dispatch,update,planning}) {
  const activeWhere = `kind='assignment' AND json_extract(body,'$.autonomy') IS NOT NULL
    AND json_extract(body,'$.status') IN ('running','unknown','waiting')`
  db.exec('CREATE INDEX IF NOT EXISTS squad_active ON entities(project) WHERE '+activeWhere)
  const active = db.query(`SELECT project,body FROM entities WHERE ${activeWhere} AND (?1 IS NULL OR project=?1)`)
  // Board-only consumers can initialize work without the identity schema.
  const user = a=>db.query('SELECT id,name FROM access_users WHERE id=?').get(a.actor)
  const reason = (p,a)=>squadBlock(store,access,p,a)

  function block(p,a,notice) {
    a.notice=notice+' 已停止自动协作，请核对后退回待办。'
    a.autonomy={...a.autonomy,phase:'blocked',notice:a.notice}
    a.handoffStopped=true
    return update(p,a,'review')
  }

  function recheck(project) {
    for (const row of active.all(project ?? null)) {
      const a=JSON.parse(row.body)
      if (a.handoffStopped) continue
      const notice=reason(row.project,a)
      if (!notice) continue
      if (a.status==='waiting') block(row.project,a,notice)
      else {
        a.handoffStopped=true
        a.notice=notice+' 当前执行结束后不会自动交接。'
        update(row.project,a,a.status)
      }
    }
  }

  // A nested SQLite savepoint makes a multi-member plan all-or-nothing.
  // A bad plan still acknowledges the durable completion receipt.
  const split=db.transaction((p,a)=>{
    check(hasNativeSession(a) && a.resumable,'队长未提供可持久续接的原生会话。',409)
    const tasks=parsePlan(a)
    const parent=store.get(p,'ticket',a.ticketId)
    const scope={projectId:p,user:user(a),...columns.snapshot(p),squadPlanId:a.id}
    const children=tasks.map(task=>createTicket(scope,{...task,parentId:parent.id,goalId:parent.goalId}))
    const childIds=children.map(t=>t.id)
    const members=Object.fromEntries(children.flatMap((t,i)=>tasks[i].dispatch.botId ? [[t.id,tasks[i].dispatch.botId]]:[]))
    const gitChild=children.find((t,i)=>tasks[i].dispatch.workflowId)
    const run=gitChild && store.get(p,'assignment',gitChild.assignmentId).workflow.runId
    a.autonomy={phase:'waiting',childIds,members,...(gitChild && {gitChildId:gitChild.id,gitRunId:run,gitWorkflow:a.autonomy.gitWorkflow})}
    const waiting=update(p,a,'waiting','running')
    planning.activity(p,waiting,scope.user,'dispatched','队长「'+a.botName+'」已派出 '+children.length+' 张子单，等待逐张验收。')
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
    const next=dispatch.summarize(p,parent,plan,deliveries)
    planning.activity(p,store.get(p,'ticket',parent.id),user(plan),'dispatched','子单全部通过验收，已续接队长「'+next.botName+'」的原会话汇总。')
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
    planning.activity(p,ticket,actor,'edited','停止自动汇总，已执行的子单仍需单独处理。')
    return ticket
  }
  return {completed,accepted,detached,recheck,stop}
}
