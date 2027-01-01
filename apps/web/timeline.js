import { h, hint } from "./ui.js"

const day = 86400000
const label = (ms, includeYear = false) => new Date(ms).toISOString().slice(includeYear ? 0 : 5, 10).replaceAll("-", "/")

// Project deadlines are calendar days. Plot both endpoints inclusively, including
// across a month boundary or a daylight-saving change.
export function schedule(items, profiles, today) {
  const scheduled = [], unscheduled = []
  let min = Infinity, max = -Infinity
  for (const item of items) {
    const { startDate, targetDate, status } = profiles[item.id]
    if (!startDate && !targetDate) {
      unscheduled.push(item)
      continue
    }
    const start = Date.parse(startDate || targetDate)
    const end = Date.parse(targetDate || startDate)
    min = Math.min(min, start)
    max = Math.max(max, end)
    const crossYear = new Date(start).getUTCFullYear() !== new Date(end).getUTCFullYear()
    const range = label(start, crossYear) + (start !== end ? " – " + label(end, crossYear) : "")
    scheduled.push({ item, start, end, status, range })
  }
  const from = scheduled.length ? min - day : today
  const span = Math.max(7 * day, max - from + 2 * day)
  return { scheduled: scheduled.sort((a, b) => a.start - b.start), unscheduled,
    from, span, position: value => 100 * (value - from) / span }
}

export function timeline(items, profiles, activate, mark) {
  const now = new Date()
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const { scheduled, unscheduled, from, span, position } = schedule(items, profiles, today)
  const order = new Map(items.map((item,i)=>[item.id,i]))
  scheduled.sort((a,b)=>order.get(a.item.id)-order.get(b.item.id))
  const offset = position(today + day / 2)
  const line = () => offset >= 0 && offset < 100 && h("i", { className: "now", style: "left:" + offset + "%" })
  const ticks = Array.from({ length: 7 }, (_, i) => {
    const date = from + span * i / 7
    return h("span", "", span < 365 * day ? label(date) : new Date(date).toISOString().slice(0, 7))
  })
  const row = (item, track) => h("button", { type: "button", className: "time-row", onclick: () => activate(item.id) },
    h("span", "project-name", mark(item), h("strong", "truncate", item.name)), track)
  return h("div", "time-frame", h("div", "time-grid",
    scheduled.length > 0 && h("div", "time-row time-heading",
      h("span", "", new Date(from).getUTCFullYear() + " · 项目排期"), h("div", "ticks", ticks, line())),
    scheduled.map(({ item, status, start, end, range }) => {
      const bar = h("span", { className: "time-bar " + status, title: item.name + " · " + range,
        style: "left:" + position(start) + "%;width:" + (position(end + day) - position(start)) + "%" }, range)
      return row(item, h("div", "track", bar, line()))
    }),
    unscheduled.map(item => row(item, hint("未设置日期")))))
}
