import { check, current, field, id, now, requireRole } from './data.js'
import { appendRun } from './automation-store.js'
import { createWaitConditions } from './wait-conditions.js'
import { repair, bufferResult, configureRepair, nextDelivery, assertRepairBudget } from './ci-repair.js'

const periods = { hourly:3600000, daily:86400000, weekly:604800000 }
const names = { children:'等待子工单验收', reply:'等待成员回复', ci:'等待 CI 通过' }
const hookKind = r => r.kind === 'ci' || r.kind === 'webhook'
const recurring = r => r.kind === 'schedule' || r.kind === 'webhook'
function future(value) {
  const time = typeof value === 'string' && Date.parse(value)
  const delta = time - Date.now()
  check(delta > 0 && delta <= 365 * 86400000, '请指定未来一年内的时间。')
  return new Date(time).toISOString()
}
function advance(rule) {
  // Fixed cadence anchored to the original time, with at most one catch-up.
  const period = periods[rule.interval]
  const start = Date.parse(rule.nextAt)
  const missed = Math.floor((Date.now() - start) / period)
  if (missed >= 0) rule.nextAt = new Date(start + (missed + 1) * period).toISOString()
}

export function createAutomations(db, store, access, work, layout, rules) {
  const waits = createWaitConditions(db,store,access)
  const members = db.query(`SELECT DISTINCT u.id,u.name FROM access_users u JOIN access_effective_roles r
    ON u.id=r.userId WHERE r.projectId=? AND r.role IN ('owner','dispatcher','reviewer') ORDER BY u.name,u.id`)
  const paused = p => !!store.all(p,'intake')[0]?.paused
  function snapshot({projectId:p,permissions}) {
    const waitMembers = p && permissions.includes('dispatch') ? members.all(p) : []
    const automations = p ? rules.list(p).map(({ commentCursor,childRevision,waitActor,...rule }) => rule) : []
    return { automations,waitMembers }
  }
  function context(p,r) {
    check(access.allowed(r.actor,p,'dispatch') && (!recurring(r) || access.allowed(r.actor,p,'manage')),
      '规则创建者的项目权限已变化。',403)
    if (r.dispatch) work.previewDispatch(p,r.actor,r.dispatch)
    return { projectId:p,user:{id:r.actor,name:r.actorName},permissions:['dispatch'] }
  }
  function configure(scope,input) {
    const { projectId:p,user,permissions } = scope
    const { kind } = input
    check(input.ciMode === undefined || (kind === 'ci' && input.ciMode === 'repair'),'不支持该 CI 模式。')
    requireRole(permissions,'dispatch')
    const rule = { id:id(), kind, revision:0, createdAt:now(), actor:user.id, actorName:user.name,
      status:'waiting', reason:'等待触发', runs:[] }
    if (recurring(rule)) {
      requireRole(permissions,'manage')
      const template = input.template
      rule.name = field(input.name,'规则名称',120)
      rule.template = { title:field(template?.title,'工单标题',160), description:field(template?.description,'说明',4000,true),
        acceptance:field(template?.acceptance,'验收标准',2000) }
      if (kind === 'schedule') {
        check(typeof input.interval === 'string' && Object.hasOwn(periods,input.interval),'请选择触发周期。')
        rule.interval = input.interval
        rule.nextAt = future(input.nextAt)
      }
    } else {
      check(typeof kind === 'string' && Object.hasOwn(names,kind),'请选择有效的等待条件。')
      Object.assign(rule,waits.configure(scope,input),{ deadline:future(input.deadline), name:names[kind] })
      check(!rules.waiting(p).some(r => r.ticketId === rule.ticketId),'该工单已有等待条件。',409)
      const ticket = store.get(p,'ticket',rule.ticketId)
      if (input.ciMode === 'repair') configureRepair(store,p,rule)
      if (rule.assignmentId) {
        check(input.dispatch == null,'只能续接原会话。')
        rule.instruction = field(input.instruction,'补充要求',4000)
        rule.targetName = store.get(p,'assignment',rule.assignmentId).botName
      } else {
        check(ticket.acceptance,'请先填写验收标准。',409)
        work.holdRouting(p,ticket,user)
      }
    }
    if (!rule.assignmentId) {
      rule.targetName = work.previewDispatch(p,user.id,input.dispatch)
      rule.dispatch = input.dispatch
    }
    return rule
  }

  function command(scope,route,input) {
    const {projectId:p,user,permissions} = scope
    requireRole(permissions,'dispatch')
    let token
    const result = store.once(p,user.id,route,input,()=>{
      if (route === 'automations') {
        const rule = configure(scope,input)
        rules.save(p,rule)
        if (hookKind(rule)) token = rules.rotate(rule)
        return { id:rule.id }
      }
      const match = /^automations\/([^/]+)\/(pause|resume|cancel|rotate)$/.exec(route)
      check(match,'找不到该操作。',404)
      const [,key,action] = match
      const rule = rules.get(p,key)
      if (recurring(rule) || rule.actor !== user.id) requireRole(permissions,'manage')
      current(rule.revision,input.revision)
      check(!['fired','cancelled'].includes(rule.status),'此规则已结束。',409)
      if (action === 'cancel') {
        rule.status = 'cancelled'
        rule.reason = '已取消'
        rules.revoke(rule)
      } else if (action === 'rotate') {
        check(hookKind(rule) && (recurring(rule) || rule.status === 'waiting'),'此规则没有可用的 Webhook。',409)
        token = rules.rotate(rule)
      } else {
        check(recurring(rule),'等待条件不支持暂停或恢复。')
        if (action === 'pause') {
          current(rule.status,'waiting')
          rule.status = 'paused'
          rule.reason = '已暂停'
        } else {
          check(['paused','attention'].includes(rule.status),'规则已启用。',409)
          context(p,rule)
          if (rule.kind === 'schedule') advance(rule)
          rule.status = 'waiting'
          rule.reason = '等待触发'
        }
      }
      if (action === 'cancel' && repair(rule)) log(p,rule,'cancelled','已取消 CI 等待。',rule.ticketId)
      else rules.save(p,rule)
      return {id:rule.id}
    })
    // An idempotent retry may retrieve the rule id, never its original token.
    return token ? { ...result,token } : result
  }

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

  // A rejected handoff must roll back even intermediate ticket creation,
  // without losing the attention entry from the outer transaction.
  const fire = db.transaction((p,r,scope)=>{
    if (recurring(r)) {
      const ticket = work.command({ ...scope,...layout.snapshot(p) },'tickets',
        { operationId:id(), ...r.template, dispatch:r.dispatch })
      return ticket.id
    }
    const path = 'tickets/'+r.ticketId+'/'
    const base = { operationId:id(), version:r.version }
    if (r.assignmentId) work.command({ ...scope, automaticReturn:repair(r) },path+'continue',{ ...base, assignmentId:r.assignmentId,instruction:r.instruction })
    else work.command(scope,path+'dispatch',{ ...base, ...r.dispatch })
    return r.ticketId
  })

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
          fire(p,r,scope)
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
      ticketId = fire(p,r,scope)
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
    const ci = rule.kind === 'ci'
    const fields = ci ? ['eventId','sha','status','runUrl'] : ['eventId']
    check(Object.keys(input).every(k=>fields.includes(k)),'Webhook 包含未授权字段。')
    if (ci) {
      if (input.runUrl !== undefined) check(typeof input.runUrl === 'string' &&
        /^https:\/\/github\.com\/[\w-]{1,100}\/[\w.-]{1,100}\/actions\/runs\/[1-9]\d{0,19}$/.test(input.runUrl),
        '无效的 GitHub Actions 运行地址。')
      check(['success','failure','pending'].includes(input.status),'CI 状态无效。')
    }
    const result = rules.once(rule,input,()=>{
      if (ci && rule.phase !== 'repairing') current(rule.sha,input.sha)
      if (rule.status === 'paused' || (paused(p) && rule.status === 'waiting')) {
        return log(p,rule,'ignored','已暂停，本次事件不执行。',undefined,input.eventId)
      }
      current(rule.status,'waiting')
      if (repair(rule) && rule.phase === 'repairing') {
        context(p,rule)
        check(rule.deadline > now(),'等待已超时。',409)
        bufferResult(store,p,rule,input)
        rules.save(p,rule)
        return {status:'waiting'}
      }
      return evaluate(p,rule,{eventId:input.eventId,ciStatus:input.status,runUrl:input.runUrl})
    })
    return { project:p,result }
  })
  return { snapshot,command,receive,tick,recheck,due:rules.due }
}
