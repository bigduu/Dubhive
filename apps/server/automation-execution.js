import { check, current, id, now } from './data.js'
import { recurring, advance } from './automation-rules.js'
import { repair, bufferResult, nextDelivery, assertRepairBudget } from './ci-repair.js'

function appendRun(rule, status, reason, ticketId, eventId, runUrl) {
  const run = { id:id(), at:now(), status, reason, ticketId, eventId, ...(runUrl && {runUrl, ciStatus:rule.ciStatus}), ...(rule.sha && {sha:rule.sha}) }
  rule.runs = [run, ...rule.runs.slice(0,19)]
  rule.lastRunAt = run.at
  rule.reason = reason
  return run
}

export function createAutomationExecution(db, store, rules, {
  waits, context, createTicket, dispatchTicket, continueTicket,
}) {
  const paused = p => !!store.all(p,'intake')[0]?.paused

  function log(p,r,status,reason,ticketId,eventId,runUrl) {
    appendRun(r,status,reason,ticketId,eventId,runUrl)
    if (status === 'attention' || (status === 'fired' && !recurring(r))) r.status = status
    rules.save(p,r)
    if (ticketId) {
      const ticket = store.get(p,'ticket',ticketId)
      store.put(p,'activity',{ id:id(),ticketId,version:ticket.version,createdAt:now(),actorId:null,actorName:'DubHive',
        kind:'automation', ...(repair(r) && ['fired','cancelled'].includes(status) && ticket.status === 'review' && {ciReview:true}),
        body:'「'+r.name+'」'+reason,requester:r.actor,attention:status === 'attention' })
    }
    return { status, ticketId }
  }

  function cancel(p,rule) {
    rule.status = 'cancelled'
    rule.reason = '已取消'
    rules.revoke(p,rule)
    if (repair(rule)) log(p,rule,'cancelled','已取消 CI 等待。',rule.ticketId)
    else rules.save(p,rule)
    return {id:rule.id}
  }

  // A rejected handoff must roll back even intermediate ticket creation,
  // without losing the attention entry from the outer transaction.
  const fire = db.transaction((rule, scope) => {
    const operationId = id()
    if (recurring(rule)) {
      const ticket = createTicket(scope, { operationId, ...rule.template, dispatch:rule.dispatch })
      return ticket.id
    }
    const { ticketId, version, assignmentId, instruction } = rule
    if (assignmentId) {
      continueTicket(scope, ticketId, { operationId, version, assignmentId, instruction }, repair(rule))
    } else {
      dispatchTicket(scope, ticketId, { operationId, version, ...rule.dispatch })
    }
    return ticketId
  })

  function runNow(p,rule) {
    check(rule.status==='waiting' && !paused(p),'请先恢复规则和项目接单。',409)
    const ticketId = fire(rule,context(p,rule))
    return log(p,rule,'fired','手动执行，已派给「'+rule.targetName+'」',ticketId)
  }

  function evaluate(p,r,{eventId,ciStatus,runUrl,validateOnly=false}={}) {
    let scope,condition,ticketId
    try {
      scope = context(p,r)
      if (!recurring(r)) {
        check(r.deadline > now(),'等待已超时，请人工处理。',409)
        if (repair(r) && r.phase === 'repairing') {
          const next = nextDelivery(store,p,r,waits.source)
          if (!next || validateOnly || paused(p)) return
          const early = r.early
          delete r.early
          Object.assign(r,next)
          if (early?.writerId === next.assignmentId && early.sha === next.sha)
            return evaluate(p,r,early)
          return log(p,r,'waiting','修复已交付，等待新提交 '+r.sha.slice(0,8)+' 的 CI。',r.ticketId)
        }
        if (ciStatus) r.ciStatus = ciStatus
        condition = waits.evaluate(p,r)
        if (repair(r) && ciStatus === 'success') {
          r.phase = 'passed'
          return log(p,r,'fired','CI 已通过，等待人工验收。',r.ticketId,eventId,runUrl)
        }
        if (repair(r) && ciStatus === 'failure') {
          assertRepairBudget(store,p,r)
          fire(r,scope)
          r.phase = 'repairing'
          r.repairs++
          r.failedHeads.push(r.sha)
          return log(p,r,'waiting','CI 未通过，已打回原开发会话修复（第 '+r.repairs+' 次）。',r.ticketId,eventId,runUrl)
        }
        check(ciStatus !== 'failure','当前提交 CI 未通过，请人工核对。',409)
      }
      if (validateOnly) return
      if (r.kind === 'webhook' && !eventId) return
      if (r.kind === 'schedule') {
        if (r.nextAt > now()) return
        advance(r)
      }
      if (paused(p)) {
        if (recurring(r)) return log(p,r,'ignored','项目暂停接单，本次已跳过。',undefined,eventId)
        condition = { ready:false,reason:'项目暂停接单，等待恢复。' }
      }
      if (condition && !condition.ready) {
        if (r.reason !== condition.reason || eventId) {
          r.reason = condition.reason
          rules.save(p,r)
        }
        return eventId ? { status:'waiting' } : undefined
      }
      ticketId = fire(r,scope)
    } catch (error) {
      if (![400,403,404,409].includes(error.status)) throw error
      return log(p,r,'attention',error.message,r.ticketId,eventId,runUrl)
    }
    return log(p,r,'fired',r.assignmentId ? '已续接原会话' : '已派给「'+r.targetName+'」',ticketId,eventId,runUrl)
  }

  const tick = db.transaction(p=>{
    let changed = false
    for (const rule of rules.waiting(p)) {
      if (rule.kind === 'webhook' || (rule.nextAt && rule.nextAt > now())) continue
      if (evaluate(p,rule)) changed = true
    }
    return changed
  })
  function recheck(p) {
    for (const project of p ? [p] : rules.projects()) {
      for (const rule of rules.waiting(project)) evaluate(project,rule,{validateOnly:true})
    }
  }
  const receive = db.transaction((key,auth,input)=>{
    const {project:p,rule} = rules.lookup(key,auth)
    return {project:p,result:signal(p,rule,input)}
  })
  function signal(p,rule,input) {
    const ci = rule.kind === 'ci'
    const fields = ci ? ['eventId','sha','status','runUrl'] : ['eventId','eventType']
    check(Object.keys(input).every(k=>fields.includes(k)),'Webhook 包含未授权字段。')
    if (ci) {
      if (input.runUrl !== undefined) check(typeof input.runUrl === 'string' &&
        /^https:\/\/github\.com\/[\w-]{1,100}\/[\w.-]{1,100}\/actions\/runs\/[1-9]\d{0,19}$/.test(input.runUrl),
        '无效的 GitHub Actions 运行地址。')
      check(['success','failure','pending'].includes(input.status),'CI 状态无效。')
    }
    if(input.eventType!==undefined)
      check(typeof input.eventType==='string' && /^[\w.:-]{1,80}$/.test(input.eventType),'无效事件类型。')
    return rules.once(rule,input,()=>{
      if (ci && rule.phase !== 'repairing') current(rule.sha,input.sha)
      if (rule.status === 'paused' || (paused(p) && rule.status === 'waiting')) {
        return log(p,rule,'ignored','已暂停，本次事件不执行。',undefined,input.eventId)
      }
      current(rule.status,'waiting')
      if(rule.eventType && input.eventType!==rule.eventType)
        return log(p,rule,'ignored','事件类型不符合规则，未派工。',undefined,input.eventId)
      if (repair(rule) && rule.phase === 'repairing') {
        context(p,rule)
        check(rule.deadline > now(),'等待已超时。',409)
        bufferResult(store,p,rule,input)
        rules.save(p,rule)
        return {status:'waiting'}
      }
      return evaluate(p,rule,{eventId:input.eventId,ciStatus:input.status,runUrl:input.runUrl})
    })
  }
  return { runNow, cancel, signal, receive, tick, recheck }
}
