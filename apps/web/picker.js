import { chooseOption, moveOption, placeMenu } from "./menu-kit.js"
import { button, filterBox, h, icon, select } from "./ui.js"

let sequence = 0

// Keep one source of truth for FormData and programmatic edits. The visible
// button never opens the OS picker, even in a narrow embedded browser.
export function picker(label, name, options, value = "", searchable = false) {
  const id = "triage-picker-" + ++sequence
  const control = select(label, name, options, value, false).lastChild
  control.hidden = true
  const caption = h("span", "truncate")
  const trigger = button([caption, icon("chevron")], null, () => menu ? close() : open(), "triage-picker-trigger")
  trigger.id = id
  trigger.setAttribute("role", "combobox")
  trigger.setAttribute("aria-controls", id + "-list")
  trigger.setAttribute("aria-expanded", "false")
  const field = h("div", "field triage-picker", h("label", { htmlFor: id }, label), trigger, control)
  let menu, listeners, focusTarget, current

  function sync() {
    caption.textContent = control.selectedOptions[0]?.label ?? ""
    trigger.disabled = control.disabled || !control.options.length
    close()
  }
  new MutationObserver(sync).observe(control, { attributes: true, childList: true, subtree: true })
  control.addEventListener("change", sync)
  sync()

  function close(restore = false) {
    if (!menu) return
    listeners.abort()
    menu.remove()
    focusTarget = null
    menu = current = null
    trigger.setAttribute("aria-expanded", "false")
    trigger.removeAttribute("aria-activedescendant")
    if (restore) trigger.focus({ preventScroll: true })
  }

  function choose(option) {
    close(true)
    chooseOption(control, option)
  }

  function align() {
    const rect = trigger.getBoundingClientRect()
    if (rect.bottom <= 0 || rect.top >= innerHeight || !rect.width) return close()
    menu.style.width = Math.min(innerWidth - 16, Math.max(200, rect.width)) + "px"
    placeMenu(menu, rect, 320)
  }

  function highlight(row, reveal = true) {
    current?.classList.remove("current")
    current = row
    if (!row) return focusTarget.removeAttribute("aria-activedescendant")
    row.classList.add("current")
    focusTarget.setAttribute("aria-activedescendant", row.id)
    if (reveal) row.scrollIntoView({ block: "nearest" })
  }

  function open() {
    if (trigger.matches(":disabled") || menu || !trigger.getClientRects().length) return
    listeners = new AbortController()
    const list = h("div", { className: "triage-picker-options", role: "listbox",
      id: id + "-list", "aria-label": label })
    for (const option of control.options) {
      if (option.hidden || option.disabled) continue
      list.append(h("div", { role: "option", id: id + "-" + option.index,
        "aria-selected": option.selected, onpointermove: e => highlight(e.currentTarget, false),
        onmousedown: e => e.preventDefault(), onclick: () => choose(option) },
        h("span", "truncate", option.label), option.selected && icon("check")))
    }
    menu = h("div", "triage-picker-menu", searchable ? filterBox("搜索" + label, list) : list)
    const search = menu.querySelector("input")
    focusTarget = search ?? trigger
    if (search) {
      search.setAttribute("aria-controls", list.id)
      search.addEventListener("input", () => {
        align()
        if (menu) highlight(list.querySelector('[role=option]:not([hidden])'))
      })
    }
    // The menu stays a descendant of its dialog but paints in the top layer.
    menu.popover = "manual"
    trigger.after(menu)
    menu.showPopover?.()
    trigger.setAttribute("aria-expanded", "true")
    focusTarget.focus({ preventScroll: true })
    align()
    if (!menu) return
    highlight(list.querySelector('[aria-selected="true"]') ?? list.firstChild)

    const config = { signal: listeners.signal, capture: true }
    const outside = e => { if (!field.contains(e.target)) close() }
    document.addEventListener("pointerdown", outside, config)
    document.addEventListener("focusin", outside, config)
    window.addEventListener("scroll", e => { if (!menu.contains(e.target)) align() }, config)
    window.addEventListener("resize", align, config)
    window.addEventListener("blur", () => close(), { signal: listeners.signal })
    const observer = new MutationObserver(() => {
      if (!trigger.isConnected || !trigger.getClientRects().length || trigger.matches(":disabled")) close()
    })
    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["open", "hidden", "disabled"] })
    listeners.signal.addEventListener("abort", () => observer.disconnect())
  }

  field.onkeydown = event => {
    if (event.isComposing || event.ctrlKey || event.metaKey) return
    const key = event.key
    if (key === "Tab") return close(true)
    event.stopPropagation()
    if (!menu) {
      if (["ArrowDown", "ArrowUp"].includes(key)) {
        event.preventDefault()
        open()
      }
      return
    }
    if (key === "Escape") {
      event.preventDefault()
      close(true)
    } else if (key === "Enter" || (key === " " && focusTarget === trigger)) {
      event.preventDefault()
      current?.click()
    } else if (["ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown"].includes(key)) {
      const rows = [...menu.querySelectorAll('[role=option]:not([hidden])')]
      const next = moveOption(key, rows, current, focusTarget !== trigger)
      if (!next) return
      event.preventDefault()
      highlight(next)
    }
  }
  return field
}
