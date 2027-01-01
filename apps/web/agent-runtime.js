import { badge, button, choice, executionLocation, filterBox, h, hint, icon, select, warning } from "./ui.js"
import { authHint, harnessFor, harnessPicker, harnessState } from "./harnesses.js"

const active = board => board.devices.filter(d => !d.revoked && !d.botOnly)
const environment = d => [d.machine, d.workspace, d.git?.repository].filter(Boolean).join(" / ")
const online = device => device.online ? badge("在线", "green") : badge("离线排队", "amber")

export function studioSteps(current) {
  return h("ol", { className: "studio-steps", "aria-label": "创建进度" },
    ["运行环境", "配置", "完成"].map((label, index) => h("li", {
      className: index < current ? "passed" : "", "aria-current": current === index ? "step" : null,
    }, h("span", "", index < current ? icon("check") : String(index + 1)), label)))
}

// Selection is always an explicit device + harness pair, even across a live refresh.
export function chooseRuntime(ctx, options) {
  const { title, project, state, configure, connect, restore, editing, resume } = options
  const devices = active(ctx.board).sort((a, b) => Number(b.online) - Number(a.online))
  const list = h("div", "runtime-groups")
  const search = h("input", { id: "runtime-search", type: "search", placeholder: "搜索机器、设备、执行端或仓库",
    "aria-label": "搜索运行环境", value: state.search ?? "" })
  const status = h("span", { className: "runtime-selected", role: "status" })
  const next = button("下一步", null, () => configure(ctx, selection), "primary", "agent-continue")
  next.append(icon("right"))
  next.disabled = true
  let selection
  const drafts = resume ? ctx.board.bots.filter(bot=>!bot.deviceId && !bot.shared && bot.canEdit!==false)
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)) : []
  const connectButton = button(ctx.workspace ? "添加运行时" : "连接设备", "plus", () => connect(ctx), devices.length ? "light" : "primary", "agent-connect")
  const groups = devices.map(device => {
    const items = device.harnesses ?? [harnessFor(device)]
    const rows = items.map(item => {
      const usable = item.status === "ready"
      const [label, help] = harnessState(item)
      const input = h("input", { type: "radio", name: "runtime", disabled: !usable,
        value: device.id + ":" + (item.id ?? "default") })
      input.onchange = () => {
        state.deviceId = device.id
        state.harnessId = item.id
        selection = { deviceId: device.id, harnessId: item.id }
        status.textContent = item.name + " · " + device.name
        next.disabled = false
      }
      if (usable && device.id === state.deviceId && item.id === state.harnessId) {
        input.checked = true
        input.onchange()
      }
      const row = h("label", { className: "runtime-row", "data-runtime": item.id ?? "legacy" },
        h("span", "provider-icon", Array.from(item.name)[0]?.toUpperCase()),
        h("span", "grow", h("strong", "", item.name), item.version && h("code", "", item.version),
          item.id && item.id === device.defaultHarnessId && h("small", "", "设备默认"),
          h("span", "runtime-detail", usable
            ? [device.git ? "仅 Git 工作流" : "常规工单", item.supportsMcp && "支持 MCP"].filter(Boolean).join(" · ")
            : help)),
        !usable && h("span", "runtime-status", label), input)
      return { row, keywords: [device.name, environment(device), item.id, item.name].join(" ").toLowerCase() }
    })
    const group = h("details", {className:"runtime-group", open:!ctx.workspace || devices.length===1 || state.deviceId===device.id},
      h("summary","row", icon("device"),h("div", "grow", h("strong", "", device.name), hint(environment(device))),
        h("small","",items.filter(item=>item.status==="ready").length+" 个可用"),online(device),icon("chevron")),
      rows.map(r => r.row))
    list.append(group)
    return { group, rows }
  })
  const empty = h("div", "runtime-empty", icon(devices.length ? "search" : "device"),
    h("strong", "", devices.length ? "没有匹配的运行环境" : ctx.workspace ? "还没有可用的运行时" : "当前项目还没有可用的运行时"),
    hint(devices.length ? "试试设备名或执行端名称。" : ctx.workspace ?
      "在执行机器上运行 Client 连接命令，即可选择本机的执行端。也可以先保存草稿。" :
      "可以授权工作空间已有的运行时，或连接一台新设备。"),
    !devices.length && h("div","row", !ctx.workspace && button("工作空间运行时","device",()=>ctx.navigate("runtimes"),"light"),connectButton))
  search.oninput = () => {
    state.search = search.value
    const term = search.value.trim().toLowerCase()
    for (const { group, rows } of groups) {
      for (const { row, keywords } of rows) row.hidden = !keywords.includes(term)
      group.hidden = rows.every(item => item.row.hidden)
      if (term && !group.hidden) group.open = true
    }
    const unavailable = list.querySelector(".runtime-row[hidden] input:checked")
    if (unavailable) {
      unavailable.checked = false
      state.deviceId = selection = null
      status.textContent = ""
      next.disabled = true
    }
    empty.hidden = groups.some(({ group }) => !group.hidden)
  }
  search.oninput()
  search.onkeydown = event => {
    if (event.key !== "Enter" || event.isComposing) return
    event.preventDefault()
    const first = list.querySelector(".runtime-row:not([hidden]) input:enabled")
    if (first) { first.closest("details").open = true; first.focus() }
  }
  ctx.dialog({
    title, eyebrow: project, className: "agent-studio", expand: editing ? null : studioSteps(0),
    fields: [
      h("div", "studio-title", h("h2", "grow", "这个智能体在哪里运行？"), devices.length>0 && connectButton),
      hint(ctx.workspace ? "创建在工作空间，按需授权给项目。" : "创建在工作空间，并自动授权给当前项目。"),
      restore(ctx),
      !!drafts.length && h("section","studio-section",h("h3","","继续配置草稿 · "+drafts.length),
        h("div","studio-card runtime-drafts",drafts.map(bot=>button([
          h("span","grow truncate",bot.name), h("small","","继续配置"), icon("right")
        ],"bot",()=>resume(ctx,bot,selection),"row","resume-"+bot.id)))),
      devices.length ? h("label", "runtime-search", icon("search"), search) : null,
      list, empty,
    ],
    actions: [status, button(editing ? "暂不绑定" : "先创建草稿", null, () => configure(ctx, {}), devices.length ? "quiet" : "light", "agent-draft"),
      !!devices.length && next],
    watch: b => [active(b).map(d => [d.id, d.online, d.harnesses, d.sharedProjects]),
      resume && b.bots.filter(bot=>!bot.deviceId).map(bot=>[bot.id,bot.revision,bot.canEdit])],
    live: fresh => chooseRuntime(fresh, options),
  })
}

