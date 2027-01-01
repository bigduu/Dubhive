import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current, now } from './data.js'
import { manualColumn } from './columns.js'

// Compute once per board. The write path uses the same checks inside its transaction.
export function moveEligibility(db, scope, tickets, activity, rules) {
  const { projectId:p, user, permissions } = scope
  const creators = new Map(), blocked = new Map()
  for (const event of activity) {
    if (event.kind === 'created') creators.set(event.ticketId,event.actorId)
    if (event.kind === 'comment') blocked.set(event.ticketId,'工单已有评论，不能跨范围移动。')
  }
  for (const t of tickets) {
    const related = [t.parentId,...(t.dependencyIds ?? [])].filter(Boolean)
    if (related.length) {
      for (const key of [t.id,...related]) blocked.set(key,'请先解除父子和前置依赖关系。')
    }
  }
  const cross = db.query(`SELECT t.id FROM workspace_tickets t WHERE t.scope=?
    AND EXISTS(SELECT 1 FROM ticket_blockers WHERE source=t.id OR target=t.id)`)
  for (const {id} of cross.all(p)) blocked.set(id,'请先解除跨范围的前置依赖关系。')
  for (const rule of rules) {
    if (rule.ticketId && ['waiting','attention'].includes(rule.status))
      blocked.set(rule.ticketId,'请先处理绑定的自动化等待条件。')
  }
  const linked = db.query(`SELECT kind, json_extract(body,'$.ticketId') ticket FROM entities
    WHERE project=? AND (kind IN ('assignment','artifact')
      OR (kind='routing' AND json_extract(body,'$.status')='running'))`)
  for (const {kind,ticket} of linked.all(p)) {
    blocked.set(ticket,kind === 'routing' ? '分流正在执行，请等待结束后再移动。' :
      kind === 'artifact' ? '工单已有附件，不能跨范围移动。' : '工单已有执行或交付记录，不能跨范围移动。')
  }
  return ticket => {
    const canMove = ticket.status==='backlog' && permissions.includes('dispatch') &&
      (permissions.includes('manage') || (p===WORKSPACE_SCOPE &&
        (creators.get(ticket.id)===user.id || ticket.assigneeId===user.id)))
    const moveBlocked = blocked.get(ticket.id)
    return {canMove,...(canMove && moveBlocked && {moveBlocked})}
  }
}

export function ticketContexts(db,store,access,work,layout,rules) {
  const find = db.query(`SELECT id,number,projectId,scope,json_extract(body,'$.version') version
    FROM workspace_tickets WHERE id=?`)
  function lookup(user,id) {
    check(user,'请先登录。',401)
    const ticket = find.get(id)
    check(ticket && access.allowed(user.id,ticket.scope,'view'),'未找到该工单。',404)
    return ticket
  }
  function location(req,id) {
    const {scope,...result} = lookup(access.current(req),id)
    return result
  }
  function move(req,id,input,event) {
    const user = access.current(req)
    const source = lookup(user,id)
    const {projectId,version} = input
    check(Object.keys(input).every(k=>['operationId','projectId','version','proposal'].includes(k)) &&
      (projectId===null || (typeof projectId==='string' && projectId && projectId!==WORKSPACE_SCOPE)),
      '请选择目标项目或无项目。')
    const to = projectId ?? WORKSPACE_SCOPE
    check(access.allowed(user.id,to,'dispatch'),'无法派工到目标范围。',403)
    return store.once('',user.id,'tickets/'+id+'/move',input,()=>{
      const from = source.scope
      current(source.version,version)
      check(from !== to,'工单已在此范围。',409)
      const board = access.snapshot(req,from)
      const ticket = store.get(from,'ticket',id)
      check(ticket.status==='backlog','只能移动待办工单。',409)
      const events = store.all(from,'activity')
      const eligible = moveEligibility(db,board,store.all(from,'ticket'),events,rules.list(from))(ticket)
      check(eligible.canMove,'需要来源项目的管理权限或无项目工单的管理权。',403)
      check(!eligible.moveBlocked,eligible.moveBlocked,409)
      // Never attach the old run, project fields, assignee, or routing decision
      // to a different audience. A move alone cannot authorize a new execution.
      const proposal = input.proposal
      if (proposal!==undefined) check(projectId && proposal && from===WORKSPACE_SCOPE &&
        typeof proposal.triage==='boolean','请核对项目建议。')
      const classification = proposal && work.confirmProject(from,ticket,user,proposal)
      work.cancelTriage(from,ticket,user)
      const next = {...ticket,...classification,projectId,version:version+1,updatedAt:now(),
        columnId:manualColumn(layout.snapshot(to).boardColumns),
        goalId:null,attributes:{},assigneeId:null,assigneeName:null}
      delete next.triageDeferred
      db.query('UPDATE workspace_tickets SET projectId=? WHERE id=? AND scope=?').run(projectId,id,from)
      store.put(to,'ticket',next)
      // Only neutral authorship follows the ticket. Keep scoped audit events
      // in the original context, out of the destination activity feed.
      const created = events.find(e=>e.ticketId===id && e.kind==='created')
      if (created) {
        const {assignedTo,...origin} = created
        db.query("UPDATE entities SET project=?,body=? WHERE project=? AND kind='activity' AND id=?")
          .run(to,JSON.stringify({...origin,body:'创建了工单'}),from,created.id)
      }
      db.query(`DELETE FROM ticket_subscriptions WHERE ticket=? AND project=? AND actor NOT IN
        (SELECT userId FROM access_ticket_roles WHERE projectId=?)`).run(id,from,to)
      db.query('UPDATE ticket_subscriptions SET project=? WHERE ticket=? AND project=?').run(to,id,from)
      store.put(to,'activity',{id:crypto.randomUUID(),ticketId:id,version:next.version,kind:'edited',
        createdAt:next.updatedAt,actorId:user.id,actorName:user.name,
        body:projectId ? '将工单移入本项目，等待重新分配' : '将工单移至工作空间，等待重新分配'})
      if (proposal?.triage) work.enqueueTriage(to,next,user,true)
      event.projects=[from,to]
      return {id,number:ticket.number,projectId,version:next.version}
    })
  }
  return {location,move}
}
