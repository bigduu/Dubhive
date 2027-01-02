import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { waitMembers } from './storage/access.js'
import { check, current } from './data.js'
import { createWaitConditions } from './wait-conditions.js'
import { createAutomationRules, recurring, advance } from './automation-rules.js'
import { createAutomationExecution } from './automation-execution.js'

const hookKind = r => r.kind === 'ci' || r.kind === 'webhook'

export function createAutomations(db, store, access, rules, {
  continuation, previewDispatch, holdRouting, createTicket, dispatchTicket, continueTicket,
}) {
  const waits = createWaitConditions(db, store, access, continuation)
  const { configure, revise, context } = createAutomationRules(store, access, rules, { waits, previewDispatch, holdRouting })
  const { runNow, cancel, signal, receive, tick, recheck } = createAutomationExecution(db, store, rules, {
    waits, context, createTicket, dispatchTicket, continueTicket,
  })
  const members = waitMembers(db)
  // List only summaries and run outcomes. Templates and target bindings remain
  // in the selected context and are loaded with a fresh access check.
  function directory({user}) {
    return rules.visible(user.id).map(({id,name,actorName,kind,interval,status,targetName,
      nextAt,lastRunAt,updatedAt,reason,runs,projectId})=>({
      id,name,actorName,kind,interval,status,targetName,nextAt,lastRunAt,updatedAt,reason,projectId,
      runs:runs.map(({id,at,status,reason,ticketId})=>({id,at,status,reason,ticketId}))
    }))
  }
  function snapshot({projectId:p,permissions}) {
    const waitMembers = p && p!==WORKSPACE_SCOPE && permissions.includes('dispatch') ? members(p) : []
    const automations = p ? rules.list(p).map(({ commentCursor,childRevision,waitActor,...rule }) => rule) : []
    return { automations,waitMembers }
  }

  function command(scope,route,input,bind) {
    const {projectId:p,user} = scope
    access.authorize(scope,'dispatch')
    let token
    const result = store.once(p,user.id,route,input,()=>{
      if (route === 'automations') {
        const rule = configure(scope,input)
        check(input.publishRevision===undefined || input.connectionId!==undefined,'请先选择项目仓库。')
        if(input.connectionId !== undefined) {
          check(rule.kind==='ci','只有 CI 等待可绑定仓库。')
          bind(p,rule,input.connectionId,input.publishRevision)
        }
        rules.save(p,rule)
        if (hookKind(rule) && !rule.connectionId) token = rules.rotate(p,rule)
        return { id:rule.id }
      }
      const match = /^automations\/([^/]+)\/(pause|resume|cancel|rotate|edit|run)$/.exec(route)
      check(match,'找不到该操作。',404)
      const [,key,action] = match
      const rule = rules.get(p,key)
      if (recurring(rule) || rule.actor !== user.id) access.authorize(scope,'manage')
      current(rule.revision,input.revision)
      check(!['fired','cancelled'].includes(rule.status),'此规则已结束。',409)
      if (action==='run' || action==='edit') {
        check(recurring(rule),'只能操作定时或 Webhook 规则。',409)
        if (action==='run') return runNow(p,rule)
        revise(rule, scope, input)
      } else if (action === 'cancel') {
        return cancel(p,rule)
      } else if (action === 'rotate') {
        check(!rule.connectionId && hookKind(rule) && (recurring(rule) || rule.status === 'waiting'),'此规则没有可用的 Webhook。',409)
        token = rules.rotate(p,rule)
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
      rules.save(p,rule)
      return {id:rule.id}
    })
    // An idempotent retry may retrieve the rule id, never its original token.
    return token ? { ...result,token } : result
  }

  return { signal,snapshot,directory,command,receive,tick,recheck,due:rules.due }
}
