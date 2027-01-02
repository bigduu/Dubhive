import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { CronExpressionParser } from 'cron-parser'
import { configureRepair } from './ci-repair.js'
import { check, current, field, id, now } from './data.js'

function nextCron(rule) {
  try {
    new Intl.DateTimeFormat('en',{timeZone:rule.timezone})
    const plan = CronExpressionParser.parse(rule.cron,{ tz:rule.timezone })
    const times = Array.from({length:3},()=>plan.next().toDate().toISOString())
    rule.upcoming = times
    rule.nextAt = times[0]
  } catch {
    check(false,'Cron 或时区无效。请使用五段表达式和 IANA 时区。')
  }
}
const periods = { hourly:3600000, daily:86400000, weekly:604800000 }
const names = { children:'等待子工单验收', reply:'等待成员回复', ci:'等待 CI 通过' }
export const recurring = r => r.kind === 'schedule' || r.kind === 'webhook'
function future(value) {
  const time = typeof value === 'string' && Date.parse(value)
  const delta = time - Date.now()
  check(delta > 0 && delta <= 365 * 86400000, '请指定未来一年内的时间。')
  return new Date(time).toISOString()
}
export function advance(rule) {
  // Fixed cadence anchored to the original time, with at most one catch-up.
  if (rule.interval==='cron') return nextCron(rule)
  const period = periods[rule.interval]
  const start = Date.parse(rule.nextAt)
  const missed = Math.floor((Date.now() - start) / period)
  if (missed >= 0) rule.nextAt = new Date(start + (missed + 1) * period).toISOString()
}

function configureTrigger(rule, input) {
  const template = input.template
  rule.name = field(input.name,'规则名称',120)
  rule.template = { title:field(template?.title,'工单标题',160), description:field(template?.description,'说明',4000,true),
    acceptance:field(template?.acceptance,'验收标准',2000) }
  if (rule.kind === 'webhook') {
    rule.eventType=field(input.eventType,'事件类型',80,true)
    check(/^[\w.:-]*$/.test(rule.eventType),'请使用字母、数字、点、横线、冒号或下划线。')
  }
  if (rule.kind === 'schedule') {
    rule.interval = input.interval
    if (rule.interval==='cron') {
      rule.cron=field(input.cron,'Cron',120)
      rule.timezone=field(input.timezone,'时区',80)
      check(rule.cron.split(/\s+/).length===5 && /^[\d*,/ -]+$/.test(rule.cron),'请使用五段数字 Cron 表达式。')
      nextCron(rule)
    } else {
      check(typeof input.interval === 'string' && Object.hasOwn(periods,input.interval),'请选择触发周期。')
      rule.nextAt = future(input.nextAt)
    }
  }
}

// Both configuration and later execution must validate the current target.
// Only execution derives a dispatch scope from the rule's original author.
export function createAutomationRules(store, access, rules, { waits, previewDispatch, holdRouting }) {
  function preview(p,actor,dispatch) {
    const name=previewDispatch(p,actor,dispatch)
    if (p===WORKSPACE_SCOPE && dispatch.botId)
      check(store.get(p,'bot',dispatch.botId).workspaceShared,'请选择允许工作空间派工的智能体。',409)
    return name
  }
  function context(p,r) {
    check(access.allowed(r.actor,p,'dispatch') && (!recurring(r) || access.manages(r.actor,p)),
      '规则创建者的管理或派工权限已变化。',403)
    if (r.publisher) {
      const writer=store.get(p,'device',r.publisher.deviceId)
      check(access.allowed(r.actor,p,'manage') && !writer.revoked && !writer.repositoryUnavailable,
        '自动发布的管理权限或开发机授权已失效。',409)
    }
    if (r.dispatch) preview(p,r.actor,r.dispatch)
    return { projectId:p,user:{id:r.actor,name:r.actorName},permissions:['dispatch'] }
  }
  function configure(scope,input) {
    const { projectId:p,user } = scope
    const { kind } = input
    check(input.projectId==null || input.projectId===p,'自动化目标与当前范围不一致。',409)
    check(input.ciMode === undefined || (kind === 'ci' && input.ciMode === 'repair'),'不支持该 CI 模式。')
    const rule = { id:id(), kind, revision:0, createdAt:now(), actor:user.id, actorName:user.name,
      status:'waiting', reason:'等待触发', runs:[] }
    if (recurring(rule)) {
      access.authorize(scope,'manage')
      configureTrigger(rule, input)
    } else {
      check(p!==WORKSPACE_SCOPE,'等待条件仅用于项目工单。',409)
      check(typeof kind === 'string' && Object.hasOwn(names,kind),'请选择有效的等待条件。')
      const ticket = store.get(p,'ticket',input.ticketId)
      Object.assign(rule,waits.configure(scope,input,ticket),{ deadline:future(input.deadline), name:names[kind] })
      check(!rules.waiting(p).some(r => r.ticketId === rule.ticketId),'该工单已有等待条件。',409)
      if (input.ciMode === 'repair') configureRepair(store,p,rule)
      if (rule.assignmentId) {
        check(input.dispatch == null,'只能续接原会话。')
        rule.instruction = field(input.instruction,'补充要求',4000)
        rule.targetName = store.get(p,'assignment',rule.assignmentId).botName
      } else {
        check(ticket.acceptance,'请先填写验收标准。',409)
        holdRouting(p,ticket,user)
      }
    }
    if (!rule.assignmentId) {
      rule.targetName = preview(p,user.id,input.dispatch)
      rule.dispatch = input.dispatch
    }
    return rule
  }

  function revise(rule, scope, input) {
    current(rule.actor, scope.user.id)
    current(rule.kind, input.kind)
    const { name, template, dispatch, targetName, interval, nextAt, cron, timezone, upcoming, eventType } = configure(scope, input)
    Object.assign(rule, { name, template, dispatch, targetName, interval, nextAt, cron, timezone, upcoming, eventType })
    if (rule.status === 'attention') rule.status = 'paused'
    rule.reason = rule.status === 'paused' ? '已暂停' : '等待触发'
  }

  return { configure, revise, context }
}
