// Preserve the original select, including its label, validation, focus, and form value.
// The native picker handles layout and accessibility where available.
const desktop = matchMedia("(min-width: 760px) and (hover: hover) and (pointer: fine) and (forced-colors: none)")
const native = !!HTMLSelectElement.prototype.showPicker && CSS.supports("appearance: base-select") &&
  CSS.supports("selector(select::picker(select))") && CSS.supports("selector(select:open)")
const root = document.documentElement
let active

function configure() {
  active?.close()
  delete root.dataset.picker
  if (desktop.matches && (native || HTMLElement.prototype.showPopover)) {
    root.dataset.picker = native ? "native" : "fallback"
  }
}
configure()
desktop.addEventListener("change", configure)

function eligible(el) {
  return root.dataset.picker && el instanceof HTMLSelectElement && el.size <= 1 &&
    !el.multiple && el.matches(":enabled") && el.options.length
}

document.addEventListener("keydown", event => {
  if (event.isComposing || event.defaultPrevented || !root.dataset.picker) return
  const { key, target } = event
  if (native && key === "Escape" && target.closest?.("select:open")) {
    // Let Escape close the picker first, without closing the containing popup.
    event.stopPropagation()
    return
  }
  if (!eligible(target) || event.ctrlKey || event.metaKey) return
  if (active) return active.keydown(event)
  const open = key === "Enter" || (!native && [" ", "ArrowUp", "ArrowDown", "F4"].includes(key))
  if (!open || (native && target.matches(":open"))) return
  event.preventDefault()
  if (native) target.showPicker()
  else showMenu(target)
}, true)

if (!native) {
  // Delegation also covers controls created after a dialog or table refresh.
  document.addEventListener("mousedown", event => {
    if (event.button === 0 && eligible(event.target)) event.preventDefault()
  }, true)
  document.addEventListener("click", event => {
    if (!eligible(event.target) || event.defaultPrevented) return
    event.preventDefault()
    if (active) active.close()
    else showMenu(event.target)
  }, true)
}

function showMenu(select) {
  select.focus({ preventScroll: true })
  const menu = document.createElement("div")
  menu.id = "select-options"
  menu.popover = "manual"
  menu.setAttribute("role", "listbox")
  const label = select.labels[0]?.firstChild?.textContent
  menu.setAttribute("aria-label", select.getAttribute("aria-label") || label || "可选项")
  const options = [...select.options].filter(option => !option.closest("[hidden]"))
  const rows = options.map(option => {
    const row = document.createElement("div")
    row.textContent = option.label
    row.className = "select-option"
    row.id = "select-option-" + option.index
    row.setAttribute("role", "option")
    row.setAttribute("aria-selected", option.selected)
    const disabled = option.matches(":disabled")
    row.setAttribute("aria-disabled", disabled)
    if (!disabled) {
      row.onpointermove = () => highlight(row)
      row.onclick = () => commit(option)
    }
    menu.append(row)
    return row
  })
  const enabled = rows.filter(row => row.getAttribute("aria-disabled") === "false")
  if (!enabled.length) return

  // Use the top layer to escape overflow containers. Stay inside the owner's
  // DOM so popup outside-click handling and modal inertness still work.
  const { width, left, top, bottom } = select.getBoundingClientRect()
  const above = top - 12
  const below = innerHeight - bottom - 12
  menu.style.minWidth = Math.min(width, innerWidth - 16) + "px"
  menu.style.maxWidth = Math.min(Math.max(width, 448), innerWidth - 16) + "px"
  menu.style.maxHeight = Math.min(340, Math.max(above, below)) + "px"
  const owner = select.closest(".pop-body, dialog") ?? document.body
  owner.append(menu)
  menu.showPopover()
  const up = menu.offsetHeight > below && above > below
  menu.style.top = (up ? top - menu.offsetHeight - 4 : bottom + 4) + "px"
  menu.style.left = Math.max(8, Math.min(left, innerWidth - menu.offsetWidth - 8)) + "px"
  const previous = ["aria-expanded", "aria-controls", "aria-activedescendant"].map(key => [key, select.getAttribute(key)])
  select.setAttribute("aria-expanded", "true")
  select.setAttribute("aria-controls", menu.id)
  let current
  function highlight(row) {
    current?.classList.remove("current")
    current = row
    row.classList.add("current")
    select.setAttribute("aria-activedescendant", row.id)
  }
  function focus(row) {
    highlight(row)
    row.scrollIntoView({ block: "nearest" })
  }
  focus(enabled.find(row => row.getAttribute("aria-selected") === "true") ?? enabled[0])

  const listeners = new AbortController()
  const config = { signal: listeners.signal, capture: true }
  const observer = new MutationObserver(changes => {
    if (!eligible(select) || !menu.isConnected || !select.getClientRects().length ||
      changes.some(change => select.contains(change.target))) close()
  })
  observer.observe(document.body, { subtree: true, childList: true, characterData: true,
    attributeFilter: ["disabled", "hidden", "label", "value", "selected", "multiple", "size", "open"] })
  function close() {
    active = null
    observer.disconnect()
    listeners.abort()
    menu.remove()
    for (const [name, value] of previous) {
      if (value == null) select.removeAttribute(name)
      else select.setAttribute(name, value)
    }
  }
  function commit(option) {
    close()
    if (!eligible(select) || option.selected || !select.contains(option) || option.matches(":disabled")) return
    select.selectedIndex = option.index
    select.dispatchEvent(new Event("input", { bubbles: true, composed: true }))
    select.dispatchEvent(new Event("change", { bubbles: true }))
  }
  let prefix = ""
  let last = 0
  function keydown(event) {
    const key = event.key
    if (key === "Tab") return close()
    const index = enabled.indexOf(current)
    const jumps = { Home: 0, End: enabled.length - 1, ArrowUp: index - 1, ArrowDown: index + 1,
      PageUp: index - 8, PageDown: index + 8 }
    event.preventDefault()
    event.stopPropagation()
    if (key === "Escape") close()
    else if (key === "Enter" || key === " ") commit(options[rows.indexOf(current)])
    else if (Object.hasOwn(jumps, key)) focus(enabled[Math.max(0, Math.min(enabled.length - 1, jumps[key]))])
    else if (key.length === 1) {
      prefix = (event.timeStamp - last < 700 ? prefix : "") + key.toLocaleLowerCase()
      last = event.timeStamp
      const match = enabled.find(row => row.textContent.toLocaleLowerCase().startsWith(prefix))
      if (match) focus(match)
    }
  }
  active = { close, keydown }
  menu.onmousedown = event => event.preventDefault()
  document.addEventListener("pointerdown", e => {
    if (e.target !== select && !menu.contains(e.target)) close()
  }, config)
  window.addEventListener("scroll", e => { if (e.target !== menu) close() }, config)
  window.addEventListener("resize", close, config)
  window.addEventListener("blur", close, { signal: listeners.signal })
  select.addEventListener("blur", close, config)
  select.addEventListener("input", close, config)
}
