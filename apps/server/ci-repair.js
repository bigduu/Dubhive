import { check, current } from './data.js'

export const repair = r => r.kind === 'ci' && r.ciMode === 'repair'

function finalDelivery(a) {
  check(a.git && a.outcome === 'pass' && !a.handoffStopped && a.workflow.index === a.workflow.steps.length - 1,
    '请先完成 Git 工作流的所有步骤。',409)
}

export function configureRepair(store, p, rule) {
  const latest = store.get(p,'assignment',rule.latestId)
  const writer = store.get(p,'assignment',rule.assignmentId)
  finalDelivery(latest)
  check(writer.git?.mode === 'write' && writer.git.head === rule.sha, '无法定位该提交的原开发会话。',409)
  check((latest.workflow.reworks ?? 0) < (latest.workflow.maxReworks ?? 2),'已达工作流返工上限。',409)
  Object.assign(rule,{ name:'CI 自动修复', ciMode:'repair', phase:'checking', repairs:0,
    workflowRun:latest.workflow.runId, writerThread:writer.thread.id,
    maxRepairs:Math.min(2, latest.workflow.maxReworks ?? 2), failedHeads:[] })
}

// The ordinary continuation dispatches the original writer and replays the
// downstream workflow, including any review gates. Only its final receipt may
// replace the SHA. Never rebind to a new dispatch or to an unrelated thread.
export function nextDelivery(store,p,rule,source) {
  const ticket = store.get(p,'ticket',rule.ticketId)
  const latest = store.get(p,'assignment',ticket.assignmentId)
  current(latest.workflow?.runId,rule.workflowRun)
  check(!latest.authorityLost && !latest.handoffStopped,'自动修复已中止，请人工核对。',409)
  if (['queued','running'].includes(ticket.status) || latest.pendingReview) return null
  current(ticket.status,'review')
  finalDelivery(latest)
  const resume = source(p,ticket,rule.waitActor)
  const writer = store.get(p,'assignment',resume.id)
  current(writer.thread.id,rule.writerThread)
  current(writer.git.head,resume.sha)
  check(!rule.failedHeads.includes(resume.sha),'修复没有产生新的提交，请人工核对。',409)
  return { version:ticket.version, latestId:latest.id, assignmentId:resume.id, sha:resume.sha,
    phase:'checking', ciStatus:'pending' }
}

// A workflow_run can finish while a human review or local QA is pending.
// Buffer only a receipt for the actual replacement writer, never a future SHA.
export function bufferResult(store,p,r,input) {
  const ticket = store.get(p,'ticket',r.ticketId)
  const a = store.get(p,'assignment',ticket.assignmentId)
  current(a.workflow?.runId,r.workflowRun)
  const writer = a.git.mode === 'write' ? a : store.get(p,'assignment',a.git.sourceId)
  current(writer.thread?.id,r.writerThread)
  check(writer.summary && writer.git.head && !r.failedHeads.includes(writer.git.head),
    '正在等待修复交付。',409)
  current(writer.git.head,input.sha)
  check(!r.early || r.early.writerId !== writer.id || r.early.ciStatus === 'pending','已经收到此提交的 CI 结果。',409)
  r.early = { writerId:writer.id, sha:input.sha, ciStatus:input.status, eventId:input.eventId, runUrl:input.runUrl }
  r.reason = '已收到 '+input.sha.slice(0,8)+' 的 CI 结果，等待工作流完成。'
}

export function assertRepairBudget(store,p,r) {
  const flow = store.get(p,'assignment',r.latestId).workflow
  check(r.repairs < r.maxRepairs && (flow.reworks ?? 0) < (flow.maxReworks ?? 2),
    'CI 未通过，已达自动返工上限，请人工核对。',409)
}
