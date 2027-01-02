import { badge, button, field, h, hint, icon, select, submit, tool } from "./ui.js"
import { executionLocation, gitTransportName } from "./execution-location.js"
import { impactPreview } from "./workflow-impact.js"
import { dismiss, popup } from "./popup.js"
import { bindings, boundStep, mayInvoke } from "./harnesses.js"

const workspace = b => b.projectId == null
const projectName = b => b.projects.find(p => p.id === b.projectId)?.name ?? "工作空间"
const fromWorkspace = (b,flow) => !workspace(b) && flow?.workspace === true
function agents(board,includeRestricted=false) {
  const bots = bindings(board,{includeRestricted})
  if (workspace(board)) for (const [id,bot] of bots) {
    if (bot.workspaceShared !== true || bot.device.git) bots.delete(id)
  }
  return bots
}
const canPublish = ctx => ctx.can("manage") && ctx.board.user.admin
const versions = b => [...agents(b).values()].map(bot => [bot.id, bot.revision, bot.deviceId, bot.harness, bot.device.machine, bot.device.git, bot.device.checkoutId])
const invalid = (bots, step) => !boundStep(bots,step)
const changedRepo = (bots,step) => bots.has(step.botId) && bots.get(step.botId).device.checkoutId !== step.checkoutId
const modes = { text: "文本", write: "Git 写入", read: "只读审查", test: "自动测试" }
const isGit = flow => flow?.steps[0]?.mode === "write"
const rule = flow => (isGit(flow) ? "Git" : "文本") + " · " + (flow.steps.some(s => s.onFailure != null)
  ? "整轮最多返工 " + (flow.maxReworks ?? 2) + " 次" : "失败交人工")
function capability(mode, bot, first) {
  if (!bot) return ""
  const git = bot.device.git
  if (!mode || mode === "text") return git ? "此设备仅支持 Git 交付，请更换智能体或切换执行方式。" : ""
  if (!git) return "请先在项目的 Git 仓库中绑定此执行环境，或更换智能体。"
  if (first && (first.repository !== git.repository || first.base !== git.base)) return "请使用与第一步相同的仓库和基线。"
  if (mode === "test" && !git.check) return "此设备未登记自动测试，请更换智能体或调整步骤。"
  return ""
}
const action = (element, name) => {
  element.dataset.action = name
  return element
}

// Reuse a receipt only while both the route and the entire draft are unchanged.
function writer(page) {
  let previous, operationId
  return (path, data, success) => {
    const key = JSON.stringify([path, data])
    if (previous !== key) operationId = crypto.randomUUID()
    previous = key
    return { path, data: { ...data, operationId }, success, reopen: page ? undefined : workflowLibrary }
  }
}

function stepRoute(flow,bots) {
  const stages = flow.steps.flatMap(step=>[
    {name:step.name, actor:bots?.get(step.botId)?.name},
    ...(step.reviewRequired ? [{name:step.humanStep?.name ?? "人工审查",actor:step.humanStep?.memberName,human:true}] : []),
  ])
  stages.push({name:"人工验收",human:true})
  return h("span", {className:"wf-route","aria-hidden":"true"},stages.map((step,i)=>
    h("span","",i>0 && icon("right"),h("span","wf-chip",icon(step.human ? "person" : "bot"),
      h("span","truncate",step.name),step.actor && h("small","truncate",step.actor)))))
}

function preview(flow, bots) {
  const devices = flow.steps.map(step => bots && !invalid(bots, step) ? bots.get(step.botId)?.device : null)
  const first = devices[0]?.git
  return h("details", "wf-preview",
    h("summary", "", icon("right"), h("span", "grow", h("strong", "", flow.name),
      h("span", "wf-rule", rule(flow)),
      stepRoute(flow,bots)),
    h("small", "", flow.steps.length + " 步")),
    h("ol", "", flow.steps.map((step, index) => {
      const bot = bots?.get(step.botId)
      const warning = capability(step.mode, bot, first)
      const who = bot ? bot.name + " v" + step.botRevision : "原智能体不可用"
      const target = flow.steps[step.onFailure]
      return h("li", "", h("strong", "", step.name),
        h("span", "", modes[step.mode ?? "text"], bots && " · " + who,
          devices[index] && " · " + bot.harness.name,
          bots && changedRepo(bots,step) ? " · 仓库绑定已变更，请重新保存工作流" : bot && invalid(bots, step) && " · 已更新至 v" + bot.revision),
        executionLocation(devices[index], devices[index - 1]?.machine),
        step.boardStage && h("div", "wf-failure", icon("board"), "流程阶段 · " + step.boardStage),
        step.reviewRequired && h("div", "wf-failure", icon("person"), step.humanStep
          ? [step.humanStep.name,step.humanStep.memberName,step.humanStep.instructions].filter(Boolean).join(" · ")
          : "完成后先由验收人审查，再交给 " + flow.steps[index + 1].name),
        h("div", "wf-failure", icon("back"), target ? "失败回到第 " + (step.onFailure + 1) + " 步 · " + target.name : "失败交人工"),
        warning && h("p", "wf-alert", warning),
        step.instructions && h("p", "prose", step.instructions))
    })))
}

