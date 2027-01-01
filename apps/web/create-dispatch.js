import { h, warning } from "./ui.js"
import { bindings } from "./harnesses.js"
import { unscoped } from "./workspace-context.js"
import { agentPreview, availableFlows, dispatchable, planPreview, workflowLabel } from "./runs.js"

// Keep member IDs intact. Only an explicit, reviewed choice can add a dispatch.
export function createDispatch(board, owner, acceptance, save, dependencies) {
  const bots = bindings(board)
  const targets = new Map()
  const input = owner.lastChild
  const paused = !!board.intake?.paused
  function group(label, choices) {
    if (!choices.length) return
    input.append(h("optgroup", { label: label + (paused ? " · 暂停接单" : ""), disabled: paused },
      choices.map(({ value, title, plan, preview }) => {
        targets.set(value, { plan, preview })
        return new Option(title, value)
      })))
  }
  const members = Array.from(input.options).slice(1)
  if (members.length) input.append(h("optgroup", { label: unscoped(board.projectId) ? "工作空间成员" : "项目成员" }, members))
  group("智能体", [...bots.values()].filter(bot => !bot.device.git).map(bot => ({
    value: "bot:" + bot.id, title: [bot.name, bot.harness.name, bot.device.name].join(" · "),
    plan: { botId: bot.id, botRevision: bot.revision }, preview: () => agentPreview(bot),
  })))
  group("工作流", availableFlows(board,bots).filter(flow => dispatchable(bots, flow)).map(flow => ({
    value: "workflow:" + flow.id, title: workflowLabel(board,flow),
    plan: { workflowId: flow.id, workflowRevision: flow.revision }, preview: () => planPreview(bots, flow),
  })))
  if (!targets.size || paused) return

  const requirement = acceptance.lastChild
  const preview = h("div")
  const confirm = h("input", { id: "confirm-create-dispatch", type: "checkbox", disabled: true, required: true })
  const blocked = warning("前置工单尚未通过验收。请改为未指派或选择成员，稍后再派工。")
  const panel = h("section", { id: "create-dispatch-plan", hidden: true },
    preview, blocked, h("label", "choice", confirm, h("span", "", "确认创建后立即派工",
      h("small", "", "跳过待分配，直接排队。1 小时内未开始将退回待办，交付后由人工验收。"))))

  const pending = new Set((board.workIndex ?? board.tickets).filter(t => t.status !== "accepted").map(t => t.id))
  let target
  function checkDependencies() {
    if (!target) return
    const waiting = Array.from(dependencies?.querySelectorAll("input:checked") ?? []).some(el => pending.has(el.value))
    blocked.hidden = !waiting
    confirm.disabled = waiting
    if (waiting) confirm.checked = false
    save.disabled = !confirm.checked
  }
  if (dependencies) dependencies.onchange = checkDependencies
  confirm.onchange = checkDependencies
  requirement.oninput = () => requirement.setCustomValidity(
    target && !requirement.value.trim() ? "请先填写验收标准。" : "")
  input.onchange = () => {
    target = targets.get(input.value)
    confirm.checked = false
    confirm.disabled = panel.hidden = !target
    requirement.required = !!target
    requirement.oninput()
    acceptance.querySelector("small").textContent = target ? "派工必填" : "选填"
    save.firstChild.textContent = target ? "创建并派工" : "创建工单"
    save.disabled = !!target
    preview.replaceChildren(...(target ? [target.preview()] : []))
    checkDependencies()
  }
  return {
    panel,
    changed(next) {
      if (!target) return false
      if (next.intake?.paused) return true
      const current = bindings(next)
      const plan = target.plan
      if (plan.botId) return current.get(plan.botId)?.revision !== plan.botRevision || !!current.get(plan.botId)?.device.git
      const flow = availableFlows(next,current).find(item => item.id === plan.workflowId)
      return flow?.revision !== plan.workflowRevision || !dispatchable(current, flow)
    },
    apply(values) {
      if (target !== targets.get(values.assigneeId) || (target && (confirm.disabled || !confirm.checked)))
        throw new Error("请重新选择并确认派工计划。")
      if (!target) return
      values.assigneeId = null
      values.dispatch = target.plan
    },
  }
}