function grantList(title, rows, detail) {
  const count = h("small")
  const list = h("div", "grant-list", rows)
  function update() {
    const total = list.querySelectorAll("input:checked").length
    count.textContent = total + " / 16"
    for (const input of list.querySelectorAll("input")) input.disabled = total >= 16 && !input.checked
  }
  list.onchange = update
  update()
  const contents = rows.length > 5 ? filterBox("筛选" + title, list) : list
  if (Array.isArray(contents)) contents[0].onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) event.preventDefault()
  }
  return h("section", "agent-grants", h("div", "row", h("strong", "grow", title), count), hint(detail), contents)
}

export function runtimeSettings(board, { bot, source, state, grants, onChange }) {
  const devices = active(board)
  const location = select("执行设备", "deviceId", [["", board.workspace ? "暂不绑定 · 草稿" : "暂不绑定 · 项目草稿"], ...devices.map(d =>
    [d.id, [d.name, environment(d)].join(" · ")])], state.deviceId ?? "", false)
  const target = h("div", "agent-target", location)
  const resources = h("section", { className: "agent-capabilities", "aria-live": "polite" })
  const current = () => devices.find(d => d.id === location.lastChild.value)
  const availability = h("span", "runtime-availability")
  const origin = bot ?? source

  function authorized(kind, key, prior, display) {
    if (!grants.has(key)) grants.set(key, prior)
    const input = choice(kind, display.index, grants.get(key), display.name, display.detail)
    input.onchange = () => grants.set(key, input.firstChild.checked)
    return input
  }
  function configure() {
    const device = current()
    target.replaceChildren(location)
    onChange(device)
    if (!device) {
      resources.replaceChildren(origin?.deviceId && !devices.some(d => d.id === origin.deviceId)
        ? warning("原设备已撤销。请重新选择，或保存为未绑定的草稿。")
        : bot?.deviceId ? warning("保存为草稿将解除原设备绑定，清空设备本地 Skill 和 MCP。其他 Skill 保留。")
        : hint(board.workspace ? "草稿仅自己可见。绑定运行时后可以授权给项目。" : "草稿对项目成员可见，绑定设备后才能派工。"))
      return
    }
    const same = origin?.deviceId === device.id
    const prior = device.id === state.deviceId ? state : same ? origin : null
    const picker = device.harnesses && harnessPicker(device, prior)
    if (picker) target.append(picker)
    const skills = device.skills.map((s, index) => authorized("skill", JSON.stringify([device.id, "skill", s.id, s.version]),
      same && origin.skills.some(x => x.id === s.id && x.version === s.version),
      { index, name: s.name, detail: s.id + " · v" + s.version }))
    const scope = h("div", "agent-scope")
    function updateMcp() {
      const harness = harnessFor(device, picker?.lastChild.value)
      state.deviceId = device.id
      state.harnessId = picker?.lastChild.value
      const original = bot && same && harnessFor(device, bot.harnessId)?.id === harness?.id
      const servers = harness?.supportsMcp ? device.mcp.map((m, index) =>
        authorized("mcp", JSON.stringify([device.id, "mcp", harness.id, m.id, m.tools]),
          !!original && bot.mcp.some(x => x.id === m.id && JSON.stringify(x.tools) === JSON.stringify(m.tools)),
          { index, name: m.name, detail: m.tools.join("、") })) : []
      scope.replaceChildren(servers.length ? grantList("MCP 连接", servers, "每个连接将开放列出的整组工具。")
        : hint(!harness ? "请选择可用执行端，原绑定不会自动切换。" : harness.supportsMcp
          ? "MCP · 设备尚未登记连接。" : "MCP · 当前执行端不支持附加连接。"))
    }
    if (picker) picker.onchange = updateMcp
    updateMcp()
    availability.replaceChildren(online(device))
    resources.replaceChildren(h("div", "agent-runtime-info",
      h("div", "row", icon("device"), h("div", "grow", h("strong", "", picker ? device.name : device.harness),
        hint("工作区 · " + device.workspace), executionLocation(device)), availability),
      device.git ? hint("仅 Git 工作流 · " + device.git.repository + "@" + device.git.base.slice(0, 10) +
        (device.git.check ? " · 测试 " + device.git.check : "")) : null,
      hint(picker ? authHint : "执行设备管理模型与凭据。")),
    skills.length ? grantList("设备本地 Skill", skills, "派工时从本机加载所选版本的指引。") : hint("本地 Skill · 首次连接时用 --skill ./SKILL.md 登记。"),
    scope)
  }
  location.onchange = configure
  configure()
  return {
    fields: [target, resources],
    selection: () => current() ? { deviceId: current().id, harnessId: state.harnessId } : {},
    sync(b) {
      const device = b.devices.find(d => d.id === current()?.id)
      if (device) availability.replaceChildren(online(device))
    },
    payload(data) {
      const device = current()
      const harness = harnessFor(device, data.get("harnessId"))
      if (device && harness?.status !== "ready") throw new Error("请选择可用的执行端。")
      const skills = data.getAll("skill")
      const mcp = data.getAll("mcp")
      if (mcp.length && !harness?.supportsMcp) throw new Error("此执行端不支持附加 MCP。")
      if (skills.length > 16 || mcp.length > 16) throw new Error("Skill 和 MCP 连接各最多选择 16 项。")
      return {
        deviceId: device?.id ?? null, ...(harness?.id && { harnessId: harness.id }),
        skills: skills.map(i => ({ id: device.skills[i].id, version: device.skills[i].version })),
        mcp: mcp.map(i => ({ id: device.mcp[i].id, tools: device.mcp[i].tools })),
      }
    },
  }
}
