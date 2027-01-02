import { button, field, h, hint, select, tool } from "./ui.js"
import { executionLocation, gitTransportName } from "./execution-location.js"
import { boundStep, mayInvoke } from "./harnesses.js"
import { capability, changedRepo, modes, reworkWarning, workflowSteps, workspace } from "./workflow-draft.js"

export const action = (element, name) => {
  element.dataset.action = name
  return element
}

export function stepEditor({ board:b, bots, shared, original, git, changed }) {
  const space = workspace(b)
  const reviewers = b.workflowReviewers ?? []
  const people = shared ? [] : reviewers.map(m => [m.id,m.name])
  const options = [...bots.values()].map(({ id, name, revision, harness, device }) => [id,
    [name + " v" + revision, harness.name, device.machine, device.name + (device.online ? "" : "（离线）"),
      device.git && gitTransportName(device), device.git?.check && "测试"].filter(Boolean).join(" · ")])
  const list = h("ol", "wf-steps")
  // Keep a reference to the target row. A numeric index is meaningful only at the API boundary.
  const rules = new Map()
  const count = h("small", { role: "status" })
  const add = button("添加步骤", "plus", () => append({}), "quiet", "add-workflow-step")

  function read(validate) {
    const rows = [...list.children]
    const draft = rows.map(row => {
      const step = rules.get(row)
      return {
        name:step.title.value, instructions:step.instructions.value, boardStage:step.stage.value,
        mode:step.mode.value, botId:step.agent?.value, review:step.review.value,
        humanName:step.humanName.value, humanTask:step.humanTask.value, memberId:step.member?.value,
        onFailure:step.target ? rows.indexOf(step.target) : null,
      }
    })
    return workflowSteps(draft, {git:git(), shared, bots, reviewers, validate})
  }

  function routes(rows) {
    rows.forEach((row, i) => {
      const { failure, target, notice } = rules.get(row)
      const earlier = rows.slice(0, i).filter(prev => !git() || rules.get(prev).mode.value === "write")
      const lost = !!target && !earlier.includes(target)
      const options = earlier.map(prev => {
        const j = rows.indexOf(prev)
        const title = rules.get(prev).title.value.trim() || "未命名"
        return new Option("回到 " + (j + 1) + " · " + title, String(j), false, prev === target)
      })
      failure.replaceChildren(new Option("交人工处理", "manual", false, !target), ...options)
      if (lost) {
        const invalid = new Option("请重新选择", "", false, true)
        invalid.disabled = true
        failure.append(invalid)
      }
      notice.hidden = !lost
      failure.setCustomValidity(lost ? notice.textContent : "")
    })
  }

  function updateStep(row, index) {
    const { mode, agent, device, problem, review, human } = rules.get(row)
    review.parentNode.hidden = review.disabled = !row.nextElementSibling
    human.hidden = review.disabled || review.value !== "human"
    for (const input of human.querySelectorAll("input, textarea, select")) input.disabled = human.hidden
    mode.parentNode.hidden = mode.disabled = !git()
    if (git() && !mode.value) mode.value = index ? "read" : "write"
    const method = git() ? mode.value : "text"
    const first = git() && !index && method !== "write"
    for (const option of mode.options) option.disabled = !index && option.value !== "write"
    const bot = bots.get(agent?.value)
    const repo = bot?.device.git
    const firstRepo = bots.get(rules.get(list.firstChild).agent?.value)?.device.git
    const warning = capability(method, bot, firstRepo)
    problem.textContent = first ? "Git 工作流第一步必须写入。请调整顺序或确认写入权限。" : warning
    problem.hidden = !problem.textContent
    mode.setCustomValidity(first ? problem.textContent : "")
    agent?.setCustomValidity(warning)
    if (device) {
      const previous = bots.get(rules.get(row.previousElementSibling)?.agent?.value)
      const location = executionLocation(bot?.device, previous?.device.machine)
      device.hidden = !bot
      device.title = repo ? repo.repository + " · " + repo.base : ""
      device.replaceChildren()
      if (bot) device.append(bot.harness.name + " · " + bot.device.name)
      if (location) device.append(location)
      if (repo) device.append(repo.repository + " @ " + repo.base.slice(0, 10) + " · " + (repo.check ? "测试 " + repo.check : "未登记测试"))
    }
  }

  function refresh(focus) {
    const rows = [...list.children]
    const length = rows.length
    count.textContent = length + " / 8"
    add.disabled = length >= 8
    rows.forEach((row, i) => {
      row.dataset.workflowStep = i + 1
      row.querySelector("[data-action=up]").disabled = !i
      row.querySelector("[data-action=down]").disabled = i === length - 1
      row.querySelector("[data-action=remove]").disabled = length === 1
      updateStep(row, i)
    })
    routes(rows)
    changed()
    rules.get(focus)?.title.focus()
  }

  function append(step, initial = false) {
    const title = h("input", { name: "stepName", value: step.name, required: true, maxLength: 40,
      "aria-label": "步骤名称", placeholder: "步骤名称" })
    const row = h("li")
    const mode = select("操作", "mode", Object.entries(modes).slice(1), step.mode)
    mode.lastChild.value = step.mode ?? ""
    const failure = select("失败时", "onFailure", [])
    const review = select("成功时", "reviewRequired",
      [["auto", "自动交给下一步"], ["manual", "人工审查通过后交接"], ["human","插入人工处理步骤"]],
      step.humanStep ? "human" : step.reviewRequired ? "manual" : "auto")
    const stage = field("流程阶段","boardStage",{ value:step.boardStage, optional:true, maxLength:40,
      placeholder:"默认使用步骤名称" })
    const humanName = field("人工步骤","humanName",{value:step.humanStep?.name,maxLength:40,placeholder:"例如 客户确认"})
    const humanTask = field("处理要求","humanTask",{value:step.humanStep?.instructions,maxLength:2000,rows:2,
      placeholder:"填写处理人需要提交的结果。结果将交给下一个智能体。"})
    const member = !shared && select("处理人","humanMember",
      [["",space ? "选择工作空间成员" : "选择有验收权限的项目成员"], ...people],step.humanStep?.memberId)
    const human = h("div", "wf-human", humanName, member || hint("使用模板时选择处理人。"), humanTask)
    const notice = h("p", "wf-alert", reworkWarning)
    const problem = h("p", "wf-alert")
    const instructions = h("textarea", { name: "stepInstructions", rows: 2, maxLength: 2000, value: step.instructions,
      placeholder: "填写此步的执行指引（选填）", "aria-label": "步骤指引" })
    const rule = { title, instructions, stage:stage.lastChild, mode:mode.lastChild, failure:failure.lastChild,
      human, review:review.lastChild, humanName:humanName.lastChild, humanTask:humanTask.lastChild,
      member:member && member.lastChild, notice, problem,
      target:step.onFailure == null ? null : list.children[step.onFailure] }
    rules.set(row, rule)
    title.oninput = () => routes([...list.children])
    rule.mode.onchange = rule.review.onchange = () => refresh()
    rule.failure.onchange = () => {
      rule.target = list.children[rule.failure.value] ?? null
      routes([...list.children])
      changed()
    }
    const move = up => {
      const other = up ? row.previousElementSibling : row.nextElementSibling
      if (other) {
        if (up) other.before(row)
        else other.after(row)
        refresh(row)
      }
    }
    const remove = () => {
      const next = row.nextElementSibling ?? row.previousElementSibling
      if (!next) return
      row.remove()
      rules.delete(row)
      refresh(next)
    }
    row.append(h("div", "row", title,
      action(tool("上移步骤", "chevron", () => move(true)), "up"),
      action(tool("下移步骤", "chevron", () => move(false)), "down"),
      action(tool("移除步骤", "cross", remove), "remove")))
    row.append(stage, h("div", "wf-conditions", mode, failure), notice, review, human)
    if (!shared) {
      const stale = step.botId && !boundStep(bots, step)
      const agent = select("执行智能体", "botId", [["", space ? "选择已共享的智能体" : "选择项目智能体"], ...options], stale ? "" : step.botId)
      rule.agent = agent.lastChild
      rule.device = h("p", "wf-device")
      row.append(agent, rule.device)
      agent.onchange = () => refresh()
      if (stale) {
        const latest = bots.get(step.botId)
        const text = changedRepo(bots,step) ? "仓库绑定已变化。请在项目 Git 仓库中核对，重新选择智能体并保存工作流。" : latest ? latest.name + " 已从 v" + step.botRevision + " 更新至 v" + latest.revision + "，请重新确认版本。"
          : !mayInvoke(b,step) ? "你没有原智能体的调用权限，请重新选择。" : "原智能体的设备或执行端不可用，请重新选择。"
        const status = h("p", "wf-alert", text)
        agent.lastChild.onchange = () => { status.hidden = !!agent.lastChild.value }
        row.append(status)
      }
    }
    row.append(problem, instructions)
    list.append(row)
    if (!initial) refresh(row)
  }
  for (const step of original?.steps ?? [{}]) append(step, true)
  return { list, count, add, read, refresh }
}
