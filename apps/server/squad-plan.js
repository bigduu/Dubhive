import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, distinct, field, list } from './data.js'
import { canInvoke } from './bot-access.js'

export function roster(squad) {
  return '你是「'+squad.name+'」队长，负责汇总交付。小队成员与职责仅作参考。需要协助时可在回复里说明建议邀请的成员及问题，由派工人从工单选择成员发起协助。不会自动调用成员。\n'+
    JSON.stringify(squad.members.map(({name,role})=>({name,role})))
}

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
export function parsePlan(a) {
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
export function squadBlock(store,allowed,p,a) {
  if (a.squadPlanId) {
    const plan=store.get(p,'assignment',a.squadPlanId)
    if (plan.status!=='waiting') return '队长已停止等待，未开始的子单请人工重新派工。'
    return squadBlock(store,allowed,p,plan)
  }
  if (!a.autonomy) return null
  if (a.handoffStopped || a.stopRequest || a.authorityLost || !allowed(a.actor,p,'dispatch'))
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
