import { modelField, nativeProblem, pluginLabels } from "./plugin-config.js"
import { h, hint, select } from "./ui.js"

const status = {
  ready: ["可选", ""],
  no_models: ["无可用模型", "已登录，请核对账号的模型权限或额度"],
  login_required: ["需登录", "请在设备上登录"],
  missing_adapter: ["缺少适配器", "请安装 ACP 适配器"],
  unavailable: ["不可用", "请检查安装和执行权限"],
  missing: ["未安装", "请在设备上安装命令行工具"],
}
export const harnessState = item => item?.pluginProblem
  ? [item.pluginProblem, "请联系工作空间管理员核对插件配置"]
  : status[item?.status] ?? status.unavailable
export const authHint = "“可选”表示通过本机检测。账号授权与额度请在设备上确认。"

// Devices registered before discovery exposed just one fixed execution target.
// An explicit selection must never silently move to another harness.
export function harnessFor(device, id) {
  if (!device) return
  if (!device.harnesses) return id == null ? { name: device.harness, status: "ready", supportsMcp: device.supportsMcp } : null
  return device.harnesses.find(item => item.id === (id ?? device.defaultHarnessId))
}

// Workflow and column pickers must check every step, including steps after
// an approval. The directory still needs to display device health separately.
export function mayInvoke(board, target) {
  const steps = target.steps ?? target.workflow?.steps ?? [target]
  if (board.projectId === null && board.scope === "workspace") {
    const allowed = new Set(board.bots.filter(bot => bot.canInvoke !== false).map(bot => bot.id))
    return steps.every(step => allowed.has(step.botId))
  }
  const blocked = new Set(board.bots.filter(bot => bot.canInvoke === false).map(bot => bot.id))
  return steps.every(step => !blocked.has(step.botId))
}

// A checkout changes even when the same alias and SHA are approved again.
export function boundStep(bots,step) {
  const bot=bots.get(step.botId)
  return bot && bot.revision===step.botRevision && bot.device.checkoutId===step.checkoutId &&
    !bot.device.repositoryUnavailable ? bot : null
}

export function bindings(board, { includeRestricted = false } = {}) {
  const devices = new Map(board.devices.filter(d => !d.revoked && !d.repositoryUnavailable).map(d => [d.id, d]))
  const result = new Map()
  for (const bot of board.bots) {
    if (bot.missingBinding || (!includeRestricted && bot.canInvoke === false)) continue
    const device = devices.get(bot.deviceId)
    const repo = device?.git && board.repositories?.find(r=>r.id===device.git.repository)
    if (repo && (repo.base!==device.git.base || !repo.deviceIds.includes(device.id))) continue
    const harness = harnessFor(device, bot.harnessId)
    if (harness?.status === "ready" && !nativeProblem(harness) && (!bot.modelId || modelField(harness)) &&
        (!harness.profileRequired || bot.usesModelProfile || bot.modelProfileId) &&
        (!bot.mcp?.length || harness.supportsMcp))
      result.set(bot.id, { ...bot, device, harness, projectSkills:bot.projectSkills?.map(ref => ({
        ...ref, name:board.projectSkills?.find(item=>item.id===ref.id)?.versions.find(v=>v.revision===ref.revision)?.name,
      })) })
  }
  return result
}

export function projectChatAgents(board) {
  return [...bindings(board).values()].filter(b => !b.device.git)
}

export function inventory(device) {
  if (!device.harnesses) return null
  const count = device.harnesses.filter(item => item.status === "ready").length
  return h("section", "harness-list",
    h("div", "row", h("strong", "grow", "执行端检测"), h("span", "", count + " / " + device.harnesses.length + " 可选")),
    h("ul", "", device.harnesses.map(item => {
      const [label, help] = harnessState(item)
      return h("li", { "data-harness": item.id, "data-status": item.status },
        h("div", "harness-name", h("strong", "", item.name),
          item.id === device.defaultHarnessId && h("small", "", "默认"),
          pluginLabels(item).map(text => h("small", "", text)),
          item.version && h("code", "", item.version)),
        h("div", "harness-status", help && h("span", "", help),
          h("span", "harness-signal", label)))
    })),
    hint(count ? authHint : "暂时没有可选执行端。请先在设备上完成安装或登录。"),
    hint("安装或登录后，在设备上运行 dubhive harnesses --refresh，空闲时会重新检测。"))
}

export function agentHarnessState(device, item) {
  if (item?.status==="ready" && item.profileRequired && !device.modelProfiles?.[item.id]?.length)
    return {usable:false, label:"需模型配置", help:"请在工作空间绑定模型配置，将智能体授权给项目后使用。"}
  const [label, help] = harnessState(item)
  return {usable:item?.status==="ready", label, help}
}

export function harnessPicker(device, prior) {
  const preferred = harnessFor(device, prior?.harnessId)
  const ready = agentHarnessState(device,preferred).usable
  const states = device.harnesses.map(item=>agentHarnessState(device,item))
  const options = device.harnesses.map((item,i) => [item.id,
    [item.name, item.version, item.id === device.defaultHarnessId && "默认", states[i].usable
      ? item.supportsMcp && "支持 MCP" : states[i].label].filter(Boolean).join(" · ")])
  const picker = select("执行端", "harnessId", [
    ["", ready ? "选择执行端" : prior ? "原执行端不可用，请重新选择" : "请选择可用执行端"], ...options,
  ], ready ? preferred.id : "")
  states.forEach(({usable, help}, i) => {
    const option = picker.lastChild.options[i + 1]
    option.title = help
    option.disabled = !usable
  })
  return picker
}
