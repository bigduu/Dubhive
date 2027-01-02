import { phases } from "./ticket-display.js"
import { badge, button, h, hint, icon, select, stamp, warning } from "./ui.js"
import { executionLocation } from "./execution-location.js"
import { unscoped } from "./workspace-context.js"
import { workflowLibrary } from "./workflows.js"
import { bindings, boundStep as bound, mayInvoke } from "./harnesses.js"

export function dispatchable(bots, flow) {
  return !flow.disabled && flow.steps.every(step => !!bound(bots, step))
}

export function resources(data) {
  const lines = [
    ["本地 Skill 指引", data.skills?.map(s => s.id + " v" + s.version)],
    ["关联 Skill", data.projectSkills?.map(s => (s.name ?? s.id) + " v" + s.revision)],
    ["MCP 连接", data.mcp?.map(m => m.id + "（" + m.tools.join("、") + "）")],
    ["附加知识", data.knowledge?.map(k => k.title + " v" + k.revision)],
    ["项目概述", data.overviewRevision ? ["v" + data.overviewRevision] : []],
  ]
  return lines.filter(([, items]) => items?.length)
    .map(([name, items]) => h("p", "hint", name + "　" + items.join("、")))
}

export function agentPreview(bot, previous) {
  const { device } = bot
  return h("div", "preview",
    h("div", "row", h("strong", "grow", bot.name + " · v" + bot.revision),
      device.online ? badge("在线", "green") : badge("离线排队", "amber")),
    hint([bot.harness.name, device.name, device.workspace].join(" / ")),
    executionLocation(device), ...resources(bot),
    bot.instructions && h("details", "", h("summary", "", "查看智能体指引"), h("p", "prose", bot.instructions)),
    bot.workspaceShared === false && hint("只有你可派工给这个智能体。工单、会话和交付结果对工作空间成员可见。"),
    previous && hint("将附带第 " + previous.generation + " 轮退回意见，不含该轮交付正文。"),
    hint("工单、指引和所选资料将发送至该设备。执行可能修改文件、调用模型并产生费用。"))
}

export function availableFlows(board, bots) {
  return board.workflows.filter(flow => !flow.disabled && mayInvoke(board,flow) &&
    (!unscoped(board.projectId) || flow.steps.every(step => {
      const bot = bots.get(step.botId)
      return bot?.workspaceShared === true && !bot.device.git
    })))
}

export function workflowLabel(board, flow) {
  const { defaultId, inherited } = board.workflowSettings
  const source = defaultId === flow.id
    ? (unscoped(board.projectId) || inherited ? "工作空间默认" : "项目默认")
    : flow.workspace && !unscoped(board.projectId) ? "工作空间" : null
  return [flow.name, flow.steps[0].mode === "write" && "Git", flow.steps.length + " 步", source].filter(Boolean).join(" · ")
}

export function workflowPicker(ctx, bots) {
  const { board: b } = ctx
  const flows = availableFlows(b, bots)
  const selector = select("派工方式", "workflowId", [["", "单个智能体"],
    ...flows.map(flow => [flow.id, workflowLabel(b,flow)])], b.workflowSettings.defaultId ?? "", false)
  const selected = () => flows.find(flow => flow.id === selector.lastChild.value)
  const manage = button("工作流库", "workflow", () => workflowLibrary(ctx), "quiet", "dispatch-library")
  return {
    selector, selected, manage, field: flows.length ? selector : null,
    valid: flow => dispatchable(bots, flow),
  }
}

function marker(index, complete) {
  return h("span", "run-marker", complete ? icon("check") : String(index + 1))
}

