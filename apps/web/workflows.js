import { badge, button, field, h, hint, icon, select, submit, tool } from "./ui.js"
import { executionLocation } from "./execution-location.js"
import { impactPreview } from "./workflow-impact.js"
import { dismiss, popup } from "./popup.js"
import { boundStep, mayInvoke } from "./harnesses.js"
import { receipt } from "./command.js"
import { action, stepEditor } from "./workflow-editor.js"
import { agents, capability, changedRepo, fromWorkspace, isGit, modes, versions, workspace } from "./workflow-draft.js"

const projectName = b => b.projects.find(p => p.id === b.projectId)?.name ?? "工作空间"
const canPublish = ctx => ctx.can("manage") && ctx.board.user.admin
const invalid = (bots, step) => !boundStep(bots,step)
const rule = flow => (isGit(flow) ? "Git" : "文本") + " · " + (flow.steps.some(s => s.onFailure != null)
  ? "整轮最多返工 " + (flow.maxReworks ?? 2) + " 次" : "失败交人工")

function writer(page) {
  const command = receipt()
  return (path, data, success) => ({ ...command(path,data), success, reopen:page ? undefined : workflowLibrary })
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
        edit && action(button(inactive ? "编辑并恢复" : "编辑", null, () => editor(ctx, {existing:flow}), "light"), "edit"),
        edit && !inactive && command("停用", "disable", () =>
          write("workflows", { id: flow.id, revision: flow.revision, disabled: true },
            isDefault ? "已停用并切回单人派工" : "工作流已停用")),
        edit && admin && action(button("发布模板", null, () => editor(ctx, {source:flow, shared:true}), "quiet"), "publish")))
  })
  const templates = b.workflowTemplates.map(preset =>
    h("article", { className: "wf-item", "data-template": preset.id },
      preview(preset),
      h("div", "wf-tools", h("span", "wf-state grow", preset.builtin ? "内置" : "空间共享 · v" + preset.revision),
        admin && !preset.builtin && action(button("编辑模板", null, () => editor(ctx, {existing:preset, shared:true}), "quiet"), "edit"),
        space && isGit(preset) ? hint("需在项目中使用") :
          canCreate && action(button("使用模板", "copy", () => editor(ctx, {source:preset}), "light"), "use"))))
  const fields = [
    overview,
    settings.defaultId && !current && hint("默认工作流已不可用。请检查智能体授权或重新选择默认工作流。"),
    h("section", "", h("div", "row", h("h3", "grow", space ? "工作空间工作流" : "项目工作流"),
      manage && !space && button("Git 仓库","git",()=>ctx.navigate("repositories"),"quiet","workflow-repositories"),
      canCreate && !page && button("新建工作流", "plus", () => editor(ctx), "primary", "new-workflow")),
    hint(space ? "无项目工单可直接使用。项目获授权使用每一步的智能体后，可单独选择默认工作流。" :
      "项目获得所需智能体和人工处理人的授权后，可使用工作空间流程。请在工作空间编辑共享流程。"),
    manage && !ready && configureAgents(ctx),
    (rows.length || ready || !manage) && h("div", "wf-collection", rows.length ? rows : h("p", "wf-empty", manage ?
      "从空白开始，或使用下方模板创建工作流。" : "暂无可用工作流。"))),
    h("section", "", h("div", "row", h("h3", "grow", "空间模板"),
      admin && button("新建模板", "plus", () => editor(ctx, {shared:true}), "quiet", "new-workflow-template")),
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
      h("div","wf-new-menu",button("从空白开始","plus",()=>editor(page),"nav-link","workflow-blank"),
        h("div","rail-label","从模板创建"),templates.map(t=>
          button(h("span","truncate",t.name),"copy",()=>editor(page,{source:t}),"nav-link"))),"end"))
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

function editor(ctx, { existing, source, shared = false } = {}) {
  if (!ctx.can("manage") || shared && !canPublish(ctx)) return
  dismiss()
  const b = ctx.board
  if (fromWorkspace(b,existing) || fromWorkspace(b,source)) return
  const space = workspace(b)
  const local = space && !shared
  if (local && isGit(existing ?? source)) return
  let latest = b
  const write = writer(ctx.workflowPage)
  const bots = shared ? new Map() : agents(b)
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
  const approve = shared && h("input", { type: "checkbox", required: true, name: "reviewTemplate" })
  const save = submit(shared ? existing ? "更新空间模板" : "发布空间模板" :
    existing?.disabled ? "保存并恢复" : "保存工作流", "check")
  save.id = "save-workflow"
  save.disabled = !shared && !bots.size

  const { list, count, add, read, refresh } = stepEditor({ board:b, bots, shared, original, git, changed })
  const draft = validate => ({
    name:name.lastChild.value.trim(), maxReworks:Number(limit.lastChild.value), steps:read(validate),
  })
  const impact = !shared && existing ? impactPreview(existing, () => draft(false)) : null
  function changed() {
    if (approve) approve.checked = false
    help.textContent = local ? "无项目工单通过文本交接。需要 Git 交付时，请在项目中绑定仓库并配置工作流。" : git()
      ? "各步使用相同仓库和基线，可混用本机与 SSH 传输。首步必须写入，失败时只能回到更早的写入步骤或交人工。"
      : "使用未登记 Git 的设备交接文字结果。失败时可回到更早的步骤或交人工。"
    impact?.refresh(latest)
  }
  for (const el of [name,list,limit]) el.addEventListener("input",changed)
  refresh()
  kind.onchange = () => refresh()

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
      impact?.refresh(next)
      return [shared ? next.user.admin : versions(next), !shared && next.workflowReviewers,
        existing && (shared ? next.workflowTemplates : next.workflows).find(item => item.id === existing.id)?.revision]
    },
    onSubmit: () => {
      if (!name.lastChild.value.trim()) throw new Error("请填写名称。")
      if (shared && !approve.checked) throw new Error("请先复核模板内容。")
      const ref = existing ? { id: existing.id, revision: existing.revision } : {}
      return write(shared ? "workflows/templates" : "workflows", { ...ref, ...draft(true) },
        shared ? "空间模板已发布" : space ? "工作空间工作流已保存" : "项目工作流已保存")
    },
  })
}
