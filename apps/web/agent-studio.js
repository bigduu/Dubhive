import { avatar, button, field, h, hint, icon, submit, tool, warning } from "./ui.js"
import { agentWriting } from "./agent-writing.js"
import { agentPortrait } from "./agent-portrait.js"
import { bindings } from "./harnesses.js"
import { chooseRuntime, runtimeSettings, studioSteps } from "./agent-runtime.js"
import { workflowLibrary } from "./workflows.js"
import { projectGrants } from "./skills.js"
import { accessEditor } from "./agent-access.js"

const templates = [
  { id: "review", name: "代码审查员", description: "复核变更、测试覆盖和兼容性风险。",
    instructions: "先阅读工单的验收标准，再逐项检查相关变更和测试。只做审查，不修改文件。\n按影响程度列出问题、文件位置、复现条件和修复建议。没有发现问题时，说明检查范围和未验证的场景。" },
  { id: "delivery", name: "研发工程师", description: "根据工单实现需求并提交验证结果。",
    instructions: "先理解现有实现和验收标准。复现问题并补充回归测试，再完成必要的修改。边界不清时请提出具体问题。\n交付时列出修改范围、验证命令和结果，标明尚未验证的场景。不要自行发布或操作生产数据。" },
  { id: "qa", name: "质量验证员", description: "验证主要场景、边界条件和异常恢复。",
    instructions: "将验收标准拆成可复现的检查步骤，使用独立测试数据。覆盖正常路径、边界输入和失败恢复。\n给出每项预期、实测结果和证据，区分通过、未通过与无法验证。遇到阻塞时说明原因，不改动产品代码。" },
  { id: "research", name: "调研分析师", description: "归纳材料，整理可追溯的决策依据。",
    instructions: "先确认问题、受众和材料范围，提取有依据的事实，交叉核对冲突信息。\n先给出结论，再列出证据和来源。明确区分事实、推断与待确认项，资料不足时说明缺口，不编造数据。" },
]

const textOf = item => ({
  name: item?.name ?? "", description: item?.description ?? "", instructions: item?.instructions ?? "",
})
const duplicate = bot => ({ ...textOf(bot), name: Array.from(bot.name).slice(0, 116).join("").trimEnd() + "（副本）" })

// Keep text in this tab only. Never restore device or tool authorizations from storage.
function localDraft(board, bot, source) {
  const key = ["dubhive.agent", board.user.id, board.workspace ? "workspace" : board.projectId, bot?.id ?? (source ? "copy." + source.id : "new")].join(".")
  let saved
  try {
    const data = JSON.parse(sessionStorage.getItem(key))
    if (data && ["name", "description", "instructions"].every(k => typeof data[k] === "string")) saved = { ...textOf(data), avatar:data.avatar }
  } catch { /* The editor also works when browser storage is disabled. */ }
  function write(value) {
    saved = null
    try {
      if (value) sessionStorage.setItem(key, JSON.stringify(value))
      else sessionStorage.removeItem(key)
      return true
    } catch { return false }
  }
  return {
    write,
    restore(apply) {
      if (!saved) return null
      const resume = h("div", "studio-draft", icon("history"),
        h("span", "grow", h("strong", "", "本页签有未保存的文字"), hint(saved.name || "未命名智能体")),
        button("恢复文字", null, () => { const text = saved; saved = null; resume.remove(); apply(text) }, "light", "restore-agent-draft"),
        tool("丢弃本页签草稿", "cross", () => { saved = null; write(null); resume.remove() }, "discard-agent-draft"))
      return resume
    },
  }
}

function templatePicker(board, bot, read, apply) {
  const existing = board.bots.filter(b => b.id !== bot?.id)
  const choices = new Map(templates.map(t => [t.id, t]))
  const list = h("select", { id: "agent-template", "aria-label": "职责模板或已有智能体" },
    new Option("选择模板或复制已有配置", ""),
    h("optgroup", { label: "职责模板" }, templates.map(t => new Option(t.name, t.id))),
    existing.length ? h("optgroup", { label: board.workspace ? "从我的智能体复制文字" : "从项目智能体复制文字" }, existing.map(item => {
      choices.set(item.id, duplicate(item))
      return new Option(item.name + " · v" + item.revision, item.id)
    })) : null)
  const note = hint("")
  const use = button("套用", null, () => {
    apply(textOf(choices.get(list.value)))
    list.value = ""
    list.onchange()
  }, "light", "apply-agent-template")
  list.onchange = () => {
    const choice = choices.get(list.value)
    use.disabled = note.hidden = !choice
    use.textContent = choice && Object.values(read()).some(Boolean) ? "替换文字" : "套用"
    note.textContent = choice ? (choice.description || choice.name) + " 仅替换名称、简介和指令。" : ""
  }
  list.onchange()
  return h("div", "studio-templates", h("div", "row", list, use), note)
}

