// Project names can repeat. Make destinations unambiguous before publishing.
export function projectLabel(project, projects) {
  return projects.some(p => p.id !== project.id && p.name === project.name)
    ? project.name + " · " + project.id.slice(0,8) : project.name
}

// Only text nodes receive values from the server.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  if (typeof props === "string") el.className = props
  else for (const [key, value] of Object.entries(props)) {
    if (value == null) continue
    if (key.includes("-") || key === "role") el.setAttribute(key, String(value))
    else el[key] = value
  }
  el.append(...children.flat(Infinity).filter(item => item != null && item !== false))
  return el
}

const paths = {
  git: "M6 3v12m12-6a9 9 0 0 1-9 9m0 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm12-12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  skill: "M12 3l2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6ZM19 2v4m-2-2h4",
  terminal: "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM6 9l3 3-3 3m6 0h5",
  bell: "M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 20q2 3 4 0",
  tag: "M3 4h10l8 8-9 9-9-9ZM8 8h.1",
  star: "m12 3 3 6 6 .8-4.4 4.4 1.1 6.3-5.7-3-5.7 3 1.1-6.3L3 9.8 9 9Z",
  levels: "M5 19v-4m7 4V9m7 10V4",
  stack: "m3 7 9-5 9 5-9 5ZM3 12l9 5 9-5M3 17l9 5 9-5",
  up: "M12 20V4m-6 6 6-6 6 6",
  down: "M12 4v16m-6-6 6 6 6-6",
  sort: "M8 20V4m-4 4 4-4 4 4m4-4v16m-4-4 4 4 4-4",
  trash: "M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15",
  triage: "M3 6h8m-8 6h6m-6 6h8M14 9l3-3 3 3M17 6v12m-3-3 3 3 3-3",
  pause: "M7 5h3v14H7zM14 5h3v14h-3z",
  play: "M6 4l13 8-13 8z",
  stop: "M6 6h12v12H6z",
  chat: "M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-6 3v-3a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM8 9h8m-8 4h5",
  more: "M4 12h.8M11.6 12h.8M19.2 12h.8",
  expand: "M14 4h6v6m0-6L4 20m0-6v6h6",
  briefcase: "M4 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M2 12q10 4 20 0M12 13v2",
  portfolio: "M3 6q0-2 2-2h4l2 3h8q2 0 2 2v9q0 2-2 2H5q-2 0-2-2ZM8 15v-2m4 3v-6m4 5v-3",
  new: "M11 5H6q-2 0-2 2v11q0 2 2 2h11q2 0 2-2v-5M10 11l8-8 3 3-8 8-4 1Z",
  tasks: "M9 5H7q-2 0-2 2v12q0 2 2 2h10q2 0 2-2V7q0-2-2-2h-2M9 3h6v4H9zM9 13l2 2 4-4",
  doc: "M13 3H6q-1 0-1 2v14q0 2 2 2h10q2 0 2-2V9Zm0 0v6h6M9 13h6m-6 3h4",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  moon: "M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z",
  display: "M7 3h10q4 0 4 4v10q0 4-4 4H7q-4 0-4-4V7q0-4 4-4M3 9h18M3 15h18",
  swimlane: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 12h18M9 4v8m6 0v8",
  history: "M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v5l3 2",
  help: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 4 3q-1 .4-1 2m0 3v.1",
  workflow: "M3 3h7v7H3zM14 14h7v7h-7zM6.5 10v4q0 3.5 3.5 3.5h4",
  timeline: "M3 4h10v3H3zm5 6h10v3H8zm5 6h8v3h-8z",
  folder: "M3 7V5a1 1 0 011-1h5l2.5 3H20a1 1 0 011 1v10a2 2 0 01-2 2H5a2 2 0 01-2-2V7Zm0 2h18",
  inbox: "M8 14H3l3-10h12l3 10h-5l-2 3h-4Zm-5 0v5a1 1 0 001 1h16a1 1 0 001-1v-5",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  calendar: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2M8 3v4m8-4v4M3 10h18",
  cube: "m12 2 9 5v10l-9 5-9-5V7Zm0 10L3 7m9 5 9-5m-9 5v10M7.5 4.5l9 5",
  command: "M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3H9",
  settings: "M4 7h5m4 0h7M4 17h10m4 0h2M9 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m5 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  panel: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2m4 0v16",
  filter: "M3 6h18M6 12h12M9 18h6",
  chevron: "m6 9 6 6 6-6",
  dashboard: "M3 4h10v7H3zm14 0h4v7h-4zM3 15h5v5H3zm9 0h9v5h-9z",
  plus: "M12 5v14M5 12h14",
  cross: "m6 6 12 12M18 6 6 18",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  right: "m9 6 6 6-6 6",
  check: "m4 12 5 5L20 6",
  accept: "M21 12a9 9 0 1 1-5-8M8 12l3 3 10-10",
  refresh: "M20 10a8 8 0 1 0-.5 6M20 4v6h-6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  group: "M3 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M17 4a3.5 3.5 0 0 1 0 7m1 3q4 1 3 6",
  person: "M4 20v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  projects: "M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z",
  board: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M9 4v16m6-16v16",
  list: "M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11",
  device: "M5 4h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M12 17v3m-4 0h8",
  bot: "M12 3v4M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2M9 12v3m6-3v3M1 12v3m22-3v3",
  book: "M12 6c-4-3-7-2-10-2v15c3 0 6-1 10 2 4-3 7-2 10-2V4c-3 0-6-1-10 2Zm0 0v15",
  target: "M20 12a8 8 0 1 1-8-8m4 8a4 4 0 1 1-4-4m0 4 9-9m-4 0v4h4",
  flag: "M5 21V4q4-2 8 0t7 0v10q-3 2-7 0t-8 0",
  lock: "M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2Zm1 0V7a5 5 0 0 1 10 0v3m-5 4v3",
  exit: "M10 4H5q-2 0-2 2v12q0 2 2 2h5m5-13 5 5-5 5m-7-5h12",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  edit: "M4 15 16 3l5 5L9 20l-6 1ZM13 6l5 5",
  back: "m9 5-6 6 6 6M4 11h10q7 0 7 8",
  send: "M3 10 21 3l-7 18-4-8-7-3Zm7 3L21 3",
  copy: "M8 8h12v13H8Zm-4 8V3h12",
  download: "M12 3v12m-5-5 5 5 5-5M3 15v4q0 2 2 2h14q2 0 2-2v-4",
  warning: "M12 3 2 20h20ZM12 9v4m0 3v.3",
  hex: "M12 2 21 7v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10",
  menu: "M3 6h18M3 12h18M3 18h18",
}

