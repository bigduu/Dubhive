import { h } from "./ui.js"

// A single pop-up can be open at a time. Its parent anchors it to the triggering button.
let current
export function dismiss() {
  if (!current) return
  current.lastChild.hidden = true
  current.firstChild.setAttribute("aria-expanded", "false")
  current = null
}
document.addEventListener("pointerdown", event => {
  if (!current?.contains(event.target)) dismiss()
})
document.addEventListener("focusin", event => {
  if (!current?.contains(event.target)) dismiss()
})
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || !current) return
  current.firstChild.focus()
  dismiss()
  event.stopImmediatePropagation()
})
export function popup(trigger, body, side = "") {
  const wrap = h("div", "popup " + side, trigger, body)
  body.classList.add("pop-body")
  body.hidden = true
  trigger.setAttribute("aria-expanded", "false")
  trigger.onclick = () => {
    const wasOpen = current === wrap
    dismiss()
    if (wasOpen) return
    current = wrap
    body.hidden = false
    trigger.setAttribute("aria-expanded", "true")
    body.querySelector("input,select,button")?.focus()
  }
  return wrap
}