function identity(board, bot, initial, draft) {
  const name = h("input", { name: "name", "aria-label":"名称", value: initial.name, maxLength: 120, required: true,
    placeholder: "例如，前端审查员", autocomplete: "off" })
  const description = h("textarea", { rows: 2, name: "description", value: initial.description,
    placeholder: "向团队介绍它擅长的工作", maxLength: 500 })
  const instructions = h("textarea", { name: "instructions", rows: 6, maxLength: 4000, required: true,
    value: initial.instructions, placeholder: "写明职责、工作范围、检查方法和交付要求。每次派工都会附上这份指令。" })
  const read = () => ({ avatar:portrait.value, name: name.value, description: description.value, instructions: instructions.value })
  const counter = h("small")
  const length = h("small")
  const portrait = agentPortrait(name, initial.avatar, update)
  const status = h("span", "studio-autosave")
  const conflict = h("span", "studio-conflict", "已有同名智能体，建议使用容易区分的名称。")
  let restore
  function update(store = true) {
    const value = name.value.trim()
    portrait.draw()
    counter.textContent = description.value.length + " / 500"
    length.textContent = instructions.value.length + " / 4000"
    conflict.hidden = !board.bots.some(b => b.id !== bot?.id && b.name === value)
    name.setCustomValidity(value ? "" : "请填写智能体名称。")
    instructions.setCustomValidity(instructions.value.trim() ? "" : "请填写工作指令。")
    if (!store) return
    restore?.remove()
    const text = read()
    const empty = !Object.values(text).some(Boolean)
    status.textContent = draft.write(empty ? null : text) ? (empty ? "" : "文字已暂存到本页签") : "此浏览器无法暂存文字"
  }
  function apply(text) {
    if ("avatar" in text) portrait.restore(text.avatar)
    name.value = text.name
    description.value = text.description
    instructions.value = text.instructions
    update()
  }
  for (const input of [name, instructions, description]) input.oninput = () => update()
  update(false)
  restore = draft.restore(apply)
  return {
    read, status, restore, apply,
    identity: h("div", "studio-card",
      h("div", "studio-property", h("span", "", "名称", h("small", "", "必填")), h("span", "studio-name", portrait.picker, name)),
      conflict,
      h("label", "studio-property", h("span", "", "简介", h("small", "", "用于展示，不加入任务指令")),
        h("span", "studio-text", description, counter))),
    behavior: h("div", "studio-card", h("label", "studio-instructions",
      h("span", "row", h("strong", "grow", "工作指令"), length), instructions)),
    templates: templatePicker(board, bot, read, apply),
  }
}

function completed(ctx, id, connect, open) {
  const { board } = ctx
  const saved = board.bots.find(b => b.id === id)
  if (!saved || !ctx.can("manage")) return
  const binding = bindings(board).get(id)
  const device = binding?.device
  const ready = binding && !device.git && !board.intake?.paused &&
    (ctx.workspace ? board.runnable.includes(id) : ctx.can("dispatch"))
  const chat = ctx.workspace ? device?.sharedProjects : ready
  const shared = [saved.workspaceShared && "无项目派工", saved.allowChat && "个人对话"].filter(Boolean).join("和")
  const profile = () => ctx.workspace ? ctx.showAgent(id) : ctx.openResource("bots","agent",id)
  const list = ctx.workspace ? ctx.tab==="myAgents" ? "myAgents" : "agents" : "bots"
  const action = (label, glyph, onClick, key) => button(label, glyph, onClick, "studio-next", key)
  ctx.dialog({
    title: "新建智能体", className: "agent-studio", expand: studioSteps(2),
    fields: [h("section", { id: "agent-complete" },
      h("div", "studio-success", avatar(saved), icon("check")),
      h("h2", "", saved.name + (saved.deviceId ? " 已创建" : " 已保存为草稿")),
      hint(binding ? [binding.harness.name, device.name, device.online ? "设备在线" : "离线排队"].join(" · ")
        : saved.deviceId ? "执行端暂不可用，请检查绑定。" : ctx.workspace ? "绑定运行时后，可将智能体授权给项目。" : "绑定一个执行端后，即可在项目中派工。"),
      ctx.workspace && binding && hint(!device.sharedProjects ? "无项目派工与个人对话需要支持隔离的 Client。" :
        saved.useReceipts ? "使用了他人授权的能力，仅限你自己调用。" :
        shared ? "已按调用范围共享" + shared + "。项目需要单独授权。"
          : "仅你可使用。项目需要单独授权。"),
      !ctx.workspace && hint("已保存至工作空间，并授权给当前项目。"),
      h("div", "studio-next-steps",
        ready && ctx.createTicketForAgent && action("指派首张工单", "new", () => ctx.createTicketForAgent(id), "agent-first-ticket"),
        chat && action("开始对话","chat",()=>ctx.openChat(id),"agent-first-chat"),
        ctx.workspace && binding && !saved.useReceipts && action("授权到项目", "folder", () => ctx.showResource("bot",id,true), "agent-next-grant"),
        !ctx.workspace && device?.git && action("配置 Git 工作流", "workflow", () => workflowLibrary(ctx), "agent-next-workflow"),
        !binding && !board.devices.some(d => !d.revoked) && action("连接执行设备", "device", () => connect(ctx, id), "agent-next-device"),
        !binding && action("配置执行环境", "edit", () => open(ctx, { bot: saved }), "agent-next-edit"),
        action("继续创建智能体", "plus", () => open(ctx, {}), "agent-next-new")))],
    actions: [button("返回智能体列表", null, () => ctx.navigate(list), "quiet", "agent-back-list"),
      button("查看智能体", "arrow", profile, "primary", "agent-next-profile")],
    watch: b => [b.bots.find(item => item.id === id), b.runnable, b.permissions, b.intake?.paused,
      b.devices.map(d => [d.id, d.online, d.revoked, d.harnesses, d.sharedProjects])],
    live: fresh => completed(fresh, id, connect, open),
  })
}