function configureAgents(ctx) {
  const space = workspace(ctx.board)
  return h("div", "wf-empty row", h("span", "grow",space ?
    "在团队智能体中为可执行的智能体开启「允许工作空间派工」。" : "先为项目绑定可执行的智能体。"),
    button(space ? "团队智能体" : "配置智能体", "bot", () => {
      ctx.closeModal()
      ctx.navigate(space ? "agents" : "bots")
    }, "light"))
}

// The same definitions appear on the workspace page and in the contextual
// drawer. Only the latter needs to reopen after a successful edit.
function library(ctx) {
  const {board:b,workflowPage:page} = ctx
  const space = workspace(b)
  const manage = ctx.can("manage")
  const admin = canPublish(ctx)
  const bots = agents(b,true)
  const ready = [...bots.values()].some(bot=>bot.canInvoke !== false)
  const canCreate = manage && ready
  const settings = b.workflowSettings
  const current = b.workflows.find(f => f.id === settings.defaultId)
  const write = writer(page)
  const commands = new Map()
  function command(label, name, run) {
    if (page) return action(button(label,null,()=>ctx.save(run(),null),"quiet"),name)
    const value = String(commands.size)
    commands.set(value, run)
    return action(submit(label, null, value, "quiet"), name)
  }
  const setDefault = defaultId => write("workflows/default", { revision: settings.revision, defaultId },
    defaultId ? (space ? "已更新工作空间默认工作流" : "已更新项目默认工作流") : "已切回单人派工")
  const single = command("切回单人", "single", () => setDefault(null))
  single.id = "workflow-single"
  const follow = !space && !settings.inherited && manage && command("跟随工作空间", "inherit", () =>
    write("workflows/default",{revision:settings.revision,inherit:true},"已跟随工作空间默认设置"))
  const overview = h("div", "wf-default", icon("workflow"), h("div", "grow",
    h("small", "", settings.inherited ? "默认派工方式 · 跟随工作空间" : "默认派工方式"),
    h("strong", "", current?.name ?? "单人派工"),
    !settings.inherited && fromWorkspace(b,current) && h("span","wf-rule","来自工作空间")), follow,
    manage && (settings.defaultId || settings.inherited) && single)
  const rows = b.workflows.map(flow => {
    const inactive = flow.disabled
    const locked = fromWorkspace(b,flow)
    const edit = manage && !locked
    const first = bots.get(flow.steps[0].botId)?.device.git
    const allowed = mayInvoke(b,flow)
    const stale = flow.steps.some(step => invalid(bots, step) || capability(step.mode, bots.get(step.botId), first))
    const isDefault = current === flow
    return h("article", { className: "wf-item", "data-workflow": flow.id },
      preview(flow, bots),
      h("div", "wf-tools",
        h("span", "wf-state grow", "v" + flow.revision, locked && badge("来自工作空间"),
          isDefault && badge(space ? "工作空间默认" : settings.inherited ? "跟随工作空间" : "项目默认"),
          inactive && badge("已停用"), stale && badge(flow.steps.some(s=>changedRepo(bots,s)) ? "需重新确认仓库" : "需更新智能体", "amber"),
          !allowed && ctx.can("dispatch") && badge("调用受限")),
        manage && allowed && !inactive && !stale && (!isDefault || settings.inherited) &&
          command(isDefault ? "固定为项目默认" : "设为默认", "default", () => setDefault(flow.id)),
        edit && action(button(inactive ? "编辑并恢复" : "编辑", null, () => editWorkflow(ctx, flow), "light"), "edit"),
        edit && !inactive && command("停用", "disable", () =>
          write("workflows", { id: flow.id, revision: flow.revision, disabled: true },
            isDefault ? "已停用并切回单人派工" : "工作流已停用")),
        edit && admin && action(button("发布模板", null, () => editor(ctx, null, flow, true), "quiet"), "publish")))
  })
  const templates = b.workflowTemplates.map(preset =>
    h("article", { className: "wf-item", "data-template": preset.id },
      preview(preset),
      h("div", "wf-tools", h("span", "wf-state grow", preset.builtin ? "内置" : "空间共享 · v" + preset.revision),
        admin && !preset.builtin && action(button("编辑模板", null, () => editor(ctx, preset, null, true), "quiet"), "edit"),
        space && isGit(preset) ? hint("需在项目中使用") :
          canCreate && action(button("使用模板", "copy", () => editor(ctx, null, preset, false), "light"), "use"))))
  const fields = [
    overview,
    settings.defaultId && !current && hint("默认工作流已不可用。请检查智能体授权或重新选择默认工作流。"),
    h("section", "", h("div", "row", h("h3", "grow", space ? "工作空间工作流" : "项目工作流"),
      manage && !space && button("Git 仓库","git",()=>ctx.navigate("repositories"),"quiet","workflow-repositories"),
      canCreate && !page && button("新建工作流", "plus", () => editWorkflow(ctx), "primary", "new-workflow")),
    hint(space ? "无项目工单可直接使用。项目获授权使用每一步的智能体后，可单独选择默认工作流。" :
      "项目获得所需智能体和人工处理人的授权后，可使用工作空间流程。请在工作空间编辑共享流程。"),
    manage && !ready && configureAgents(ctx),
    (rows.length || ready || !manage) && h("div", "wf-collection", rows.length ? rows : h("p", "wf-empty", manage ?
      "从空白开始，或使用下方模板创建工作流。" : "暂无可用工作流。"))),
    h("section", "", h("div", "row", h("h3", "grow", "空间模板"),
      admin && button("新建模板", "plus", () => editor(ctx, null, null, true), "quiet", "new-workflow-template")),
    hint(canCreate ? "复制步骤和交接规则后选择智能体。更新模板不会影响已有工作流。" : "展开模板查看执行步骤、交接规则和验收方式。"), h("div","wf-collection",templates)),
  ]
  return {fields, canCreate, onSubmit:(_,value)=>manage && commands.get(value)?.()}
}

