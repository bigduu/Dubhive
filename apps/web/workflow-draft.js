import { bindings } from "./harnesses.js"

export const workspace = b => b.projectId == null
export const fromWorkspace = (b,flow) => !workspace(b) && flow?.workspace === true
export function agents(board,includeRestricted=false) {
  const bots = bindings(board,{includeRestricted})
  if (workspace(board)) for (const [id,bot] of bots) {
    if (bot.workspaceShared !== true || bot.device.git) bots.delete(id)
  }
  return bots
}
export const versions = b => [...agents(b).values()].map(bot => [bot.id, bot.revision, bot.deviceId, bot.harness, bot.device.machine, bot.device.git, bot.device.checkoutId])
export const changedRepo = (bots,step) => bots.has(step.botId) && bots.get(step.botId).device.checkoutId !== step.checkoutId
export const modes = { text: "文本", write: "Git 写入", read: "只读审查", test: "自动测试" }
export const isGit = flow => flow?.steps[0]?.mode === "write"

export function capability(mode, bot, first) {
  if (!bot) return ""
  const git = bot.device.git
  if (!mode || mode === "text") return git ? "此设备仅支持 Git 交付，请更换智能体或切换执行方式。" : ""
  if (!git) return "请先在项目的 Git 仓库中绑定此执行环境，或更换智能体。"
  if (first && (first.repository !== git.repository || first.base !== git.base)) return "请使用与第一步相同的仓库和基线。"
  if (mode === "test" && !git.check) return "此设备未登记自动测试，请更换智能体或调整步骤。"
  return ""
}

export const reworkWarning = "原返工目标已不符合条件，请重新选择。"

// A template carries only portable fields. A runnable definition binds each
// actor from the current scope, including steps after a human handoff.
export function workflowSteps(rows, { git, shared, bots, reviewers, validate }) {
  const first = !shared && bots.get(rows[0].botId)?.device.git
  return rows.map((row, index) => {
    const mode = git ? row.mode : "text"
    const { onFailure = null } = row
    const name = row.name.trim()
    if (validate) {
      if (!name) throw new Error("请填写每一步的名称。")
      if (git && !index && mode !== "write") throw new Error("Git 工作流必须以写入步骤开始。")
      if (onFailure != null && (onFailure < 0 || onFailure >= index ||
        git && rows[onFailure].mode !== "write")) throw new Error(reworkWarning)
    }
    const step = { name, instructions:row.instructions.trim(), mode, onFailure }
    const stage = row.boardStage.trim()
    if (stage) step.boardStage = stage
    if (index < rows.length - 1 && (row.review === "manual" || row.review === "human")) {
      step.reviewRequired = true
      if (row.review === "human") {
        const human = { name:row.humanName.trim(), instructions:row.humanTask.trim() }
        if (!shared) {
          if (validate && !reviewers.some(m => m.id === row.memberId)) throw new Error("请重新选择有验收权限的处理人。")
          human.memberId = row.memberId
        }
        step.humanStep = human
      }
    }
    if (shared) return step
    const bot = bots.get(row.botId)
    if (validate && (!bot || bot.canInvoke === false)) throw new Error("请为每一步选择可用的智能体。")
    const warning = validate && capability(mode,bot,first)
    if (warning) throw new Error(warning)
    return bot ? { ...step, botId:bot.id, botRevision:bot.revision } : step
  })
}
