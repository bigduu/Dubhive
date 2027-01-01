// Columns project execution receipts. Drops request separate, validated commands.
const slot = (stage, stageName, stageRank) => ({ stage, stageName, stageRank })
const agent = (name, index) => slot("step:"+name, name, 100 + index * 2)
const human = (name, index) => slot("human:"+name, "人工 · " + name, 101 + index * 2)
const gate = index => slot("gate", "人工审查", 101 + index * 2)
const review = slot("review", "待验收", 140)
const accepted = slot("accepted", "已验收", 150)

export function workflowStage(row, board) {
  if (row.status === "backlog") return slot("column:"+(row.columnId || "backlog"), row.columnName || "待办", 0)
  if (row.status === "accepted") return accepted
  if (row.status === "duplicate") return slot("duplicate","重复",160)
  if (row.status === "unknown" || row.handoffStopped) return slot("check", "待核对", 130)
  if (row.pendingReview) return row.humanStage ? human(row.humanStage,row.stepNumber) : gate(row.stepNumber)
  if (row.status === "review") return board.ciBlocked?.[row.id] ? slot("ci", "等待 CI", 120) : review
  if (row.workflowStage) return agent(row.workflowStage,row.stepNumber)
  return row.status === "running" ? slot("running", "进行中", 95) : slot("queued", "待执行", 90)
}

export function stageOptions(board, rows, local) {
  const slots = []
  if (local) {
    for (const c of board.boardColumns)
      if (c.stage === "backlog" && !c.hidden) slots.push(slot("column:"+c.id,c.name,0))
    const flow = board.workflows?.find(f => f.id === board.workflowSettings?.defaultId)
    const plans = new Map()
    if (flow) plans.set(flow.id+":"+flow.revision,flow)
    const active = new Set(rows.filter(t=>!["backlog","accepted"].includes(t.status)).map(t=>t.assignmentId))
    for (const a of board.assignments || []) {
      if (a.workflow && active.has(a.id)) plans.set(a.workflow.id+":"+a.workflow.revision,a.workflow)
    }
    for (const plan of plans.values()) plan.steps.forEach((step,index) => {
      slots.push(agent(step.boardStage || step.name,index))
      if (step.reviewRequired) slots.push(step.humanStep ? human(step.humanStep.name,index) : gate(index))
    })
    slots.push(review,accepted)
  }
  // Sorting before deduplication preserves the earliest position of shared
  // business stages across workflows. Never discard older running versions.
  for (const row of rows) slots.push(row)
  return new Map(slots.sort((a,b)=>a.stageRank-b.stageRank).map(s=>[s.stage,s.stageName]))
}
