import { blockerStore } from './storage/ticket-relation.js'
import { check, distinct, field, list } from './data.js'

// Cross-context links never enter the ticket JSON, execution snapshot, activity
// body or command receipt. Resolve references against the current reader.
export function ticketBlockers(db,access) {
  const blockers = blockerStore(db)

  function save(scope,user,id,local,input) {
    const keys = values=>distinct(list(values,'前置工单').map(v=>field(v,'编号',80)),'前置工单')
    const dependencyIds = keys(local)
    for (const key of dependencyIds) check(key===id || blockers.local(scope,key),'未找到本范围中的前置工单。',404)
    const prior = blockers.outgoing(id)
    const next = input===undefined ? prior : keys(input)
    const added = next.filter(key=>!prior.includes(key))
    const removed = prior.filter(key=>!next.includes(key))
    for (const key of [...added,...removed]) {
      const target = blockers.targetScope(key)
      check(target && target!==scope && access.allowed(user.id,target,'dispatch'),'未找到可关联的前置工单。',404)
    }
    const stack = [...dependencyIds,...next]
    check(stack.length<=64,'最多关联 64 张前置工单。')
    const seen = new Set()
    while (stack.length) {
      const key = stack.pop()
      check(key !== id,'前置工单形成循环，请重新选择。',409)
      if (seen.has(key)) continue
      seen.add(key)
      for (const {target} of blockers.dependencies(key)) stack.push(target)
    }
    blockers.update(id, added, removed)
    return { dependencyIds, changed: !!(added.length || removed.length) }
  }

  function project({projectId,user},actions) {
    for (const {source,target,pending} of blockers.visibleLinks(user.id,projectId)) {
      const action = actions[source]
      if (target) {
        action.crossDependencyIds ??= []
        action.crossDependencyIds.push(target)
        if (pending) action.blockedBy.push(target)
      } else if (pending) {
        action.restrictedBlocker=true
        action.blockedBy.push(null)
      }
    }
  }
  return {save,project,pending:blockers.pending}
}