export function workspaceWorkflows(ctx,topbar) {
  const page = {...ctx,workflowPage:true}
  topbar.append(h("span","grow"))
  const {fields,canCreate} = library(page)
  if (canCreate) {
    const templates = ctx.board.workflowTemplates.filter(t=>!isGit(t))
    topbar.append(popup(button(["新建工作流",icon("chevron")],"plus",null,"primary","new-workflow"),
      h("div","wf-new-menu",button("从空白开始","plus",()=>editWorkflow(page),"nav-link","workflow-blank"),
        h("div","rail-label","从模板创建"),templates.map(t=>
          button(h("span","truncate",t.name),"copy",()=>editWorkflow(page,t),"nav-link"))),"end"))
  }
  return h("div","wf-library wf-page",fields)
}

export function workflowLibrary(ctx) {
  dismiss()
  const {board:b} = ctx
  ctx.dialog({
    expand: tool("复制工作流库链接", "copy", async () => {
      const url = new URL(location.pathname, location.origin)
      url.search = new URLSearchParams({view:"workflows"})
      if (!workspace(b)) url.searchParams.set("project",b.projectId)
      try {
        await navigator.clipboard.writeText(url.href)
        ctx.toast("已复制工作流库链接")
      } catch {
        ctx.toast("无法复制链接，请检查浏览器权限。")
      }
    }),
    drawer: true, className: "wf-library", eyebrow: projectName(b), title: "工作流库",
    ...library(ctx),
    watch: next => [next.workflowSettings, next.workflows, next.workflowTemplates, versions(next)],
    live: workflowLibrary,
    actions: [button("完成", null, ctx.closeModal, "light")],
  })
}

export function editWorkflow(ctx, existing) {
  const template = existing && ctx.board.workflowTemplates.find(t => t.id === existing.id)
  editor(ctx, template ? null : existing, template, false)
}

