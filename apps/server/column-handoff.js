import { check, current, field, id } from './data.js'
import { selectHarness } from './harnesses.js'

// Persist a revision, not a display label. Revalidate on entry, including a
// change of lead between opening the confirmation and dropping the card.
export function binding(scope, store, access, rule) {
  const p = scope.projectId
  const { kind } = rule
  check(['member', 'lead', 'bot', 'workflow'].includes(kind), '请选择有效的交接对象。')
  if (kind === 'member' || kind === 'lead') {
    const key = kind === 'lead' ? scope.profiles[p].leadId : field(rule.id, '成员', 64)
    check(key && access.allowed(key, p, 'dispatch'), '交接对象必须是当前项目中有派工权限的成员。', 409)
    return kind === 'lead' ? { kind } : { kind, id:key }
  }
  const target = store.get(p, kind, rule.id)
  current(target.revision, rule.revision)
  check(!target.disabled, '该工作流已停用。', 409)
  if (kind === 'bot') {
    const device = store.get(p, 'device', target.deviceId)
    check(!device.revoked && !device.git, '请选择常规执行设备或绑定 Git 工作流。', 409)
    selectHarness(device, target)
  }
  return { kind, id:target.id, revision:target.revision }
}

export function handoff(scope, work, ticket, column, input, intake) {
  const rule = column.handoff
  if (!rule) {
    check(!input.handoff, '交接规则已移除，请刷新。', 409)
    return
  }
  const lead = rule.kind === 'lead' && scope.profiles[scope.projectId].leadId
  const key = lead || rule.id
  check(key && input.handoff?.kind === rule.kind && input.handoff.id === key &&
    input.handoff.revision === rule.revision, '交接安排已变化，请重新确认。', 409)
  const person = ['lead', 'member'].includes(rule.kind)
  const path = 'tickets/' + ticket.id + '/'
  const run = (action, data) => work.command(scope, path + action,
    { ...data, operationId: id(), version: ticket.version })
  if (person) return run('edit', { assigneeId: key })
  check(!intake.paused, '项目已暂停接单。', 409)
  return run('dispatch', { [rule.kind+'Id']:key, [rule.kind+'Revision']:rule.revision })
}
