import { check, current, digest, id, now, requireRole } from './data.js'
import { handoff } from './column-handoff.js'

const defaults = ['backlog', 'queued', 'running', 'review', 'accepted'].map(stage => ({ id: stage, stage }))
const stageOf = status => status === 'scheduled' ? 'queued' : status === 'unknown' ? 'running' : status

export function laneOf(ticket, columns) {
  const stage = stageOf(ticket.status)
  if (stage === 'backlog' && columns.some(c => c.id === ticket.columnId && c.stage === stage)) return ticket.columnId
  return columns.find(c => c.stage === stage && c.id === stage)?.id ?? columns.find(c => c.stage === stage)?.id
}

// Same-column sorting must not invalidate reviews or change the device queue.
// Only a change of planning column updates the ticket itself.
export function createOrder(store, work) {
  function snapshot(project, tickets, columns = defaults) {
    if (!project) return { ticketOrder: {} }
    const saved = new Map(store.all(project, 'ticket-order').map(row => [row.id, row]))
    const groups = new Map(columns.map(c => [c.id, []]))
    for (const ticket of tickets) groups.get(laneOf(ticket, columns))?.push(ticket)
    const ticketOrder = Object.fromEntries(columns.map(({ id: lane, stage, hidden, handoff }) => {
      const previous = saved.get(lane)
      const cards = groups.get(lane)
      const versions = new Map(cards.map(t => [t.id, t.version]))
      const retained = (previous?.ids ?? []).filter(key => versions.has(key))
      const placed = new Set(retained)
      const additions = cards.filter(t => !placed.has(t.id)).map(t => t.id).reverse()
      const ids = additions.concat(retained)
      // Include membership and ticket versions so an intervening transition
      // invalidates old drops even if the lane later looks identical.
      const revision = digest(JSON.stringify([project, lane, stage, !!hidden, handoff,
        previous?.stamp, ids.map(key => [key, versions.get(key)])]))
      return [lane, { ids, revision }]
    }))
    return { ticketOrder }
  }

  function move(scope, ticketId, input, columns = defaults) {
    const { projectId: project, user, permissions } = scope
    requireRole(permissions, 'dispatch')
    return store.once(project, user.id, 'tickets/' + ticketId + '/order', input, () => {
      const { tickets, intake } = work.snapshot(project)
      const ticket = tickets.find(t => t.id === ticketId)
      check(ticket, '当前项目中找不到该工单。', 404)
      current(ticket.version, input.version)
      const sourceId = laneOf(ticket, columns)
      const source = columns.find(c => c.id === sourceId)
      const target = columns.find(c => c.id === (input.columnId ?? source?.id))
      check(source && target && !source.hidden && !target.hidden, '列已隐藏或不存在，请重新选择。', 409)
      const changing = source.id !== target.id
      const { ticketOrder } = snapshot(project, tickets, columns)
      if (changing) {
        check(source.stage === 'backlog' && target.stage === 'backlog' && ticket.status === 'backlog',
          '只能在待安排的列之间直接移动。', 409)
        current(ticketOrder[source.id].revision, input.sourceRevision)
      }
      const { ids, revision } = ticketOrder[target.id]
      check(input.revision === revision, '列内工单已变化，请按最新顺序重试。', 409)
      check(input.side === 'before' || input.side === 'after', '请指定放置在工单之前或之后。')
      const append = changing && input.anchorId === null && input.side === 'after'
      check(append || (input.anchorId !== ticketId && ids.includes(input.anchorId)), '参照工单不在目标列中。', 409)
      const original = ids.indexOf(ticketId)
      if (changing) {
        const remaining = ticketOrder[source.id].ids.filter(key => key !== ticketId)
        store.put(project, 'ticket-order', { id: source.id, ids: remaining, stamp: id() })
        const moved = store.put(project, 'ticket', { ...store.get(project, 'ticket', ticket.id),
          columnId: target.id, version: ticket.version + 1, updatedAt: now() })
        handoff(scope, work, moved, target, input, intake)
      } else ids.splice(original, 1)
      const index = append ? ids.length : ids.indexOf(input.anchorId) + (input.side === 'after' ? 1 : 0)
      if (index !== original) {
        ids.splice(index, 0, ticketId)
        store.put(project, 'ticket-order', { id: target.id, ids, stamp: id() })
      }
      return { ok: true }
    })
  }
  return { snapshot, move }
}
