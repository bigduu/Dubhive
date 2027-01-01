import { button, field, h, hint, icon, submit, warning } from "./ui.js"
import { receipt } from "./ticket-edit.js"
import { ticketDestination, unscoped } from "./workspace-context.js"
import { picker } from "./triage-picker.js"

const modes = { off: "关闭", suggest: "仅建议", auto: "自动执行" }
const kinds = {
  project: ["建议项目", "folder", "例如，客户端体验反馈。移动前始终需要人工确认。"],
  member: ["成员", "person", "例如，负责需求确认、价格审批"],
  bot: ["智能体", "bot", "例如，擅长排查客户端崩溃"],
  workflow: ["工作流", "workflow", "例如，需要开发、审查和测试的改动"],
}

// Retain the saved hints, even when switching the assignment agent. The
// server's current options alone determine the IDs and versions we can send.
function targetPicker(options, saved, workflows) {
  const count = h("span", { className: "routing-count", "aria-live": "polite" })
  const list = h("div", "routing-targets")
  const empty = hint("未找到匹配的项目、成员、智能体或工作流。")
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
      rows.some(r=>r.kind==="project") && hint("项目仅供无项目工单选择。勾选后，分配助手可以看到候选项目名称和说明，跨项目始终先由人确认。"),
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

function labelPicker(tickets, saved) {
  const selected = new Set(saved)
  const existing = [...new Set(tickets.flatMap(t => t.labels ?? []))]
    .filter(label => !/[,，\r\n\u2028\u2029]/.test(label)).sort()
  const count = h("span", { className: "routing-count", "aria-live": "polite" })
  const chips = h("div", "routing-label-chips")
  const matches = h("div", "routing-label-matches")
  const issue = h("p", { className: "error", role: "alert", hidden: true })
  const input = h("input", { id: "routing-labels", name: "labelOptions", autocomplete: "off",
    placeholder: "输入后按回车，可用逗号分隔" })
  const draft = () => input.value.split(/[,，]/).map(s => s.trim()).filter(Boolean)
  function validate(labels) {
    if (labels.length > 32) return "最多允许 32 个标签。"
    if (new Set(labels).size !== labels.length) return "同一标签只能添加一次。"
    if (labels.some(s => [...s].length > 24 || /[\r\n\u2028\u2029]/.test(s)))
      return "标签不能换行，每个最多 24 个字。"
    return ""
  }
  function suggest() {
    const labels = [...selected, ...draft()]
    count.textContent = labels.length + " / 32"
    issue.textContent = validate(labels)
    issue.hidden = !issue.textContent
    input.setAttribute("aria-invalid", String(!issue.hidden))
    const words = input.value.split(/[,，]/)
    const term = words.pop().trim().toLocaleLowerCase()
    const pending = new Set([...selected, ...words.map(word => word.trim())])
    const options = pending.size < 32 ? existing.filter(label =>
      !pending.has(label) && label.toLocaleLowerCase().includes(term)).slice(0, 6) : []
    matches.replaceChildren(...options.map(label => button(label, "plus", () => {
      input.value = [...words, label].join("，")
      suggest()
      add()
    }, "quiet")))
  }
  function draw() {
    chips.replaceChildren(...[...selected].map(label => {
      const remove = button([label, icon("cross")], null, () => {
        selected.delete(label)
        draw()
        input.focus()
      }, "routing-label-chip")
      remove.setAttribute("aria-label", "移除标签 " + label)
      return remove
    }))
    suggest()
  }
  function add() {
    if (issue.hidden) {
      for (const label of draft()) selected.add(label)
      input.value = ""
      draw()
    }
    input.focus()
  }
  input.oninput = suggest
  input.onkeydown = event => {
    if (event.isComposing || !["Enter", ",", "，"].includes(event.key)) return
    event.preventDefault()
    add()
  }
  draw()
  return {
    panel: h("div", "field routing-labels",
      h("div", "row", h("label", { className: "grow", htmlFor: input.id }, "可用标签"), count),
      h("div", "routing-label-editor", chips, input), matches, issue,
      hint("留空时不打标签。助手只能从这里选取标签，保留工单已有标签。")),
    values() {
      const labels = [...selected, ...draft()]
      const error = validate(labels)
      if (error) {
        input.focus()
        throw new Error(error)
      }
      return labels
    },
  }
}

export function routingSettings(ctx) {
  const { board: b } = ctx
  if (!ctx.can("manage") || !b.triageOptions) return ctx.toast("当前暂不能配置分配助手。")
  const workspace = unscoped(b.projectId)
  const scope = workspace ? "工作空间" : "项目 · " + ticketDestination(b).name
  const { agents, targets } = b.triageOptions
  const settings = b.triageSettings
  const saved = settings.targets ?? []
  const command = receipt()
  const options = workspace ? modes : { inherit:"跟随工作空间", ...modes }
  const mode = picker("分配方式", "mode", Object.entries(options), settings.inherited ? "inherit" : settings.mode)
  const agent = picker("分配智能体", "botId", [["", "请选择普通智能体"],
    ...agents.map(a => [a.id, a.name + " · v" + a.revision])], settings.botId ?? "", agents.length > 5)
  const choices = targetPicker(targets, saved, b.workflows)
  const labels = labelPicker([{labels:b.ticketLabels},...b.tickets], settings.labelOptions ?? [])
  const priority = h("input", { type: "checkbox", name: "autoPriority", checked: !!settings.autoPriority })
  const rules = field("分配规则", "instructions", { value: settings.instructions, rows: 3, maxLength: 2000,
    optional: true, placeholder: "例如，客户端崩溃标为「缺陷」，优先级设为高，交给研发工作流。信息不足时转人工。" })
  const intro = h("p", "routing-intro")
  const cost = h("div", "routing-cost")
  const save = submit("保存设置")
  save.id = "save-triage-settings"
  const config = h("fieldset", "routing-config",
    settings.problem && warning(settings.problem),
    !agents.length && (workspace
      ? h("div", "row", hint("在智能体管理中为可执行的智能体开启「允许工作空间派工」。"),
        button("管理智能体", "arrow", () => ctx.navigate("agents"), "light"))
      : h("div", "row", hint("需先将普通智能体绑定到非 Git 设备。"),
        button("新建智能体", "plus", () => ctx.newAgent(next => routingSettings(next)), "light"))),
    agents.length > 0 && [labels.panel,
      h("label", "routing-priority", priority, "评估优先级", hint("只补充未设置的优先级。")),
      rules, choices.panel, cost])
  function update() {
    const value = mode.lastChild.value
    const off = value === "off"
    const auto = value === "auto"
    const inherit = value === "inherit"
    config.disabled = config.hidden = off || inherit
    agent.hidden = agent.lastChild.disabled = config.hidden || !agents.length
    if (inherit) {
      intro.textContent = settings.inherited
        ? ["跟随工作空间设置", modes[settings.mode], settings.botName, settings.problem].filter(Boolean).join(" · ")
        : "恢复后，新建工单将按工作空间规则分配，包含工作空间允许的自动派工。"
      save.textContent = "跟随工作空间"
      save.disabled = !!settings.inherited
      return
    }
    choices.exclude(agent.lastChild.value)
    intro.textContent = off ? (settings.inherited
      ? "此项目将由人工分配，不再跟随工作空间设置。"
      : settings.mode === "off"
      ? "当前由人工分配。开启后，助手可根据工单内容补充标签和优先级，再选择成员、智能体或工作流。"
      : "关闭后将清空分类设置、分配规则和候选对象，未完成的分析与建议转为人工处理。")
      : (auto ? "新建的未指派工单将自动分类并分配。分析期间可人工接管。"
        : "新建的未指派工单会收到分类和分配建议。确认后生效，也可人工接管。")
        + (settings.mode !== "off" ? "保存更改后，原分析和建议将转为人工处理。" : "")
    cost.replaceChildren(icon(auto ? "warning" : "lock"), h("span", "",
      auto && "允许直接指派成员或启动智能体和工作流。执行可能修改文件，交付仍需人工验收。",
      "分析会将工单内容、规则、可用标签和候选信息发送至助手设备，可能产生模型费用。"))
    cost.classList.toggle("auto", auto)
    save.textContent = auto ? "保存并允许自动分配" : off && settings.mode !== "off" ? "关闭分配助手" : "保存设置"
    save.disabled = off ? settings.mode === "off" && !settings.inherited : !agents.length
  }
  mode.onchange = agent.onchange = update
  update()
  ctx.dialog({
    title: "分配助手", eyebrow: scope + "　/　Triage Agent",
    className: "routing-settings", wide: true,
    fields: [workspace && hint("适用于无项目工单及跟随工作空间设置的项目。"),
      h("div", "routing-selectors", mode, agent), intro, config],
    actions: [save],
    watch: next => [next.projectId, next.triageSettings?.revision, next.triageSettings?.inherited, next.triageOptions],
    onSubmit(data) {
      const values = { revision: settings.revision, mode: data.get("mode") }
      if (!workspace && values.mode === "inherit") return { ...command("tickets/triage-settings", values), success:"已跟随工作空间分配设置" }
      if (values.mode !== "off") {
        const bot = agents.find(a => a.id === data.get("botId"))
        if (!bot) throw new Error("请选择用于分析工单的智能体。")
        const targets = choices.values()
        if (!targets.length) throw new Error("请勾选至少一个可分配对象。")
        Object.assign(values, { botId: bot.id, botRevision: bot.revision, instructions: data.get("instructions").trim(),
          labelOptions: labels.values(), autoPriority: priority.checked, targets })
        if (!settings.inherited && !settings.problem && values.mode === settings.mode && values.botId === settings.botId &&
          values.botRevision === settings.botRevision && values.instructions === settings.instructions &&
          values.autoPriority === !!settings.autoPriority &&
          JSON.stringify(values.labelOptions) === JSON.stringify(settings.labelOptions ?? []) &&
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
  const { mode, botName, problem, inherited } = ctx.board.triageSettings
  const edit = button(["分配助手", (inherited || mode !== "off") && h("span", "routing-mode", problem ? "需检查" : inherited ? "跟随工作空间" : modes[mode])],
    "triage", () => routingSettings(ctx), "light", "triage-settings")
  edit.title = problem || botName || "按工单内容建议负责人、智能体或工作流"
  return edit
}