export function agentStudio(ctx, { bot, source, deviceId, harnessId, fromLibrary, after, proposal, projectSkill, deviceSkill, focus }, connect) {
  if (!ctx.can("manage") || bot?.canEdit===false || bot?.shared) return
  const project = ctx.workspace ? "工作空间 · 智能体" : ctx.board.projects.find(p => p.id === ctx.board.projectId).name
  const title = bot ? "编辑智能体" : source ? "复制智能体" : "新建智能体"
  const draft = localDraft(ctx.board, bot, source)
  const access = accessEditor(ctx.board, bot)
  const grants = new Map()
  if (deviceSkill) grants.set(JSON.stringify([deviceId, "skill", deviceSkill.id, deviceSkill.version]), true)
  const pins = new Map((bot?.projectSkills ?? [])
    .filter(ref=>ctx.board.projectSkills?.some(s=>s.id===ref.id && !s.botOnly))
    .map(s => [s.id, s.revision]))
  if (projectSkill) pins.set(projectSkill.id, projectSkill.revision)
  let text = source ? duplicate(source) : { ...textOf(proposal ?? bot), avatar: bot?.avatar }
  let modelId = bot?.modelId ?? ""
  function selectRuntime(current, state) {
    chooseRuntime(current, { title, project, state, configure, editing: !!bot, connect: fresh => connect(fresh, bot?.id),
      resume: !bot && !source && !proposal && !Object.values(text).some(Boolean) &&
        ((fresh, draftBot, selection) => agentStudio(fresh, { bot:draftBot, ...selection }, connect)),
      restore: fresh => draft.restore(value => { text = value; configure(fresh, state) }) })
  }
  function configure(current, state) {
    const { board, dialog } = current
    const fields = identity(board, bot, text, draft)
    let selected
    const borrowed = () => current.workspace && (selected?.borrowed ||
      board.projectSkills.some(s=>s.borrowed && pins.has(s.id)))
    const model = field("ACP 模型 ID","modelId",{optional:true,maxLength:120,value:modelId,placeholder:"默认使用执行端设置"})
    model.oninput = e=>{ modelId=e.target.value.trim() }
    const shared = projectGrants(current, pins)
    const limited = hint("使用他人授权的资源，仅限自己调用。保存后不能授权给成员或项目。")
    const updateScope=()=>{
      const locked=!!borrowed()
      access.field.hidden=locked
      limited.hidden=!locked
      access.setDevice(locked ? null : selected)
    }
    shared.field.addEventListener("change",updateScope)
    const save = submit("", "check")
    save.id = "save-agent"
    const runtime = runtimeSettings(board, { bot, source, state, grants, onChange: device => {
      selected = device
      updateScope()
      save.replaceChildren(icon("check"), device ? bot ? current.workspace ? "保存更改" : "保存新版本" : "创建智能体" : ctx.workspace ? "保存草稿" : "保存项目草稿")
    } })
    const writing = agentWriting(current, runtime, fields, () => modelId)
    for (const section of runtime.fields) section.addEventListener("change", () => writing.sync())
    model.addEventListener("input", () => writing.sync())
    const change = button("更换环境", "device", () => {
      text = fields.read()
      selectRuntime(current, runtime.selection())
    }, "quiet", "agent-change-runtime")
    const affected = bot && board.workflows.filter(flow => !flow.disabled && flow.steps.some(step => step.botId === bot.id))
    const routing = bot && (board.triageSettings?.botId === bot.id || board.triageSettings?.targets?.some(item => item.kind === "bot" && item.id === bot.id))
    dialog({
      title, eyebrow: project,
      className: "agent-studio agent-editor", expand: bot ? h("span", "hint", "当前版本 v" + bot.revision) : studioSteps(1),
      fields: [
        h("div", "studio-title", h("h2", "grow", "配置智能体"), writing.ask, fields.templates), writing.panel,
        proposal && hint("来自私人对话，仅提取名称、简介和指令。请核对后再与项目共享。"),
        fields.restore, source && hint("复制了名称、简介和指令，保留同设备可用的本地 Skill。项目 Skill 与 MCP 需要重新选择。"),
        bot && warning(current.workspace ? "只更换头像或调整派工、对话开关会保留版本和项目授权。修改配置或调用范围会生成新版本，需要重新授权。"
          : "本项目会使用新版本。其他项目对旧版的授权将撤销，如需继续使用请重新授权。"),
        bot && (affected.length > 0 || routing) && warning("保存新版本后，请重新确认" +
          [affected.length && affected.length + " 条工作流", routing && "自动分配"].filter(Boolean).join("和") + "的绑定。"),
        h("section", "studio-section", h("h3", "", "身份信息"), fields.identity),
        h("section", "studio-section", h("h3", "", "职责与行为"), fields.behavior),
        h("section", "studio-section", h("div", "row", h("h3", "grow", "运行环境与能力"), change),
          h("div", "studio-card", runtime.fields,
            h("div","studio-model",model,hint("指定模型需要执行端支持 session/set_model。不可用时停止派工，不自动切换。")),
            shared.field)),
        access.field,limited,
        hint(current.workspace ? "仅你可编辑配置。项目使用需要单独授权，设备凭据保留在执行机器上。" : "智能体归你所有，保存后将授权给当前项目。设备凭据保留在执行机器上。"),
      ],
      actions: [fields.status, save],
      init: form => queueMicrotask(() => {
        const section = focus==="skills" ? ".project-grants" : focus==="mcp" ? ".agent-scope" : null
        const target = section && form.querySelector(section)
        if (target) {
          target.tabIndex = -1
          target.focus({preventScroll:true})
          target.scrollIntoView({block:"center"})
        } else form.elements.namedItem(focus==="instructions" ? "instructions" : "name")?.focus({preventScroll:!focus})
        focus = null
      }),
      watch: b => [b.bots.find(item => item.id === bot?.id)?.revision,
        b.bots.find(item => item.id === bot?.id)?.sharingRevision, b.members,
        b.devices.map(d => [d.id, d.revoked, d.defaultHarnessId, d.harnesses, d.skills, d.supportsMcp, d.mcp, d.sharedProjects, d.borrowed])],
      sync: fresh => { runtime.sync(fresh.board); writing.sync(fresh.board) },
      onSubmit: data => {
        const policy = borrowed() ? {mode:"private",memberIds:[]} : access.payload()
        if (!policy) return
        const target = runtime.payload(data)
        let savedId
        return {
          path: "bots", data: { ...(bot && { id: bot.id, revision: bot.revision }), ...fields.read(), modelId, ...target,
            projectSkills: shared.payload(), access: policy, ...(current.workspace && {workspaceShared:!borrowed() && access.workspaceShared,allowChat:!borrowed() && access.allowChat,sharingRevision:bot?.sharingRevision ?? 0}) },
          success: target.deviceId ? "智能体已保存" : current.workspace ? "草稿已保存至工作空间" : "已保存项目草稿，绑定执行设备后即可派工",
          after: result => { savedId = result.id; draft.write(null) },
          reopen: fresh => {
            if (after) return after(fresh, savedId)
            const activated = bot && !bot.deviceId && target.deviceId && fresh.workspace
            if (activated || !bot && (!deviceId || fromLibrary))
              return completed(fresh, savedId, connect, (next, options) => agentStudio(next, options, connect))
            if (bot && fresh.workspace) return fresh.showResource("bot",savedId)
          },
        }
      },
    })
  }
  const prior = bot ?? source
  if (prior || deviceId || after) configure(ctx, { deviceId: deviceId ?? prior?.deviceId,
    harnessId: harnessId ?? (!deviceId || deviceId === prior?.deviceId ? prior?.harnessId : undefined) })
  else selectRuntime(ctx, {})
}
