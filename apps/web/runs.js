import { badge, button, h, hint, icon, select, stamp, warning } from "./ui.js"
import { workflowLibrary } from "./workflows.js"

const bound = (board, step) => {
  const bot = board.bots.find(item => item.id === step.botId && item.revision === step.botRevision)
  const device = bot && board.devices.find(item => item.id === bot.deviceId && !item.revoked)
  return device ? { bot, device } : null
}

export function workflowPicker(ctx) {
  const { board: b } = ctx
  const flows = b.workflows.filter(flow => !flow.disabled)
  const selector = select("派工方式", "workflowId", [["", "单个智能体"], ...flows.map(flow =>
    [flow.id, flow.name + " · " + flow.steps.length + " 步" + (flow.id === b.workflowSettings.defaultId ? " · 项目默认" : "")])],
  b.workflowSettings.defaultId ?? "", false)
  const selected = () => flows.find(flow => flow.id === selector.lastChild.value)
  const manage = button("工作流库", "workflow", () => workflowLibrary(ctx), "quiet", "dispatch-library")
  return {
    selector, selected, manage, field: flows.length ? selector : null,
    valid: flow => flow.steps.every(step => !!bound(b, step)),
  }
}

function marker(index, complete) {
  return h("span", "run-marker", complete ? icon("check") : String(index + 1))
}

export function planPreview(board, flow, resources) {
  const steps = flow.steps.map((step, index) => {
    const binding = bound(board, step)
    return h("li", "run-stage", marker(index), h("div", "grow",
      !binding ? warning(step.name + " · 智能体版本或设备已变化，请项目管理员在工作流库重新确认绑定。") :
        h("details", "run-info",
          h("summary", "", h("span", "run-line", h("strong", "", step.name),
            h("span", "grow truncate", binding.bot.name),
            badge(binding.device.online ? "在线" : "离线排队", binding.device.online ? "green" : "amber"))),
          step.instructions && h("p", "prose", step.instructions),
          h("p", "hint", binding.bot.name + " v" + binding.bot.revision + " · " + binding.bot.instructions),
          resources(binding.bot)),
      binding && hint([binding.device.name, binding.device.workspace, binding.device.harness].join(" / ")),
      binding?.device.git && hint([binding.device.git.repository + "@" + binding.device.git.base.slice(0, 8),
        step.mode === "test" ? binding.device.git.check : step.mode === "write" ? "开发写入" : "只读审查"].join(" · ")),
      step.onFailure != null && h("small", "return-path", icon("back"), "未通过时退回 " + flow.steps[step.onFailure].name)))
  })
  return h("section", "run-overview dispatch-plan",
    h("div", "row", icon("workflow"), h("strong", "grow", flow.name), h("small", "hint", "v" + flow.revision)),
    h("ol", "run-stages", steps, h("li", "run-stage", marker(steps.length), h("strong", "", "人工验收"))),
    flow.steps.some(step => step.onFailure != null) && hint("本次最多自动返工 " + (flow.maxReworks ?? 2) + " 次，超出转人工核对。"),
    hint("确认后依次自动派工。每步接收所选资料和本轮全部上游交付，可能修改文件、调用模型并产生费用。"))
}

export function stepLabel(flow) {
  return (flow.index + 1) + "/" + flow.steps.length + " · " + flow.steps[flow.index].name
}

export function gitRecord({ git }) {
  if (!git) return null
  const check = git.check
  return h("div", "git-record",
    h("details", "git-commit",
      h("summary", "", h("span", "truncate", git.repository), h("code", "", (git.head ?? git.input).slice(0, 10)),
        h("span", "hint", !git.head ? "输入" : git.mode === "write" ? "交付" : "已核对")),
      h("code", "", "输入　" + git.input),
      git.ref && h("code", "", "提交　" + git.head),
      git.ref && h("code", "", git.ref)),
    check && h("details", { className: "git-check", open: check.exitCode !== 0 },
      h("summary", "", badge(check.exitCode === 0 ? "测试通过" : "测试失败", check.exitCode === 0 ? "green" : "failed"),
        h("code", "", check.name), h("small", "hint", "退出码 " + check.exitCode + " · " + check.durationMs + " ms")),
      h("pre", "delivery-code", check.output || "命令未输出内容")))
}

