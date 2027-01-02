// Existing unassigned tickets join automatically. Deferral ends at the next
// assignment so cancellation or rework can bring the ticket back.
export const needsTriage = t => t.status === 'backlog' && !t.assigneeId && !t.triageDeferred

export function assignedTicket({ triageDeferred, ...ticket }, assignment) {
  return { ...ticket, version: ticket.version + 1, assignmentId: assignment.id, status: assignment.status,
    updatedAt: assignment.updatedAt, runAt: assignment.runAt ?? null }
}

// Store what the person or agent actually agreed to, independent of later
// planning edits, board moves and workflow transitions.
export function requirements(ticket) {
  const { title, description, acceptance, goalId, version, assigneeId, assigneeName, dueDate, priority, dependencyIds } = ticket
  return { title, description, acceptance, goalId, version, assigneeId, assigneeName, dueDate, priority, dependencyIds }
}
