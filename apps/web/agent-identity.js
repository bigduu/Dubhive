import { button, h, hint } from "./ui.js"
import { agentPortrait } from "./agent-portrait.js"
import { agentStarters } from "./agent-starters.js"
import { duplicate, hasIdentity, textOf } from "./agent-form.js"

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
    use.textContent = choice && Object.values(textOf(read())).some(Boolean) ? "替换文字" : "套用"
    note.textContent = choice ? (choice.description || choice.name) + " 仅替换名称、简介和指令。" : ""
  }
  list.onchange()
  return h("div", "studio-templates", h("div", "row", list, use), note)
}

export function identity(board, bot, initial, draft) {
  const name = h("input", { name: "name", "aria-label":"名称", value: initial.name, maxLength: 120, required: true,
    placeholder: "例如，前端审查员", autocomplete: "off" })
  const description = h("textarea", { rows: 2, name: "description", value: initial.description,
    placeholder: "向团队介绍它擅长的工作", maxLength: 500 })
  const instructions = h("textarea", { name: "instructions", rows: 6, maxLength: 4000, required: true,
    value: initial.instructions, placeholder: "写明职责、工作范围、检查方法和交付要求。每次派工都会附上这份指令。" })
  const starters = agentStarters(initial.starters, update)
  const read = () => ({ starters:starters.value, avatar:portrait.value, name: name.value, description: description.value, instructions: instructions.value })
  const counter = h("small")
  const length = h("small")
  const portrait = agentPortrait(name, initial.avatar, update)
  const status = draft.status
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
    draft.write(hasIdentity(text) ? text : null)
  }
  function apply(text, store = true) {
    if ("starters" in text) starters.restore(text.starters)
    if ("avatar" in text) portrait.restore(text.avatar)
    name.value = text.name
    description.value = text.description
    instructions.value = text.instructions
    update(store)
  }
  for (const input of [name, instructions, description]) input.oninput = () => update()
  update(false)
  restore = draft.restore(value => apply(value, false))
  return {
    read, status, restore, apply,
    identity: h("div", "studio-card",
      h("div", "studio-property", h("span", "", "名称", h("small", "", "必填")), h("span", "studio-name", portrait.picker, name)),
      conflict,
      h("label", "studio-property", h("span", "", "简介", h("small", "", "用于展示，不加入任务指令")),
        h("span", "studio-text", description, counter)), starters.field),
    behavior: h("div", "studio-card", h("label", "studio-instructions",
      h("span", "row", h("strong", "grow", "工作指令"), length), instructions)),
    templates: templatePicker(board, bot, read, apply),
  }
}
