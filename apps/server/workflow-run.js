import { check } from './data.js'

// Manual changes go through the author and then every downstream check again.
// A configured return route is authoritative, even when several steps share a Bot.
export function returnStep(flow) {
  const step = flow.steps[flow.index]
  if (step.onFailure != null) return step.onFailure
  const writer = flow.steps.slice(0, flow.index + 1).findLastIndex(item => item.mode === 'write')
  return writer < 0 ? (step.reviewRequired ? flow.index : 0) : writer
}

export function retainSession(flow) {
  return !flow || flow.index === 0 || flow.steps[flow.index].mode === 'write' || !!flow.steps[flow.index].reviewRequired ||
    flow.steps.some(step => step.onFailure === flow.index)
}

// These decisions use the frozen run and its current receipt. Dispatch still
// rechecks live grants, bindings and the exact thread before writing a successor.
export const hasRoute = flow => flow.index + 1 < flow.steps.length || flow.steps[flow.index].onFailure != null
export const passedFinalStep = ({ workflow, outcome }) =>
  outcome === 'pass' && !!workflow && workflow.index + 1 === workflow.steps.length
export const reworkLimit = flow => flow.maxReworks ?? 2
export const canRework = flow => (flow.reworks ?? 0) < reworkLimit(flow)

// The sequence counts deliveries, not steps. A return can revisit any prior step.
export function nextTurn(flow, index, automaticReturn = false) {
  return { ...flow, index, sequence: (flow.sequence ?? flow.index) + 1,
    maxReworks: reworkLimit(flow), reworks: (flow.reworks ?? 0) + Number(automaticReturn) }
}

export function transition({ workflow: flow, git, decision, summary }) {
  const step = flow.steps[flow.index]
  const failedCheck = (git?.check?.exitCode ?? 0) !== 0
  const manual = decision === 'return'
  if (manual || failedCheck || /^DUBHIVE_REWORK(?:\r?\n|$)/.test(summary)) {
    const index = manual ? returnStep(flow) : step.onFailure
    if (!flow.steps[index]) return { outcome: 'fail', action: 'stop',
      reason: failedCheck ? '测试未通过。' : '智能体建议返工。' }
    if (!manual && !canRework(flow)) return { outcome: 'fail', action: 'stop',
      reason: '已达到自动返工上限（' + reworkLimit(flow) + ' 次）。' }
    return { outcome: 'fail', action: 'return', workflow: nextTurn(flow, index, !manual) }
  }
  const index = flow.index + 1
  if (!flow.steps[index]) return { outcome: 'pass', action: 'complete' }
  if (step.reviewRequired && !decision) return { outcome: 'pass', action: 'review' }
  return { outcome: 'pass', action: 'advance', workflow: nextTurn(flow, index, false) }
}

export function canContinue(ticket, latest) {
  if (!latest?.summary || latest.pendingReview || latest.authorityLost || ticket.assignmentId !== latest.id) return false
  const review = ticket.status === 'review' && latest.status === 'review'
  const rework = ticket.status === 'backlog' && latest.status === 'rework'
  // Native turns receive only incremental input, never a replacement brief.
  return (review || rework) && (!latest.requirements || ['title', 'description', 'acceptance', 'goalId']
    .every(key => ticket[key] === latest.requirements[key]))
}

// A returning agent has already seen every handoff through its own last
// delivery. Only steps completed since that point are new input.
export function handoff(flow, rows, resume) {
  let offset = 0
  if (resume) {
    offset = rows.findLastIndex(row => row.id === resume.id) + 1
    check(offset > 0, '找不到原会话的交付记录。', 409)
  }
  return JSON.stringify(rows.slice(offset).map(row => ({
    step: flow.steps[row.step].name, agent: flow.steps[row.step].botName, delivery: row.summary,
    ...(row.note && flow.steps[row.step].humanStep && { humanStep: flow.steps[row.step].humanStep.name }),
    ...(row.instruction && { instruction: row.instruction }), ...(row.note && { feedback: row.note }),
    outcome: row.outcome, ...(row.head && { head: row.head }), ...(row.proof && { check: row.proof }),
  })))
}

// The completing receipt is still in memory. Overlay it without changing the
// stored history. A self-return forwards just the reviewer's feedback.
export function receiptHandoff(a, prior, resume) {
  if (a.decision === 'return' && resume?.id === a.id)
    return JSON.stringify({ feedback: a.note, head: a.git?.head })
  const row = { id: a.id, step: a.workflow.index, outcome: a.outcome, summary: a.summary,
    instruction: a.instruction, note: a.note, head: a.git?.head, proof: a.git?.check }
  return handoff(a.workflow, [...prior.slice(0, -1), row], resume)
}