export function planPreview(bots, flow) {
  const route = flow.steps.map(step => bound(bots, step))
  const steps = flow.steps.map((step, index) => {
    const binding = route[index]
    const git = binding?.device.git
    return h("li", "run-stage", marker(index), h("div", "grow",
      !binding ? warning(step.name + " · 智能体版本、设备、仓库或执行端有变化，请管理员在工作流库重新确认绑定并保存。") :
        h("details", "run-info",
          h("summary", "", h("span", "run-line", h("strong", "", step.name),
            h("span", "grow truncate", binding.name),
            badge(binding.device.online ? "在线" : "离线排队", binding.device.online ? "green" : "amber"))),
          step.instructions && h("p", "prose", step.instructions),
          h("p", "hint", binding.name + " v" + binding.revision + " · " + binding.instructions),
          resources(binding)),
      executionLocation(binding?.device, route[index - 1]?.device.machine),
      binding && hint([binding.harness.name, binding.device.name, binding.device.workspace].join(" / ")),
      git && hint([git.repository, index ? "接收上一步提交" : "输入 " + git.base.slice(0, 10),
        step.mode === "test" ? "测试 " + git.check : step.mode === "write" ? "开发写入" : "只读审查"].join(" · ")),
      step.boardStage && hint("流程阶段 · " + step.boardStage),
      step.reviewRequired && h("small", "return-path", icon("person"), step.humanStep ?
        step.humanStep.name + " · " + step.humanStep.memberName + " 提交结果后继续" : "完成后先由验收人审查"),
      step.onFailure != null && h("small", "return-path", icon("back"), "未通过时退回 " + flow.steps[step.onFailure].name)))
  })
  return h("section", "run-overview dispatch-plan",
    h("div", "row", icon("workflow"), h("strong", "grow", flow.name), h("small", "hint", "v" + flow.revision)),
    h("ol", "run-stages", steps, h("li", "run-stage", marker(steps.length), h("strong", "", "人工验收"))),
    flow.steps.some(step => step.onFailure != null) && hint("本次最多自动返工 " + (flow.maxReworks ?? 2) + " 次，超出转人工核对。"),
    hint((flow.steps[0].mode === "write" ? "各设备使用各自配置的仓库与凭据，可混用本机和 SSH 传输。" : "") +
      "每步接收所选资料和本轮全部上游交付，可能修改文件、调用模型并产生费用。"))
}

export function stepLabel(flow) {
  return (flow.index + 1) + "/" + flow.steps.length + " · " + flow.steps[flow.index].name
}

function commits(git) {
  const sha = value => h("code", { className: "run-sha", title: value }, value.slice(0, 10))
  const wrote = git.mode === "write" && git.head
  return h("span", "run-commits",
    h("span", "", "输入 ", sha(git.input)),
    wrote && h("span", "", icon("arrow"), "交付 ", sha(git.head)))
}

export function gitRecord({ git }) {
  if (!git) return null
  const check = git.check
  const record = (label, value) => h("code", "", h("span", "", label), h("span", "", value))
  return h("div", "git-record",
    h("details", "git-commit",
      h("summary", "", h("span", "truncate", git.repository), commits(git)),
      record("输入", git.input),
      git.ref && record("交付", git.head),
      git.ref && record("引用", git.ref)),
    check && h("details", { className: "git-check", open: check.exitCode !== 0 },
      h("summary", "", badge(check.exitCode === 0 ? "测试通过" : "测试失败", check.exitCode === 0 ? "green" : "failed"),
        h("code", "", check.name), h("small", "hint", "退出码 " + check.exitCode + " · " + check.durationMs + " ms")),
      h("pre", "delivery-code", check.output || "命令未输出内容")))
}

export function requiresRework(a) {
  return (a?.git || a?.workflow?.steps.some(step => step.reviewRequired)) &&
    (a.outcome !== "pass" || a.workflow.index + 1 !== a.workflow.steps.length)
}

export const decisionLabel = decision =>
  ({ accept: "验收通过", approve: "人工审查通过", return: "人工打回修复", rework: "退回返工" })[decision]

