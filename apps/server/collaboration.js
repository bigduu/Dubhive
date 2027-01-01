import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { rosterMember, sharedSquads } from './workspace-squads.js'
import { check, current, distinct, field, id, list, now, requireRole } from './data.js'

// An assistance request owns a fresh native thread. It never inherits a private
// chat or enters the ticket's primary assignment / review state machine.
export function createCollaboration(db, store, work, target, send) {
  const live = db.query(`SELECT json_extract(body,'$.assist.ticketId') ticketId,
    json_extract(body,'$.assist.commentId') commentId, json_extract(body,'$.status') status
    FROM entities WHERE project=? AND kind='chat-turn' AND json_extract(body,'$.assist') IS NOT NULL
    AND json_extract(body,'$.status') IN ('queued','running')`)
  const visible = (action, actor) => action.visibility === 'project' || action.ownerId === actor
  function snapshot({projectId:p, user, permissions}) {
    const dispatch = permissions.includes('dispatch')
    const squads = p===WORKSPACE_SCOPE ? [] : store.all(p,'squad')
    if (dispatch) squads.push(...sharedSquads(db,store,p,user))
    return { squads,
      quickActions:dispatch ? store.all(p,'quick-action').filter(a=>visible(a,user.id)) : [],
      assists:live.all(p) }
  }
  function member(p,actor,input) {
    if (p===WORKSPACE_SCOPE) return rosterMember(store,p,actor,input)
    const {bot} = target(p,actor,input?.botId,input?.botRevision)
    current(bot.revision,input?.botRevision)
    return { botId:bot.id,botRevision:bot.revision,name:bot.name }
  }
  function resolve(p,actor,input) {
    if (input.squadId == null) return member(p,actor,input)
    check(input.botId == null,'请选择一个执行者。')
    const squad = (p!==WORKSPACE_SCOPE && store.all(p,'squad').find(s=>s.id===input.squadId)) ||
      sharedSquads(db,store,p,{id:actor}).find(s=>s.id===input.squadId && !s.unavailable)
    check(squad,'当前范围没有可用的该小队。',404)
    current(squad.revision,input.squadRevision)
    check(!squad.archived,'小队已归档。',409)
    // Only the leader runs. Naming another member never grants an invocation.
    return { ...member(p,actor,squad.leader), squad }
  }
  function save(scope,kind,input) {
    const {projectId:p,user,permissions} = scope
    const previous = input.id == null ? null : store.get(p,kind,input.id)
    const shared = kind==='squad' && p===WORKSPACE_SCOPE
    if (shared) check(!previous || user.admin || previous.creatorId===user.id,'仅创建者和空间管理员可以修改小队。',403)
    else if (kind === 'squad' || previous?.visibility === 'project' || input.visibility === 'project')
      requireRole(permissions,'manage')
    if (kind === 'quick-action' && previous) check(visible(previous,user.id),'找不到该操作。',404)
    current(previous?.revision,input.revision)
    const base = { id:previous?.id ?? id(), revision:(previous?.revision ?? 0)+1,updatedAt:now() }
    if (previous && typeof input.archived === 'boolean') {
      return store.put(p,kind,{ ...previous,...base,archived:input.archived })
    }
    const name = field(input.name,'名称',80)
    if (kind === 'squad') {
      const leader = member(p,user.id,input.leader)
      const members = list(input.members,'成员',12).map(m=>({
        ...member(p,user.id,m),role:field(m.role,'职责',200),
      }))
      check(members.length,'请至少选择一名成员。')
      distinct([leader,...members],'小队智能体',m=>m.botId)
      return store.put(p,kind,{...base,name,leader,members,archived:false,
        ...(shared && {workspace:true,creatorId:previous?.creatorId ?? user.id,creatorName:previous?.creatorName ?? user.name})})
    }
    const visibility = input.visibility
    check(['private','project'].includes(visibility),'请选择可见范围。')
    check(!previous || visibility === previous.visibility,'不能更改已有操作的可见范围。')
    const executor = resolve(p,user.id,input)
    const ref = executor.squad ? {squadId:executor.squad.id,squadRevision:executor.squad.revision} :
      {botId:executor.botId,botRevision:executor.botRevision}
    return store.put(p,kind,{...base,name,...ref,visibility,ownerId:previous?.ownerId ?? user.id,
      prompt:field(input.prompt,'提示词',3000),archived:false,uses:previous?.uses ?? 0})
  }
  function command(scope,route,input) {
    const {projectId:p,user,permissions} = scope
    requireRole(permissions,'dispatch')
    return store.once(p,user.id,route,input,()=>{
      if (route === 'collaboration/squads') {
        const saved=save(scope,'squad',input)
        if (input.id) work.recheck(p===WORKSPACE_SCOPE ? undefined : p)
        return saved
      }
      if (route === 'collaboration/actions') return save(scope,'quick-action',input)
      check(['collaboration/ask','collaboration/assign'].includes(route),'操作不存在。',404)
      const ticket = store.get(p,'ticket',input.ticketId)
      current(ticket.version,input.version)
      check(input.confirm === true,'请确认工单信息与执行者。')
      const call = (action,data,extra={}) => work.command({...scope,...extra},'tickets/'+ticket.id+'/'+action,
        {operationId:id(),version:ticket.version,...data})
      if (route === 'collaboration/assign') {
        const {squad,botId,botRevision} = resolve(p,user.id,input)
        check(squad,'请指定小队。')
        check(!store.all(p,'intake')[0]?.paused,'项目已暂停接单。',409)
        check(input.autonomous===undefined || typeof input.autonomous==='boolean','请选择有效的协作方式。')
        if (input.autonomous) {
          for (const participant of squad.members) member(p,user.id,participant)
        }
        let gitWorkflow
        if(input.gitWorkflow!==undefined){
          check(p!==WORKSPACE_SCOPE,'代码工作流需要指定已授权的项目。',409)
          check(input.autonomous===true,'只有自动拆单可以授权代码工作流。')
          const {workflowId,workflowRevision}=input.gitWorkflow??{}
          const selected=store.get(p,'workflow',workflowId)
          check(selected.steps[0]?.mode==='write','只能授权以开发写入开始的工作流。')
          const name=work.previewDispatch(p,user.id,{workflowId,workflowRevision})
          gitWorkflow={workflowId,workflowRevision,name}
        }
        const a = call('dispatch',{botId,botRevision},{squad,gitWorkflow,autonomous:input.autonomous===true})
        return {id:a.id}
      }
      let quick
      if (input.actionId != null) {
        quick = store.get(p,'quick-action',input.actionId)
        check(visible(quick,user.id),'找不到该操作。',404)
        current(quick.revision,input.actionRevision)
        check(!quick.archived,'快捷操作已归档。',409)
        store.put(p,'quick-action',{...quick,uses:quick.uses+1,lastUsedAt:now()})
      }
      const executor = resolve(p,user.id,quick ?? input)
      const label = executor.squad?.name ?? executor.name
      const question = field(input.body,'问题',quick ? 3600 : 4000,!!quick)
      const body = quick ? ['@'+label+' · '+quick.name,question].filter(Boolean).join('\n') : question
      if (!quick) check([...body.matchAll(/(?:^|\s)@/g)].some(token=>{
        const tail=body.slice(token.index+token[0].length)
        return tail.startsWith(label) && /^[\s，。！？、：；,.!?:;)]|^$/.test(tail.slice(label.length))
      }),'请保留提及的智能体或小队。',409)
      const comment = call('comment',{body,replyTo:input.replyTo,mentions:input.mentions})
      const parent = comment.replyTo && store.get(p,'activity',comment.replyTo)
      const latest = ticket.assignmentId && store.get(p,'assignment',ticket.assignmentId)
      const context = { number:ticket.number,title:ticket.title,description:ticket.description,acceptance:ticket.acceptance,
        status:ticket.status,replyTo:parent?.body,latestDelivery:latest?.summary?.slice(0,3500),
        test:latest?.git?.check?.exitCode,commit:latest?.git?.head }
      const message = [quick?.prompt,question].filter(Boolean).join('\n')
      const assist = {ticketId:ticket.id,commentId:comment.id,version:ticket.version,
        ...(quick && {actionId:quick.id,actionRevision:quick.revision}),
        ...(executor.squad && {squadName:executor.squad.name})}
      send(p,user.id,{...executor,message}, {assist,context})
      return {id:comment.id}
    })
  }
  return { snapshot,command }
}

export function roster(squad) {
  return '你是「'+squad.name+'」队长，负责汇总交付。小队成员与职责仅作参考。需要协助时可在回复里说明建议邀请的成员及问题，由派工人从工单选择成员发起协助。不会自动调用成员。\n'+
    JSON.stringify(squad.members.map(({name,role})=>({name,role})))
}

export function publishAssistance(store,p,turn) {
  const { ticketId,commentId,version,squadName } = turn.assist
  const ticket = store.get(p,'ticket',ticketId)
  const complete = turn.status === 'completed'
  const author = squadName ? squadName+' · '+turn.botName : turn.botName
  // Only the explicitly public answer crosses this boundary. Never relay
  // diagnostics, private prompts, tool events or credentials on failure.
  store.put(p,'activity',{id:id(),ticketId,version:ticket.version,createdAt:now(),
    actorId:null,actorName:author,kind:'comment',replyTo:commentId,botId:turn.botId,assistedVersion:version,
    body:complete ? turn.summary : '本次协助未完成。请核对执行设备和调用权限后重新发起。'})
}
