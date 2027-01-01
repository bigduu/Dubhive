import { button, field, h, hint, icon, select, submit, warning } from "./ui.js"
import { receipt } from "./ticket-edit.js"

const modes = { off: "关闭", suggest: "仅建议", auto: "自动执行" }
const kinds = {
  member: ["成员", "person", "例如，负责需求确认、价格审批"],
  bot: ["智能体", "bot", "例如，擅长排查客户端崩溃"],
  workflow: ["工作流", "workflow", "例如，需要开发、审查和测试的改动"],
}

// Retain the saved hints, even when switching the assignment agent. The
// server's current options alone determine the IDs and versions we can send.
function targetPicker(options, saved, workflows) {
  const count = h("span", { className: "routing-count", "aria-live": "polite" })
  const list = h("div", "routing-targets")
  const empty = hint("未找到匹配的成员、智能体或工作流。")
  const excluded = h("p", { className: "hint", role: "status", hidden: true })
  const rows = options.map(item => {
    const { kind, name, id, revision } = item
    const previous = saved.find(t => t.kind === kind && t.id === id)
    const [type, glyph, example] = kinds[kind]
    const input = h("input", { type: "checkbox", checked: !!previous, name: "targets", value: kind + "/" + id })
    const note = h("textarea", { name: "hint", maxLength: 300, rows: 1, value: previous?.hint,
      placeholder: "专长或适用场景（选填） · " + example, "aria-label": name + " 的专长或适用场景" })
    const tag = h("span", "routing-type", type)
    const row = h("div", { className: "routing-target", "data-target-kind": kind, "data-target-id": id },
      h("label", "", input, icon(glyph), h("span", "truncate", name),
        revision && h("small", "", previous && previous.revision !== revision
          ? "更新为 v" + revision : "v" + revision), tag), note)
    list.append(row)
    const flow = kind === "workflow" && workflows.find(workflow => workflow.id === id)
    const includes = agent => kind === "bot" ? id === agent : flow && flow.steps.some(step => step.botId === agent)
    return { row, input, tag, note, type, name, kind, id, revision, includes, text: (name + " " + type).toLocaleLowerCase() }
  })
  const search = h("input", { type: "search", placeholder: "搜索名称或类型", "aria-label": "搜索可分配对象",
    onkeydown: event => { if (event.key === "Enter") event.preventDefault() } })
  search.oninput = () => {
    const term = search.value.trim().toLocaleLowerCase()
    for (const item of rows) item.row.hidden = !item.text.includes(term)
    empty.hidden = rows.some(item => !item.row.hidden)
  }
  const selected = () => rows.filter(r => r.input.checked)
  let agent
  function update() {
    const n = selected().length
    count.textContent = "已选 " + n + " / 32"
    for (const { input, includes, kind, tag, type, note } of rows) {
      const self = includes(agent)
      input.disabled = self || (!input.checked && n >= 32)
      tag.textContent = self ? (kind === "bot" ? "当前分配助手" : "含分配助手") : type
      note.disabled = note.hidden = !input.checked
    }
  }
  list.onchange = update
  const missing = saved.filter(t => !rows.some(r => r.id === t.id && r.kind === t.kind))
  empty.hidden = !!rows.length
  return {
    panel: h("div", "routing-picker",
      h("div", "row", h("h3", "grow", "可分配对象"), count),
      missing.length > 0 && warning(missing.map(t => t.name).join("、") + " 已不可用，保存时将移除。"), excluded,
      rows.length > 6 && h("label", "search", icon("search"), search), list, empty),
    exclude(agentId) {
      if (agent === agentId) return
      agent = agentId
      const removed = selected().filter(row => row.includes(agentId))
      for (const row of removed) row.input.checked = false
      excluded.hidden = !removed.length
      if (removed.length) excluded.textContent = "助手不能接单或参与目标工作流，已取消勾选 " +
        removed.map(row => row.name).join("、") + "。"
      update()
    },
    values: () => selected().map(({ kind, id, revision, note }) => ({
      kind, id, ...(revision != null && { revision }), hint: note.value.trim(),
    })),
  }
}

