import { button, h, hint, icon, tool } from "./ui.js"

const incomplete = item => !item.label.trim() || !item.prompt.trim()

export function agentStarters(initial, change) {
  const list = h("div", "starter-list")
  const field = h("div", "studio-property",
    h("span", "", "对话开场建议", h("small", "", "新对话中显示，点击后填入输入框")), list)
  let entries
  function restore(items) {
    entries = (items ?? []).map(item => ({...item}))
    draw(entries.findIndex(incomplete))
  }
  function add() {
    entries.push({label:"", prompt:""})
    draw(entries.length - 1)
    change()
  }
  function draw(active = -1) {
    list.replaceChildren()
    if (!entries.length) {
      list.append(h("div", "row starter-default", icon("chat"),
        h("span", "hint grow", "正在使用 3 条内置建议"), button("自定义", "plus", add)))
      return
    }
    const addMore = button("添加建议", "plus", add, "quiet")
    const edits = []
    const blocked = entries.some(incomplete)
    entries.forEach((item, i) => {
      const n = i + 1
      if (active !== i) {
        const edit = tool("编辑建议 " + n, "edit", () => draw(i))
        edits.push(edit)
        edit.disabled = blocked
        list.append(h("div", "row starter-summary",
          h("div", "grow", h("div", "truncate", item.label), h("div", "hint truncate", item.prompt)), edit))
        return
      }
      const label = h("input", {"aria-label":"建议名称 " + n, placeholder:"例如，复核发版清单",
        required:true, maxLength:80, value:item.label})
      const prompt = h("textarea", {"aria-label":"建议内容 " + n, placeholder:"点击这条建议时填入的完整消息",
        rows:3, required:true, maxLength:4000, value:item.prompt})
      const done = button("完成", null, () => draw())
      const remove = tool("删除建议 " + n, "trash", () => {
        entries.splice(i, 1)
        draw()
        change()
      })
      function validate() {
        label.setCustomValidity(label.value.trim() ? "" : "请填写建议名称")
        prompt.setCustomValidity(prompt.value.trim() ? "" : "请填写建议内容")
        done.disabled = addMore.disabled = incomplete(item)
        for (const edit of edits) edit.disabled = done.disabled
      }
      label.oninput = prompt.oninput = () => {
        entries[i] = {label:label.value, prompt:prompt.value}
        item = entries[i]
        validate()
        change()
      }
      validate()
      list.append(h("div", "starter-fields", label, prompt,
        h("div", "row", remove, h("span", "grow"), done)))
      if (list.isConnected) label.focus()
    })
    list.append(h("div", "row", entries.length < 3 && addMore, h("span", "grow"), hint(entries.length + " / 3")))
  }
  restore(initial)
  return {field, restore, get value() { return entries.length ? [...entries] : undefined }}
}