export function icon(key) {
  const svg = tag => document.createElementNS("http://www.w3.org/2000/svg", tag)
  const root = svg("svg")
  const symbol = ["logo", "hive"].includes(key)
  root.setAttribute("class", symbol ? key : "icon")
  root.setAttribute("aria-hidden", "true")
  if (symbol) {
    const use = svg("use")
    use.setAttribute("href", "#" + key)
    root.append(use)
  } else {
    root.setAttribute("viewBox", "0 0 24 24")
    const path = svg("path")
    path.setAttribute("d", paths[key])
    root.append(path)
  }
  return root
}

export function button(text, glyph, onclick, style = "light", id) {
  return h("button", { type: "button", className: style, id, onclick }, glyph && icon(glyph), text)
}
export function tool(label, glyph, onclick, id) {
  const el = button(null, glyph, onclick, "tool", id)
  el.title = label
  el.setAttribute("aria-label", label)
  return el
}
export const submit = (text, glyph, value = "", style = "primary") =>
  h("button", { type: "submit", className: style, value }, glyph && icon(glyph), text)

export function field(label, name, options = {}) {
  const { rows, optional, ...attrs } = options
  const input = h(rows ? "textarea" : "input", { name, rows, required: !optional, ...attrs })
  return h("label", "field", h("span", "", label, optional && h("small", "", "选填")), input)
}
export function select(label, name, options, value, required = true) {
  const box = h("select", { name, required },
    options.map(([id, text]) => new Option(text, id, false, id === value)))
  return h("label", "field", label, box)
}
export function choice(name, value, checked, label, detail) {
  return h("label", "choice", h("input", { type: "checkbox", name, value, checked }),
    h("span", "", label, detail && h("small", "", detail)))
}
export function block(title, description, ...actions) {
  return h("div", "section-head", h("div", "", h("h2", "", title), description && h("p", "hint", description)),
    actions.length && actions.some(Boolean) ? h("div", "actions", ...actions) : null)
}
export function empty(glyph, title, note, ...actions) {
  return h("div", "empty", h("div", "glyph", icon(glyph)), h("h3", "", title),
    note && h("p", "hint", note), ...actions)
}
export function listRow(glyph, title, description, ...actions) {
  return h("div", "list-row", glyph && h("div", "glyph", icon(glyph)),
    h("div", "grow", h("h3", "", title), description && h("div", "hint", description)), ...actions)
}
export function portrait(item) {
  return item.avatar?.startsWith("data:image/webp;base64,")
    ? h("img", {className:"avatar-photo",src:item.avatar,alt:""})
    : item.avatar || Array.from(item.name.trim())[0]?.toUpperCase() || icon("bot")
}

export function avatar(item, className = "") {
  return h("span", { className: "avatar " + className, "aria-hidden": true },
    portrait(item))
}
export const badge = (text, color = "") => h("span", "badge " + color, text)
// A device can be one of several execution profiles on the same machine.
function transportOf(source) {
  if (source.gitTransport) return source.gitTransport
  if (source.git) return source.git.transport ?? "local"
  return ["write", "read", "test"].includes(source.mode) ? "local" : null
}
export const gitTransportName = source => transportOf(source) === "ssh" ? "Git · SSH" : "Git · 本机"
export function executionLocation(source, previousMachine) {
  if (!source) return null
  const { machine } = source
  const transport = transportOf(source)
  if (!machine && !transport) return null
  const changed = machine && previousMachine && machine !== previousMachine
  return h("span", { className: "execution-location", "data-machine": machine, "data-git-transport": transport },
    changed && h("span", { className: "machine-switch", title: "从 " + previousMachine + " 交接到 " + machine }, icon("arrow"), "跨机"),
    machine && h("span", "machine-name", icon("device"), machine),
    transport && h("span", "git-transport", gitTransportName(source)))
}
export const hint = text => h("p", "hint", text)
export const warning = text => h("div", "warning", icon("warning"), h("span", "", text))
export const stamp = value => value && new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(value))

export function filterBox(placeholder, parent) {
  const input = h("input", { type: "search", placeholder, "aria-label": placeholder })
  const noMatch = h("p", { className: "no-match", hidden: true }, "没有匹配的结果")
  input.oninput = () => {
    const term = input.value.trim().toLocaleLowerCase()
    for (const row of parent.children) row.hidden = !row.textContent.toLocaleLowerCase().includes(term)
    noMatch.hidden = [...parent.children].some(row => !row.hidden)
  }
  return [h("label", "search", icon("search"), input), parent, noMatch]
}
