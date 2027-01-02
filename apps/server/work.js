import { squadAutonomy } from './squad-autonomy.js'
import { createTickets } from './tickets.js'
import { duplicateTickets } from './duplicates.js'
import { createSubscriptions } from './subscriptions.js'
import { createAssignmentClient } from './assignment-client.js'
import { createAssignmentQueue, active } from './assignment-queue.js'
import { check, now } from './data.js'
import { createDispatch } from './dispatch.js'
import { manualColumn } from './columns.js'
import { createControls } from './controls.js'
import { createRouting } from './routing.js'
import { ticketIntake } from './ticket-intake.js'
import { workReader } from './work-snapshot.js'
import { ticketCommands } from './ticket-commands.js'

export function createWork(db, store, access, { columns, workflows, rules, artifacts }) {
  const { allowed } = access
  const dispatch = createDispatch(db, store, {
    allowed, resolveWorkflow:workflows?.resolve, lookupWorkflow:workflows?.lookup,
  })
  const planning = createTickets(db, store, rules, access)
  const { activity, ready, save } = planning
  const controls = createControls(db, store, update)
  const { intake } = controls
  const routing = createRouting(db, store, { access, workflows, activity, ready, save, start:dispatch.start, intake })
  const { enqueue, override } = routing
  const creation = ticketIntake(store, {
    intake, save, ready, activity, enqueue, override, start:dispatch.start, targets:dispatch.targets,
  })
  const duplicate = duplicateTickets(db, store, { allowed, rules, activity, override })
  const squad = squadAutonomy(db, store, { allowed, createTicket:creation.createTicket,
    columns:columns.snapshot, summarize:dispatch.summarize, update, activity })
  const queue = createAssignmentQueue(db, store, allowed, { blocked:dispatch.blocked, update })
  const client = createAssignmentClient(store, queue, { routing:routing.client, controls, update, complete })
  const reader = workReader(store, { reconcile:queue.reconcile, intake, continuation:dispatch.continuation,
    planning:planning.snapshot, routing:routing.snapshot })
  const actions = ticketCommands(store, { access, layout:columns.snapshot, workflows, rules,
    attach:artifacts?.attach, creation, planning, dispatch, routing, controls, squad, duplicate, update })

  // Complete the current receipt and enqueue any successor atomically.
  function complete(p, a, device) {
    if (a.autonomy) squad.completed(p, a)
    else if (!dispatch.advance(p, a, device)) update(p, a, 'review')
  }

  function update(p, a, status, ticketStatus = status, columnId) {
    const t = store.get(p, 'ticket', a.ticketId)
    check(t.assignmentId === a.id, '工单已切换至其他派工。', 409)
    if (ticketStatus === 'backlog' && columnId === undefined) {
      columnId = manualColumn(columns.snapshot(p).boardColumns)
    }
    const time = now()
    a.status = status
    if (a.autonomy && ['stopped','resolved','failed','cancelled'].includes(status)) {
      a.autonomy = {...a.autonomy,phase:'blocked',notice:a.notice || '本轮已结束，未完成自动协作。'}
    }
    if (a.progress && !active.includes(status)) delete a.progress.preview
    a.updatedAt = time
    store.put(p, 'assignment', a)
    return store.put(p, 'ticket', { ...t, version: t.version + 1, updatedAt: time,
      ...(ticketStatus === 'backlog' ? { columnId } : {}), status: ticketStatus, runAt: ticketStatus === 'scheduled' ? a.runAt : null })
  }

  function recheck(projectId) {
    routing.recheck(projectId)
    squad.recheck(projectId)
    queue.checkReviews(projectId)
    if (projectId) return queue.reconcile(projectId)
    planning.clearDeparted()
    queue.reconcileAll()
  }

  const { command, createTicket, editTicket, commentTicket, dispatchTicket, continueTicket } = actions
  const { previewDispatch } = creation
  return {
    command, createTicket, editTicket, recheck, subscription:createSubscriptions(db, store, access),
    board: { snapshot:reader.snapshot, routingProjection:routing.projection, routingSnapshot:routing.snapshot, intake },
    order: { ordering:reader.ordering, editTicket, dispatchTicket },
    chats: { client, createTicket, collaboration:{ recheck, previewDispatch, commentTicket, dispatchTicket } },
    transfer: { confirmProject:routing.confirmProject, enqueue, override },
    automation: {
      createTicket, dispatchTicket, continueTicket, previewDispatch, continuation:dispatch.continuation,
      holdRouting: (p, ticket, user) => override(p, ticket, user, '已设置等待条件，停止自动分配。'),
    },
  }
}
