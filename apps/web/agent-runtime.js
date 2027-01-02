import { badge, button, choice, filterBox, h, hint, icon, select, warning } from "./ui.js"
import { nativeProblem, pluginLabels } from "./plugin-config.js"
import { executionLocation } from "./execution-location.js"
import { authHint, harnessFor, harnessPicker, harnessState } from "./harnesses.js"

const active = board => board.devices.filter(d => !d.revoked && !d.botOnly)
const environment = d => [d.machine, d.workspace, d.git?.repository].filter(Boolean).join(" / ")
const hintRuntime = text => h("p", "hint runtime-help", text)
const online = device => device.online ? badge("在线", "green") : badge("离线排队", "amber")

export function studioSteps(current) {
  return h("ol", { className: "studio-steps", "aria-label": "创建进度" },
    ["执行环境", "配置", "完成"].map((label, index) => h("li", {
      className: index < current ? "passed" : "", "aria-current": current === index ? "step" : null,
    }, h("span", "", index < current ? icon("check") : String(index + 1)), label)))
}

// Selection is always an explicit device + harness pair, even across a live refresh.
export function chooseRuntime(ctx, options) {
  const { title, project, state, configure, connect, restore, editing, resume } = options
  const rank = device => device.id === options.pairedId ? 2 : Number(device.online)
  const devices = active(ctx.board).sort((a, b) => rank(b) - rank(a))
  const list = h("div", "runtime-groups")
  const search = h("input", { id: "runtime-search", type: "search", placeholder: "搜索机器、设备、执行端或仓库",
    "aria-label": "搜索执行环境", value: state.search ?? "" })
  const status = h("span", { className: "runtime-selected", role: "status" })
  const next = button("下一步", null, () => configure(ctx, selection), "primary", "agent-continue")
  next.append(icon("right"))
  next.disabled = true
  let selection
  const drafts = resume ? ctx.board.bots.filter(bot=>!bot.deviceId && !bot.shared && bot.canEdit!==false)
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)) : []
  function returnToRuntime(fresh, deviceId) {
    if (fresh.board.user.id !== ctx.board.user.id || fresh.board.projectId !== ctx.board.projectId ||
        fresh.workspace !== ctx.workspace || !fresh.can("manage")) {
      fresh.closeModal()
      return fresh.toast("使用范围或权限已变更，请重新打开智能体。")
    }
    if (deviceId) {
      // Show the newly paired device first, without choosing its default CLI.
      Object.assign(state, { search: "", deviceId: null, harnessId: null })
    }
    chooseRuntime(fresh, deviceId ? { ...options, pairedId: deviceId } : options)
  }
  const connectButton = button("连接设备", "plus", () => connect(ctx, returnToRuntime), devices.length ? "light" : "primary", "agent-connect")
  const groups = devices.map(device => {
    const items = device.harnesses ?? [harnessFor(device)]
    const owner = device.borrowed && ctx.board.library?.items.find(r => r.kind === "runtime" && r.id === device.id)?.ownerName
    const count = h("small")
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
            ? [device.git ? "仅 Git 工作流" : "常规工单", ...pluginLabels(item)].join(" · ")
            : help)),
        !usable && h("span", "runtime-status", label), input)
      return { row, usable, keywords: [device.name, environment(device), owner || "", item.id, item.name].join(" ").toLowerCase() }
    })
    const isNew = options.pairedId === device.id
    const group = h("details", { className: "runtime-group",
      open: isNew || !ctx.workspace || devices.length === 1 || state.deviceId === device.id },
      h("summary", "row", icon("device"), h("div", "grow", h("strong", "", device.name), hint(environment(device))),
        isNew && badge("刚连接", "green"), count, online(device), icon("chevron")),
      device.borrowed && hintRuntime("任务在" + (owner || "其他成员") + "的设备上运行。使用这台设备的智能体仅限自己调用。"),
      rows.map(r => r.row))
    const help = hintRuntime(!device.online ? "任务将在设备上线后执行。请确认 Client 正在运行，且设备网络正常。" :
      device.borrowed ? "请联系设备所有者处理登录或安装问题。" :
      ["完成安装或登录后，在设备上运行 ", h("code", "", "dubhive harnesses --refresh"), "。检测结果会自动更新。"])
    group.append(help)
    list.append(group)
    return { group, rows, count, help, online: device.online }
  })
  const clearSearch = button("清空搜索", null, () => {
    search.value = ""
    search.oninput()
    search.focus()
  }, "light", "runtime-clear")
  const empty = h("div", "runtime-empty", icon(devices.length ? "search" : "device"),
    h("strong", "", devices.length ? "没有匹配的执行环境" : ctx.workspace ? "还没有可用的执行环境" : "当前项目还没有可用的执行环境"),
    hint(devices.length ? "试试设备名或执行端名称。" : ctx.workspace ?
      "在执行机器上运行 Client 连接命令，即可选择本机的执行端。也可以先填写配置。" :
      "可以授权工作空间已有的执行环境，或连接一台新设备。"),
    devices.length ? clearSearch : h("div","row", !ctx.workspace && button("工作空间执行环境","device",()=>ctx.navigate("runtimes"),"light"),connectButton))
  search.oninput = () => {
    state.search = search.value
    const terms = search.value.toLowerCase().match(/\S+/g) ?? []
    for (const entry of groups) {
      const { group, rows, count, help, online } = entry
      const visible = rows.filter(({ row, keywords }) => {
        row.hidden = !terms.every(term => keywords.includes(term))
        return !row.hidden
      })
      const ready = visible.filter(item => item.usable).length
      count.textContent = ready + " 个可用"
      help.hidden = online && ready > 0
      group.hidden = terms.length > 0 && !visible.length
      if (terms.length) {
        entry.wasOpen ??= group.open
        group.open = !group.hidden
      } else if (entry.wasOpen != null) {
        group.open = entry.wasOpen || !!group.querySelector("input:checked")
        delete entry.wasOpen
      }
    }
    const unavailable = list.querySelector(".runtime-row[hidden] input:checked")
    if (unavailable || !selection && state.deviceId) {
      if (unavailable) unavailable.checked = false
      state.deviceId = state.harnessId = selection = null
      status.textContent = ""
      next.disabled = true
    }
    list.hidden = !groups.some(({ group }) => !group.hidden)
    empty.hidden = !list.hidden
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
      hint(ctx.workspace ? "选择设备和执行端。智能体保存在工作空间，按需授权给项目。" : "创建在工作空间，并自动授权给当前项目。"),
      restore(ctx),
      !!drafts.length && h("section","studio-section",h("h3","","已保存 · 暂未绑定执行环境 · "+drafts.length),
        h("div","studio-card runtime-drafts",drafts.map(bot=>button([
          h("span","grow truncate",bot.name), h("small","","继续配置"), icon("right")
        ],"bot",()=>resume(ctx,bot,selection),"row","resume-"+bot.id)))),
      devices.length ? h("label", "runtime-search", icon("search"), search) : null,
      list, empty,
    ],
    actions: [status, button(editing ? "暂不绑定" : "稍后绑定，先填写配置", null, () => configure(ctx, {}), devices.length ? "quiet" : "light", "agent-draft"),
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
  const location = select("执行设备", "deviceId", [["", "暂不绑定"], ...devices.map(d =>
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
    if (!device) {
      onChange(null)
      resources.replaceChildren(origin?.deviceId && !devices.some(d => d.id === origin.deviceId)
        ? warning("原设备已撤销。请重新选择，或稍后绑定执行环境。")
        : bot?.deviceId ? warning("确认保存将解除原设备绑定，清空设备本地 Skill 和 MCP。其他 Skill 保留。")
        : hint(board.workspace ? "保存至工作空间后，仍需绑定执行环境才能派工。" : "确认保存后，项目成员可见。绑定执行环境后才能派工。"))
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
    function updatePlugin() {
      const harness = harnessFor(device, picker?.lastChild.value)
      state.deviceId = device.id
      state.harnessId = picker?.lastChild.value
      onChange(device, harness)
      const original = bot && same && harnessFor(device, bot.harnessId)?.id === harness?.id
      const servers = harness?.supportsMcp ? device.mcp.map((m, index) =>
        authorized("mcp", JSON.stringify([device.id, "mcp", harness.id, m.id, m.tools]),
          !!original && bot.mcp.some(x => x.id === m.id && JSON.stringify(x.tools) === JSON.stringify(m.tools)),
          { index, name: m.name, detail: m.tools.join("、") })) : []
      const problem = nativeProblem(harness)
      scope.replaceChildren(problem && hint(board.workspace
        ? "仅支持项目内执行。授权给项目后，请在执行设备详情中绑定原生项目。"
        : problem + "。保存后，请在本项目的执行设备详情中完成绑定。") || "",
        servers.length ? grantList("MCP 连接", servers, "每个连接将开放列出的整组工具。")
        : hint(!harness ? "请选择可用执行端，原绑定不会自动切换。" : harness.supportsMcp
          ? "MCP · 设备尚未登记连接。" : "MCP · 当前执行端不支持附加连接。"))
    }
    if (picker) picker.onchange = updatePlugin
    updatePlugin()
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