export function routingSettings(ctx) {
  const { board: b } = ctx
  if (!ctx.can("manage") || !b.triageOptions) return ctx.toast("当前项目暂不能配置分配助手。")
  const project = b.projects.find(p => p.id === b.projectId)
  const { agents, targets } = b.triageOptions
  const settings = b.triageSettings
  const saved = settings.targets ?? []
  const command = receipt()
  const mode = select("分配方式", "mode", Object.entries(modes), settings.mode)
  const agent = select("分配智能体", "botId", [["", "请选择普通智能体"],
    ...agents.map(a => [a.id, a.name + " · v" + a.revision])], settings.botId)
  const picker = targetPicker(targets, saved, b.workflows)
  const rules = field("分配规则", "instructions", { value: settings.instructions, rows: 3, maxLength: 2000,
    optional: true, placeholder: "例如，安装问题交给桌面组，涉及数据迁移时优先由成员核实。" })
  const intro = h("p", "routing-intro")
  const cost = h("div", "routing-cost")
  const save = submit("保存设置")
  save.id = "save-triage-settings"
  const config = h("fieldset", "routing-config",
    settings.problem && warning(settings.problem),
    !agents.length && h("div", "row", hint("需先将普通智能体绑定到非 Git 设备。"),
      button("新建智能体", "plus", () => ctx.newAgent(next => routingSettings(next)), "light")),
    agents.length > 0 && [rules, picker.panel, cost])
  function update() {
    const value = mode.lastChild.value
    const off = value === "off"
    const auto = value === "auto"
    config.disabled = config.hidden = agent.hidden = agent.lastChild.disabled = off
    picker.exclude(agent.lastChild.value)
    intro.textContent = off ? (settings.mode === "off"
      ? "当前由人工分配。开启后，助手会根据工单内容，在指定的成员、智能体和工作流中选择合适对象。"
      : "关闭后将清空分配规则和候选对象，未完成的分析与建议转为人工处理。")
      : "仅自动分析新建且未指派的工单。已有工单可从待分配收件箱手动发起分析。"
        + (settings.mode !== "off" ? "保存更改后，原分析和建议将转为人工处理。" : "")
    cost.replaceChildren(icon(auto ? "warning" : "lock"), h("span", "",
      auto ? "允许直接指派给所选成员，或启动所选智能体和工作流。执行可能修改文件，交付仍需人工验收。"
        : "仅提出建议，由人确认后分配。",
      "分析会将工单内容、规则和候选信息发送至助手的执行设备，可能产生模型费用。"))
    cost.classList.toggle("auto", auto)
    save.textContent = auto ? "保存并允许自动分配" : off && settings.mode !== "off" ? "关闭分配助手" : "保存设置"
    save.disabled = off ? settings.mode === "off" : !agents.length
  }
  mode.onchange = agent.onchange = update
  update()
  ctx.dialog({
    title: "分配助手", eyebrow: project.name + "　/　Triage Agent",
    className: "routing-settings", wide: true,
    fields: [h("div", "routing-selectors", mode, agent), intro, config],
    actions: [save],
    watch: next => [next.projectId, next.triageSettings?.revision, next.triageOptions],
    onSubmit(data) {
      const values = { revision: settings.revision, mode: data.get("mode") }
      if (values.mode !== "off") {
        const bot = agents.find(a => a.id === data.get("botId"))
        if (!bot) throw new Error("请选择用于分析工单的智能体。")
        const targets = picker.values()
        if (!targets.length) throw new Error("请勾选至少一个可分配对象。")
        Object.assign(values, { botId: bot.id, botRevision: bot.revision, instructions: data.get("instructions").trim(), targets })
        if (!settings.problem && values.mode === settings.mode && values.botId === settings.botId &&
          values.botRevision === settings.botRevision && values.instructions === settings.instructions &&
          targets.length === saved.length && targets.every(item => saved.some(old =>
            old.kind === item.kind && old.id === item.id && old.revision === item.revision && old.hint === item.hint)))
          return ctx.closeModal()
      }
      return { ...command("tickets/triage-settings", values),
        success: values.mode === "off" ? "已关闭分配助手" : "已保存分配设置 · " + modes[values.mode] }
    },
  })
}

export function settingsButton(ctx) {
  if (!ctx.can("manage") || !ctx.board.triageOptions) return null
  const { mode, botName, problem } = ctx.board.triageSettings
  const edit = button(["分配助手", mode !== "off" && h("span", "routing-mode", problem ? "需检查" : modes[mode])],
    "triage", () => routingSettings(ctx), "light", "triage-settings")
  edit.title = problem || botName || "按工单内容建议负责人、智能体或工作流"
  return edit
}
