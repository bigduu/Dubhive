import { agentDraft } from "./agent-draft.js"
import { identity } from "./agent-identity.js"
import { avatar, button, field, h, hint, icon, submit, warning } from "./ui.js"
import { agentWriting } from "./agent-writing.js"
import { agentFormState, editorVersion, hasIdentity } from "./agent-form.js"
import { bindings, harnessFor } from "./harnesses.js"
import { modelField, nativeProblem } from "./plugin-config.js"
import { chooseRuntime, runtimeSettings, studioSteps } from "./agent-runtime.js"
import { workflowLibrary } from "./workflows.js"
import { projectGrants } from "./skills.js"
import { accessEditor } from "./agent-access.js"

function completed(ctx, id, connect, open) {
  const { board } = ctx
  const saved = board.bots.find(b => b.id === id)
  if (!saved || !ctx.can("manage")) return
  const binding = bindings(board).get(id)
  const device = board.devices.find(d => d.id === saved.deviceId)
  const projectOnly = nativeProblem(harnessFor(device, saved.harnessId))
  const ready = binding && !device.git && !board.intake?.paused &&
    (ctx.workspace ? board.runnable.includes(id) : ctx.can("dispatch"))
  const chat = ctx.workspace ? binding && device.sharedProjects : ready
  const shared = [saved.workspaceShared && "无项目派工", saved.allowChat && "个人对话"].filter(Boolean).join("和")
  const profile = () => ctx.workspace ? ctx.showAgent(id) : ctx.openResource("bots","agent",id)
  const list = ctx.workspace ? ctx.tab==="myAgents" ? "myAgents" : "agents" : "bots"
  const action = (label, glyph, onClick, key) => button(label, glyph, onClick, "studio-next", key)
  ctx.dialog({
    title: "新建智能体", className: "agent-studio", expand: studioSteps(2),
    fields: [h("section", { id: "agent-complete" },
      h("div", "studio-success", avatar(saved), icon("check")),
      h("h2", "", saved.name + (saved.deviceId ? " 已创建" : " 已保存，待绑定执行环境")),
      hint(binding ? [binding.harness.name, device.name, device.online ? "设备在线" : "离线排队"].join(" · ")
        : projectOnly ? "请在项目的执行设备详情中绑定原生项目。" : saved.deviceId ? "执行端暂不可用，请检查绑定。" : ctx.workspace ? "绑定执行环境后，可将智能体授权给项目。" : "绑定一个执行端后，即可在项目中派工。"),
      ctx.workspace && binding && hint(!device.sharedProjects ? "无项目派工与个人对话需要支持隔离的 Client。" :
        saved.useReceipts ? "使用了他人授权的能力，仅限你自己调用。" :
        shared ? "已按调用范围共享" + shared + "。项目需要单独授权。"
          : "仅你可使用。项目需要单独授权。"),
      !ctx.workspace && hint("已保存至工作空间，并授权给当前项目。"),
      h("div", "studio-next-steps",
        ready && ctx.createTicketForAgent && action("指派首张工单", "new", () => ctx.createTicketForAgent(id), "agent-first-ticket"),
        chat && action("开始对话","chat",()=>ctx.openChat(id),"agent-first-chat"),
        ctx.workspace && (binding || projectOnly) && !saved.useReceipts && action("授权到项目", "folder", () => ctx.showResource("bot",id,true), "agent-next-grant"),
        !ctx.workspace && projectOnly && action("设置原生项目", "folder", () => ctx.openResource("devices","device",device.id), "agent-next-native"),
        !ctx.workspace && binding && device.git && action("配置 Git 工作流", "workflow", () => workflowLibrary(ctx), "agent-next-workflow"),
        !binding && !board.devices.some(d => !d.revoked) && action("连接执行设备", "device", () => connect(ctx, id), "agent-next-device"),
        !binding && !projectOnly && action("配置执行环境", "edit", () => open(ctx, { bot: saved }), "agent-next-edit"),
        action("继续创建智能体", "plus", () => open(ctx, {}), "agent-next-new")))],
    actions: [button("返回智能体列表", null, () => ctx.navigate(list), "quiet", "agent-back-list"),
      button("查看智能体", "arrow", profile, "primary", "agent-next-profile")],
    watch: b => [b.bots.find(item => item.id === id), b.runnable, b.permissions, b.intake?.paused,
      b.devices.map(d => [d.id, d.online, d.revoked, d.harnesses, d.sharedProjects])],
    live: fresh => completed(fresh, id, connect, open),
  })
}

