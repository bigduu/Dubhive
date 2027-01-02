import { button, h, tool } from "./ui.js"
import { bindCommandForm, formError, message } from "./form-kit.js"

function dialogForm(config, cancel) {
  const { eyebrow, title, fields, drawer, actions, onSubmit, cancelLabel, expand } = config
  const fail = formError()
  const fieldset = h("fieldset", "",
    h("header", "dialog-head", h("div", "", eyebrow && h("div", "eyebrow", eyebrow),
      h("h2", { id: "modal-title" }, title)), expand, tool("关闭", "cross", cancel)),
    h("div", "dialog-body", ...fields),
    h("footer", { className: "dialog-foot", hidden: !actions?.length }, fail,
      h("div", "actions", !drawer && onSubmit && button(cancelLabel ?? "取消", null, cancel), actions)))
  return { form:h("form", {}, fieldset), fieldset, fail }
}

export function createDialogs(modal, { context, mutate, blocked, saving }) {
  let current = null

  function closeModal() {
    if (saving()) return
    current?.dispose?.()
    current = null
    modal.close()
    modal.replaceChildren()
  }

  function cancelDialog() {
    if (!saving()) (current?.onCancel ?? closeModal)()
  }
  modal.oncancel = event => { event.preventDefault(); cancelDialog() }

  function dialog(config) {
    if (saving() || blocked()) return
    const { board } = context()
    if (!board?.user || (config.authorized && !config.authorized(board))) return
    const { watch, drawer, wide, className, onSubmit, init } = config
    const { form, fieldset, fail } = dialogForm(config, cancelDialog)
    // Bind to the opening page. A destination chosen inside a form stays local
    // to that form and never changes which page can submit it.
    const { id } = board.user
    const { projectId, scope } = board
    const owns = next => next?.user?.id === id && next.projectId === projectId && next.scope === scope &&
      (!config.authorized || config.authorized(next))
    const entry = { ...config, key:watch && JSON.stringify(watch(board)), owns, fieldset, fail }
    current?.dispose?.()
    current = entry
    modal.className = [drawer ? "drawer" : wide ? "wide" : "", className].filter(Boolean).join(" ")
    modal.replaceChildren(form)
    bindCommandForm(form, { fields:fieldset, fail, onSubmit, mutate,
      blocked: () => saving() || !modal.open || current !== entry || entry.stale || !owns(context().board) })
    init?.(form)
    if (current !== entry) return
    if (!modal.open) modal.showModal()
    modal.scrollTop = 0
    const first = drawer ? ".dialog-head button" : '[role=combobox], input:not([type="checkbox"],[type="hidden"]), textarea, select:not([hidden])'
    form.querySelector(first)?.focus({ preventScroll:true })
  }

  function watchDialog() {
    if (!current) return
    const next = context()
    if (!current.owns(next.board)) return closeModal()
    if (!current.watch || current.stale) return
    if (JSON.stringify(current.watch(next.board)) === current.key) return current.sync?.(next, current.fieldset)
    if (current.live) return current.live(next)
    current.stale = true
    for (const control of modal.querySelectorAll('[type="submit"], select, input[type=checkbox]')) control.disabled = true
    message(current.fail, "这项内容已更新。请保留需要的草稿，关闭后重新打开再操作。")
  }

  return { dialog, closeModal, watchDialog, get current() { return current } }
}
