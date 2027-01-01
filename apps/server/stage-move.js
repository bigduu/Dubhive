import { check, current } from './data.js'
import { returnStep } from './threads.js'

const stageOf = step => 'step:' + (step.boardStage || step.name)

// A lane is a constraint on an existing command, never a ticket state.
// Validate the exact preview in the same immediate transaction as the normal
// command, after checking the actor, receipt and current ticket version.
export function verifyStageMove({ store, controls, rules }, board, ticket, action, input) {
  const { projectId:p } = board
  const move = input.stageTarget
  check(move && typeof move.lane === 'string', '请选择目标阶段。')
  const invalid = '目标阶段与当前流程不符，请刷新并重新确认。'
  if (action === 'dispatch') {
    const selected = store.all(p, 'workflow-settings')[0]
    check(selected?.defaultId && selected.defaultId === input.workflowId, '默认工作流已变化，请重新确认。', 409)
    current(selected.revision, move.settingsRevision)
    const flow = store.get(p, 'workflow', selected.defaultId)
    current(flow.revision, input.workflowRevision)
    const intake = controls.intake(p)
    current(intake.revision, move.intakeRevision)
    check(!intake.paused, '项目已暂停接单。', 409)
    check(ticket.status === 'backlog' && !input.runAt && move.lane === stageOf(flow.steps[0]), invalid, 409)
    return
  }

  check(ticket.assignmentId && (action === 'review' || action === 'cancel'), invalid, 409)
  current(ticket.assignmentId, input.assignmentId)
  const a = store.get(p, 'assignment', ticket.assignmentId)
  const flow = a.workflow
  if (action === 'cancel' || input.decision === 'rework') {
    // Entering a manual column with a binding would leave its handoff undone.
    const column = board.boardColumns?.find(c => c.id === input.columnId)
    check(column?.stage === 'backlog' && !column.hidden && !column.handoff &&
      move.lane === 'column:' + column.id, invalid, 409)
    current(board.columnRevision, move.columnRevision)
    check(action !== 'cancel' || !flow?.index && !flow?.sequence, '后续步骤请在工单内核对，不能跳回待办。', 409)
    check(!rules.gated(p,ticket.id,flow?.runId), '请先处理 CI 等待。',409)
    return
  }
  check(!a.autonomy?.phase || !['planning','waiting','summarizing','blocked'].includes(a.autonomy.phase), invalid,409)
  check(!a.handoffStopped && !a.authorityLost, '请在工单内核对已中止的流程。',409)
  if (input.decision === 'accept') {
    check(!a.pendingReview && move.lane === 'accepted' &&
      (!flow || a.outcome === 'pass' && flow.index === flow.steps.length - 1), invalid, 409)
    // The regular acceptance handler rechecks the live CI gate.
    return
  }
  check(a.pendingReview && flow && ['approve','return'].includes(input.decision), invalid,409)
  const index = input.decision === 'approve' ? flow.index + 1 : returnStep(flow)
  check(index === move.index && flow.steps[index] && stageOf(flow.steps[index]) === move.lane, invalid,409)
}