// The immutable plan attached to this run may differ from today's project default.
export function runTimeline(last, earlier, evidence, ciBlocked) {
  const flow = last.workflow
  const finished = ["review", "accepted", "rework"].includes(last.status)
  const stopped = last.handoffStopped || ["failed", "cancelled"].includes(last.status)
  // Include each actual handoff in order, then only the remaining planned steps.
  const visits = [...earlier.toReversed(), last].map(item => ({ item, index: item.workflow.index }))
  for (let i = flow.index + 1; i < flow.steps.length; i++) visits.push({ index: i })
  const route = visits.map(({ item, index }) => item ?? flow.steps[index])
  const stages = visits.map(({ item, index }, visit) => {
    const step = flow.steps[index]
    const failed = item?.outcome === "fail"
    const done = !failed && (item?.status === "handed_off" || (item === last && finished))
    const state = item?.status === "returned" ? "打回 " + flow.steps[item.returnTo].name : failed ? "未通过" :
      done ? stamp(item.completedAt) : item ? phases[item.status] : stopped ? "未执行" : "等待上一步"
    const proof = item?.git?.check
    const line = h("div", "grow",
      h("div", "run-line", h("strong", "", step.name),
        h("span", "grow truncate", step.botName), h("small", "hint", state)),
      route[visit].harness && hint(route[visit].harness),
      executionLocation(route[visit], route[visit - 1]?.machine),
      item?.git && commits(item.git),
      proof && hint(proof.name + " · " + (proof.exitCode === 0 ? "测试通过" : "测试失败 · 退出码 " + proof.exitCode)))
    const style = failed ? " returned" : done ? " done" : ""
    const review = step.reviewRequired && (!item || item.pendingReview || ["approve", "return"].includes(item.decision))
    return [h("li", { className: "run-stage" + style, "data-step-index": index,
      "aria-current": item === last && !finished ? "step" : null },
      failed ? h("span", "run-marker", icon("back")) : marker(index, done), h("div", "grow",
        item && item !== last ? h("details", "run-info", h("summary", "", line), evidence(item)) : line)),
      review && h("li", { className: "run-stage" + (item?.decision === "approve" ? " done" : ""),
        "aria-current": item?.pendingReview ? "step" : null },
        h("span", "run-marker", icon("person")), h("div", "run-line grow",
          h("strong", "grow", step.humanStep?.name || "人工审查"),
          (item?.reviewer || step.humanStep) && h("span", "truncate", item?.reviewer || step.humanStep.memberName),
          h("small", "hint", item?.decision ? (item.decision === "approve" ? "通过" : "打回修复") :
            item?.pendingReview ? step.humanStep ? "等待处理结果" : "等待审查" : "等待上一步")))]
  })
  const human = last.pendingReview ? "等待交付" : last.status === "accepted" ? "已通过" : last.status === "rework" ? "已退回" :
    last.status === "review" ? (stopped ? "流程中止，待核对" : ciBlocked ? "等待 CI 通过" : "等待验收") : "等待交付"
  return h("section", { className: "run-overview", "data-run": flow.runId },
    h("div", "row", icon("workflow"), h("strong", "grow", flow.name),
      flow.reworks > 0 && badge("已返工 " + flow.reworks + "/" + flow.maxReworks, "amber"), h("small", "hint", "v" + flow.revision)),
    h("ol", "run-stages", stages, h("li", { className: "run-stage" + (last.status === "accepted" ? " done" : ""),
      "aria-current": last.status === "review" && !last.pendingReview && !ciBlocked ? "step" : null },
      marker(flow.steps.length, last.status === "accepted"), h("div", "run-line grow",
        h("strong", "grow", "人工验收"), h("small", "hint", stopped && !finished ? "流程中止" : human)))))
}

export function projectPlan(b, ticketId) {
  const current = b.tickets.find(t => t.id === ticketId)
  if (current && current.status !== "backlog") return b.assignments.find(a => a.id === current.assignmentId)?.workflow
  return availableFlows(b,bindings(b)).find(flow => flow.id === b.workflowSettings.defaultId)
}

export function planSummary(ctx, ticketId) {
  const { board: b } = ctx
  const flow = projectPlan(b, ticketId)
  const item = b.tickets.find(t => t.id === ticketId)
  const active = item && item.status !== "backlog"
  const bots = !active && flow && bindings(b)
  return h("section", "project-plan",
    h("div", "row", h("span", "hint grow", active ? "本次派工" : "默认派工方式"),
      button("工作流库", "workflow", () => workflowLibrary(ctx), "quiet", "workflow-library")),
    h("strong", "", flow ? flow.name + " · v" + flow.revision : "单个智能体"),
    flow ? h("div", "run-path", flow.steps.map((step, index) =>
      h("span", index === flow.index ? "current-step" : "",
        [step.name, active ? step.harness : bound(bots, step)?.harness.name].filter(Boolean).join(" · "), icon("right"),
        step.reviewRequired && ["人工审查", icon("right")])), "人工验收")
      : hint("在工作流库中配置多个智能体，让它们按顺序交接。"))
}
