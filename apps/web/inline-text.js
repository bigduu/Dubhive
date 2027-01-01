import { button, h } from "./ui.js"

// The caller owns authorization, scope and the expected revision. Keep drafts
// in the current DOM only, so navigating to another scope can't reuse them.
export function inlineText(ctx, { key, id, label, value, heading, empty, placeholder, maxLength, className, saveValue }) {
  const title = !!heading
  const box = h("div", className)
  const text = value || empty
  const trigger = saveValue && button(text, null, edit, "inline-trigger", id)
  if (trigger) trigger.title = "编辑" + label
  const read = h(heading || "p", title ? "" : value ? "prose" : "hint", trigger || text)
  box.append(read)
  function edit() {
    if (ctx.busyEditing()) return ctx.toast("请先保存或取消当前编辑。")
    const input = h(title ? "input" : "textarea", { name: key, value, "aria-label": label,
      maxLength, placeholder: placeholder || label, rows: title ? null : 4 })
    const notice = h("small", "", title ? "回车保存" : "⌘ / Ctrl + Enter 保存")
    const cancel = button("取消", null, close, "quiet")
    const save = button("保存", null, commit, "primary")
    const editor = h("fieldset", { "data-project-editing": key }, input,
      h("div", "row", notice, cancel, save))
    function close() {
      if (editor.disabled) return
      box.replaceChildren(read)
      trigger.focus({ preventScroll: true })
      ctx.refresh()
    }
    async function commit() {
      if (editor.disabled) return
      const next = input.value.trim()
      if (next === value) return close()
      if (title && !next) {
        input.setCustomValidity("请填写" + label + "。")
        input.reportValidity()
        return
      }
      editor.disabled = true
      const saved = await saveValue(next, () => { delete editor.dataset.projectEditing })
      if (!editor.isConnected) return
      if (saved) {
        // A successful write can still be followed by a failed board refresh.
        box.replaceChildren(read)
        ctx.toast("已提交，正在重新加载。")
        ctx.refresh(true)
      } else {
        editor.disabled = false
        notice.textContent = "未保存，请先复制需要保留的文字。"
        notice.setAttribute("role", "alert")
        cancel.textContent = "取消并刷新"
        input.focus()
      }
    }
    input.oninput = () => input.setCustomValidity("")
    editor.onkeydown = event => {
      if (event.isComposing) return
      if (event.key === "Escape") { event.preventDefault(); close() }
      if (event.target === input && event.key === "Enter" && (title || event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        commit()
      }
    }
    box.replaceChildren(editor)
    input.focus()
    if (title) input.select()
  }
  return box
}