export function requiresRework(a) {
  return a?.git && (a.outcome !== "pass" || a.workflow.index + 1 !== a.workflow.steps.length)
}

// The immutable plan attached to this run may differ from today's project default.
export function runTimeline(last, earlier, evidence, phases) {
  const flow = last.workflow
  const finished = ["review", "accepted", "rework"].includes(last.status)
  const stopped = last.handoffStopped || ["failed", "cancelled"].includes(last.status)
  // Include each actual handoff in order, then only the remaining planned steps.
  const visits = [...earlier.toReversed(), last].map(item => ({ item, index: item.workflow.index }))
  for (let i = flow.index + 1; i < flow.steps.length; i++) visits.push({ index: i })
  const stages = visits.map(({ item, index }) => {
    const step = flow.steps[index]
    const failed = item?.outcome === "fail"
    const done = !failed && (item?.status === "handed_off" || (item === last && finished))
    const state = item?.status === "returned" ? "打回 " + flow.steps[item.returnTo].name : failed ? "未通过" :
      done ? stamp(item.completedAt) : item ? phases[item.status] : stopped ? "未执行" : "等待上一步"
    const head = item?.git?.head
    const proof = item?.git?.check
    const line = h("div", "run-line", h("strong", "", step.name),
      h("span", "grow truncate", step.botName),
      head && h("code", { className: "run-sha", title: head }, head.slice(0, 8)),
      h("small", "hint", proof && (proof.exitCode === 0 ? "测试通过 · " : "测试失败 · "), state))
    const style = failed ? " returned" : done ? " done" : ""
    return h("li", { className: "run-stage" + style, "data-step-index": index,
      "aria-current": item === last && !finished ? "step" : null },
      failed ? h("span", "run-marker", icon("back")) : marker(index, done), h("div", "grow",
        item && item !== last ? h("details", "run-info", h("summary", "", line), evidence(item)) : line))
  })
  const human = last.status === "accepted" ? "已通过" : last.status === "rework" ? "已退回" :
    last.status === "review" ? (stopped ? "流程中止，待核对" : "等待验收") : "等待交付"
  return h("section", { className: "run-overview", "data-run": flow.runId },
    h("div", "row", icon("workflow"), h("strong", "grow", flow.name),
      flow.reworks > 0 && badge("已返工 " + flow.reworks + "/" + flow.maxReworks, "amber"), h("small", "hint", "v" + flow.revision)),
    h("ol", "run-stages", stages, h("li", { className: "run-stage" + (last.status === "accepted" ? " done" : ""),
      "aria-current": last.status === "review" ? "step" : null },
      marker(flow.steps.length, last.status === "accepted"), h("div", "run-line grow",
        h("strong", "grow", "人工验收"), h("small", "hint", stopped && !finished ? "流程中止" : human)))))
}

export function projectPlan(b, ticketId) {
  const current = b.tickets.find(t => t.id === ticketId)
  if (current && current.status !== "backlog") return b.assignments.find(a => a.id === current.assignmentId)?.workflow
  return b.workflows.find(flow => flow.id === b.workflowSettings.defaultId)
}

export function planSummary(ctx, ticketId) {
  const { board: b } = ctx
  const flow = projectPlan(b, ticketId)
  const item = b.tickets.find(t => t.id === ticketId)
  const active = item && item.status !== "backlog"
  return h("section", "project-plan",
    h("div", "row", h("span", "hint grow", active ? "本次派工" : "默认派工方式"),
      button("工作流库", "workflow", () => workflowLibrary(ctx), "quiet", "workflow-library")),
    h("strong", "", flow ? flow.name + " · v" + flow.revision : "单个智能体"),
    flow ? h("div", "run-path", flow.steps.map((step, index) =>
      h("span", index === flow.index ? "current-step" : "", step.name, icon("right"))), "人工验收")
      : hint("在工作流库中配置多个智能体，让它们按顺序交接。"))
}
