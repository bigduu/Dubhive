// Position an open, fixed menu. Each control still determines its own width.
export function placeMenu(menu, anchor, maxHeight, end = false) {
  const gap = 4, edge = 8
  const above = anchor.top - gap - edge
  const below = innerHeight - anchor.bottom - gap - edge
  menu.style.maxHeight = Math.min(maxHeight, Math.max(above, below)) + "px"
  const height = menu.offsetHeight
  const up = height > below && above > below
  const left = end ? anchor.right - menu.offsetWidth : anchor.left
  menu.style.top = (up ? anchor.top - height - gap : anchor.bottom + gap) + "px"
  menu.style.left = Math.max(edge, Math.min(left, innerWidth - menu.offsetWidth - edge)) + "px"
}

// Callers pass only visible, enabled rows. Keep Home/End for text editing in a search box.
export function moveOption(key, rows, current, searching = false) {
  const index = rows.indexOf(current)
  const jumps = { ArrowUp: index - 1, ArrowDown: index + 1, PageUp: index - 8, PageDown: index + 8 }
  if (!searching) {
    jumps.Home = 0
    jumps.End = rows.length - 1
  }
  if (Object.hasOwn(jumps, key)) return rows[Math.max(0, Math.min(jumps[key], rows.length - 1))]
}

// Preserve the select as the form value and emit the same events as a native selection.
export function chooseOption(select, option) {
  if (select.matches(":disabled") || !select.contains(option) || option.matches(":disabled") || option.selected) return
  select.selectedIndex = option.index
  select.dispatchEvent(new Event("input", { bubbles: true, composed: true }))
  select.dispatchEvent(new Event("change", { bubbles: true }))
}