export function agentStudio(ctx, { bot, source, deviceId, harnessId, initialModel, fromLibrary, after, proposal, projectSkill, deviceSkill, focus }, connect) {
  if (!ctx.can("manage") || bot?.canEdit===false || bot?.shared) return
  const project = ctx.workspace ? "工作空间 · 智能体" : ctx.board.projects.find(p => p.id === ctx.board.projectId).name
  const title = bot ? "编辑智能体" : source ? "复制智能体" : "新建智能体"
  const draft = agentDraft(ctx, bot, source)
  const access = accessEditor(ctx.board, bot, ctx.api)
  const editor = agentFormState(ctx.board, { bot, source, proposal, projectSkill, deviceSkill, deviceId })
  const {pins, grants} = editor
  const models = new Map()
  if (initialModel) models.set(JSON.stringify([deviceId,harnessId]),initialModel)
  function selectRuntime(current, state) {
    chooseRuntime(current, { title, project, state, configure, editing: !!bot, connect: (fresh, back) => connect(fresh, bot?.id, back),
      resume: !bot && !source && !proposal && !hasIdentity(editor.text) &&
        ((fresh, draftBot, selection) => agentStudio(fresh, { bot:draftBot, ...selection }, connect)),
      restore: fresh => draft.restore(value => { editor.text = value; configure(fresh, state) }) })
  }
  function configure(current, state) {
    const { board, dialog } = current
    const fields = identity(board, bot, editor.text, draft)
    let selected, plugin
    const model = h("div","studio-model")
    const modelId = () => model.querySelector("input")?.value.trim() ?? ""
    const shared = projectGrants(current, pins)
    const updateScope = () => access.setResources(selected, pins, plugin)
    shared.field.addEventListener("change",updateScope)
    const save = submit("", "check")
    save.id = "save-agent"
    const runtime = runtimeSettings(board, { bot, source, state, grants, onChange: (device, harness) => {
      selected = device
      plugin = harness
      updateScope()
      const spec = modelField(plugin)
      model.hidden = !spec
      model.replaceChildren()
      if (spec) {
        const key = JSON.stringify([device?.id,plugin?.id])
        const original = bot && bot.deviceId === device?.id && harnessFor(device,bot.harnessId)?.id === plugin?.id
        const value = models.get(key) ?? (original ? editor.modelId : "")
        const control = field(spec.label, spec.key, { optional:true, maxLength:120, value, placeholder:"默认使用执行端设置" })
        control.oninput = () => models.set(key, modelId())
        model.append(control, hint("指定模型需要执行端支持 session/set_model。不可用时停止派工，不自动切换。"))
      }
      save.replaceChildren(icon("check"), device ? bot ? current.workspace ? "保存更改" : "保存新版本" : "创建智能体" : ctx.workspace ? "保存至工作空间" : "保存并授权给项目")
    } })
    const writing = agentWriting(current, runtime, fields, modelId)
    for (const section of runtime.fields) section.addEventListener("change", () => writing.sync())
    model.addEventListener("input", () => writing.sync())
    const change = button("更换环境", "device", () => {
      editor.text = fields.read()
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
        bot && warning(current.workspace ? "仅更换头像、开场建议或调整派工、对话开关会保留版本和项目授权。修改配置或调用范围会生成新版本，需要重新授权。"
          : "仅更换头像或开场建议将保留版本与授权。修改执行配置将撤销其他项目对旧版的授权。"),
        bot && (affected.length > 0 || routing) && warning("保存新版本后，请重新确认" +
          [affected.length && affected.length + " 条工作流", routing && "自动分配"].filter(Boolean).join("和") + "的绑定。"),
        h("section", "studio-section", h("h3", "", "身份信息"), fields.identity),
        h("section", "studio-section", h("h3", "", "职责与行为"), fields.behavior),
        h("section", "studio-section", h("div", "row", h("h3", "grow", "执行环境与能力"), change),
          h("div", "studio-card", runtime.fields,
            model,
            shared.field)),
        access.fields,
        hint(current.workspace ? "仅你可编辑配置。项目使用需要单独授权，设备凭据保留在执行机器上。" : "智能体归你所有，保存后将授权给当前项目。设备凭据保留在执行机器上。"),
      ],
      actions: [fields.status, save],
      dispose: draft.stop,
      init: form => queueMicrotask(() => {
        if (!form.isConnected) return
        draft.start()
        const section = focus==="skills" ? ".project-grants" : focus==="mcp" ? ".agent-scope" : null
        const target = section && form.querySelector(section)
        if (target) {
          target.tabIndex = -1
          target.focus({preventScroll:true})
          target.scrollIntoView({block:"center"})
        } else form.elements.namedItem(focus==="instructions" ? "instructions" : "name")?.focus({preventScroll:!focus})
        focus = null
      }),
      authorized: b => !bot || b.bots.some(row => row.id === bot.id && row.canEdit !== false && !row.shared),
      watch: b => editorVersion(b, bot?.id),
      sync: fresh => { runtime.sync(fresh.board); writing.sync(fresh.board) },
      onSubmit: data => {
        const policy = access.payload()
        if (!policy) return
        const target = runtime.payload(data)
        let savedId
        const profile = fields.read()
        return {
          path: "bots", data: {
            ...(bot && { id:bot.id, revision:bot.revision }), sharingRevision:bot?.sharingRevision ?? 0,
            ...profile, starters:profile.starters ?? [], modelId:modelId(),
            ...target, projectSkills:shared.payload(), ...policy,
          },
          success: target.deviceId ? "智能体已保存" : current.workspace ? "已保存至工作空间" : "已授权给当前项目，绑定执行环境后即可派工",
          clearDraft: draft.clear,
          after: result => { savedId = result.id },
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