function editor(ctx, existing, source, shared) {
  if (!ctx.can("manage") || shared && !canPublish(ctx)) return
  dismiss()
  const b = ctx.board
  if (fromWorkspace(b,existing)) return
  const space = workspace(b)
  const local = space && !shared
  let latest = b
  const write = writer(ctx.workflowPage)
  const bots = agents(b)
  const options = [...bots.values()].map(({ id, name, revision, harness, device }) => [id,
    [name + " v" + revision, harness.name, device.machine, device.name + (device.online ? "" : "（离线）"),
      device.git && gitTransportName(device), device.git?.check && "测试"].filter(Boolean).join(" · ")])
  const original = existing ?? source
  const name = field(shared ? "模板名称" : "工作流名称", "name", {
    value: original?.name, maxLength: 40, placeholder: "例如：需求评估与交付",
  })
  const methods = [["text", "文本交接"]]
  if (!local) methods.push(["git", "Git 交付"])
  const kind = select("执行方式", "workflowMode", methods, isGit(original) ? "git" : "text")
  const limit = select("整轮返工上限", "maxReworks", [1, 2, 3, 4, 5].map(n => [String(n), n + " 次"]), String(original?.maxReworks ?? 2))
  if (local) kind.lastChild.disabled = true
  const git = () => !local && kind.lastChild.value === "git"
  const help = h("p", "hint")
  const list = h("ol", "wf-steps")
  // Keep a reference to the target row. A numeric index is meaningful only at the API boundary.
  const rules = new Map()
  const count = h("small", { role: "status" })
  const approve = shared && h("input", { type: "checkbox", required: true, name: "reviewTemplate" })
  const resetReview = () => { if (approve) approve.checked = false }
  const add = button("添加步骤", "plus", () => append({}), "quiet", "add-workflow-step")
  const save = submit(shared ? existing ? "更新空间模板" : "发布空间模板" :
    existing?.disabled ? "保存并恢复" : "保存工作流", "check")
  save.id = "save-workflow"
  save.disabled = !shared && !bots.size

  function readSteps(validate) {
    const rows = [...list.children]
    return rows.map((row, index) => {
      const name = row.querySelector("input").value.trim()
      if (validate && !name) throw new Error("请填写每一步的名称。")
      const instructions = row.querySelector("[name=stepInstructions]").value.trim()
      const rule = rules.get(row)
      const mode = git() ? rule.mode.value : "text"
      const onFailure = rule.target ? rows.indexOf(rule.target) : null
      if (validate && onFailure != null && (onFailure < 0 || onFailure >= index ||
        git() && rules.get(rule.target).mode.value !== "write")) throw new Error(rule.notice.textContent)
      if (validate && git() && !index && mode !== "write") throw new Error("Git 工作流必须以写入步骤开始。")
      const step = { name, instructions, mode, onFailure }
      const stage = rule.stage.value.trim()
      if (stage) step.boardStage = stage
      if (!rule.review.disabled && rule.review.value !== "auto") {
        step.reviewRequired = true
        if (rule.review.value === "human") {
          const read = key => rule.human.querySelector("[name="+key+"]").value.trim()
          step.humanStep = { name:read("humanName"), instructions:read("humanTask"),
            ...(!shared && { memberId:read("humanMember") }) }
        }
      }
      if (shared) return step
      const bot = bots.get(rule.agent.value)
      if (!validate && !bot) return step
      if (!bot) throw new Error("请为每一步选择可用的智能体。")
      const error = capability(mode, bot, bots.get(rules.get(rows[0]).agent?.value)?.device.git)
      if (validate && error) throw new Error(error)
      return { ...step, botId: bot.id, botRevision: bot.revision }
    })
  }

  const impact = !shared && existing ? impactPreview(existing,()=>({
    steps:readSteps(false),name:name.lastChild.value.trim(),maxReworks:Number(limit.lastChild.value),
  })) : null
  const updateImpact = () => impact?.refresh(latest)
  if (impact) for (const el of [name,list,limit]) el.addEventListener("input",updateImpact)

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
    const { mode, agent, device, problem, review } = rules.get(row)
    review.parentNode.hidden = review.disabled = !row.nextElementSibling
    const human = rules.get(row).human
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
    resetReview()
    const rows = [...list.children]
    const length = rows.length
    count.textContent = length + " / 8"
    add.disabled = length >= 8
    help.textContent = local ? "无项目工单通过文本交接。需要 Git 交付时，请在项目中绑定仓库并配置工作流。" : git()
      ? "各步使用相同仓库和基线，可混用本机与 SSH 传输。首步必须写入，失败时只能回到更早的写入步骤或交人工。"
      : "使用未登记 Git 的设备交接文字结果。失败时可回到更早的步骤或交人工。"
    rows.forEach((row, i) => {
      row.dataset.workflowStep = i + 1
      row.querySelector("[data-action=up]").disabled = !i
      row.querySelector("[data-action=down]").disabled = i === length - 1
      row.querySelector("[data-action=remove]").disabled = length === 1
      updateStep(row, i)
    })
    routes(rows)
    updateImpact()
    focus?.querySelector("input")?.focus()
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
    const people = (b.workflowReviewers || []).map(m=>[m.id,m.name])
    const human = h("div", "wf-human",
      field("人工步骤","humanName",{value:step.humanStep?.name,maxLength:40,placeholder:"例如 客户确认"}),
      shared ? hint("使用模板时选择处理人。") :
        select("处理人","humanMember",[["",space ? "选择工作空间成员" : "选择有验收权限的项目成员"], ...people],step.humanStep?.memberId),
      field("处理要求","humanTask",{value:step.humanStep?.instructions,maxLength:2000,rows:2,
        placeholder:"填写处理人需要提交的结果。结果将交给下一个智能体。"}))
    const notice = h("p", "wf-alert", "原返工目标已不符合条件，请重新选择。")
    const problem = h("p", "wf-alert")
    const rule = { title, stage:stage.lastChild, human, mode: mode.lastChild, failure: failure.lastChild, review: review.lastChild, notice, problem,
      target: step.onFailure == null ? null : list.children[step.onFailure] }
    rules.set(row, rule)
    title.oninput = () => routes([...list.children])
    rule.mode.onchange = rule.review.onchange = () => refresh()
    rule.failure.onchange = () => {
      rule.target = list.children[rule.failure.value] ?? null
      routes([...list.children])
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
      const stale = step.botId && invalid(bots, step)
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
    row.append(problem, h("textarea", { name: "stepInstructions", rows: 2, maxLength: 2000, value: step.instructions,
      placeholder: "填写此步的执行指引（选填）", "aria-label": "步骤指引" }))
    list.append(row)
    if (!initial) refresh(row)
  }
  for (const step of original?.steps ?? [{}]) append(step, true)
  refresh()
  kind.onchange = () => refresh()
  if (shared) name.oninput = list.oninput = limit.onchange = resetReview

  ctx.dialog({
    title: shared ? existing ? "编辑空间模板" : "发布空间模板" : existing ? "编辑工作流" : "新建工作流",
    eyebrow: shared ? "整个工作空间可见" : projectName(b), className: "wf-editor", wide: true,
    fields: [
      shared && hint("模板共享步骤、指引和返工规则。请移除项目专属信息，空间成员都能查看并复制。"),
      !shared && source && hint("已复制「" + source.name + "」，请为每步指定智能体。"),
      !shared && !bots.size && configureAgents(ctx),
      name, h("div", "wf-options", kind, limit), help, impact?.root,
      h("div", "wf-heading row", h("h3", "grow", "执行步骤"), count), list,
      h("div", "row wf-end", add, h("span", "", icon("person"), "人工验收")),
      hint("看板可在「显示设置 → 分组 → 流程阶段」按同名阶段汇总。添加下一步后，可在「成功时」选择人工审查或插入指定成员的人工处理步骤。首行单独返回 DUBHIVE_REWORK 或测试退出码非零时，按失败规则处理。达到自动返工上限后，下一次失败交人工处理。"),
      shared && h("label", "choice", approve, "已逐步复核，确认这些内容可在整个工作空间共享。"),
    ],
    actions: [!ctx.workflowPage && button("返回工作流库", "back", () => workflowLibrary({ ...ctx, board: latest }), "quiet wf-return"), save],
    watch: next => {
      latest = next
      updateImpact()
      return [shared ? next.user.admin : versions(next), !shared && next.workflowReviewers,
        existing && (shared ? next.workflowTemplates : next.workflows).find(item => item.id === existing.id)?.revision]
    },
    onSubmit: data => {
      const title = data.get("name").trim()
      if (!title) throw new Error("请填写名称。")
      if (shared && !approve.checked) throw new Error("请先复核模板内容。")
      const steps = readSteps(true)
      const ref = existing ? { id: existing.id, revision: existing.revision } : {}
      const maxReworks = Number(limit.lastChild.value)
      return write(shared ? "workflows/templates" : "workflows", { ...ref, name: title, steps, maxReworks },
        shared ? "空间模板已发布" : space ? "工作空间工作流已保存" : "项目工作流已保存")
    },
  })
}
