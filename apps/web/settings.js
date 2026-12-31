import { avatar, badge, block, button, choice, empty, executionLocation, field, filterBox, gitTransportName, h, hint, icon,
  listRow, select, stamp, submit, tool, warning } from "./ui.js"
import { authHint, harnessFor, harnessPicker, harnessState, inventory } from "./harnesses.js"

const roles = {
  viewer: ["只读成员", "查看项目和交付记录"],
  reviewer: ["验收人", "查看、验收或退回交付"],
  dispatcher: ["派工人", "管理目标和工单、派工、取消预约"],
  owner: ["项目管理员", "管理授权、设备、智能体和知识，派工和验收"],
}
const group = (...rows) => h("div", "panel row-group", ...rows)
const choices = (label, items) => h("fieldset", "choices", h("legend", "", label), items)
const ref = item => item ? { id: item.id, revision: item.revision } : {}
const gitLabel = device => device.git && device.git.repository + "@" + device.git.base.slice(0, 8)
const destination = d => [d.name, d.machine, d.workspace, !d.harnesses && d.harness, d.git && gitTransportName(d), gitLabel(d)].filter(Boolean).join(" / ")

function teams({ board, dialog }) {
  const addUser = () => dialog({
    title: "新建成员",
    fields: [
      field("用户名", "name", { autocomplete: "off" }),
      field("登录密码", "password", { type: "password", autocomplete: "new-password", minLength: 8, maxLength: 128,
        placeholder: "至少 8 位字符" }),
      hint("请将登录信息安全地交给本人。新成员暂时看不到已有项目。")],
    actions: [submit("创建成员")],
    onSubmit: data => ({ path: "/users", data: Object.fromEntries(data), success: "已创建成员" }),
  })
  function configure(team) {
    dialog({
      title: team ? "编辑团队" : "新建团队",
      fields: [
        field("团队名称", "name", { value: team?.name ?? "" }),
        choices("团队成员", board.users.map(user =>
          choice("memberIds", user.id, !!team?.memberIds.includes(user.id), user.name))),
        team ? warning("变更会同步影响本团队参与的所有项目。移出成员后，其他团队或个人授权仍有效。")
          : hint("创建后由各项目管理员单独设置团队角色。")],
      watch: b => b.teams.find(item => item.id === team?.id),
      actions: [submit(team ? "保存变更" : "创建团队")],
      onSubmit: data => ({ path: "/teams", data: {
        id: team?.id, name: data.get("name"), memberIds: data.getAll("memberIds"),
      }, success: "团队已保存" }),
    })
  }
  return [
    h("div", "page-heading", h("h1", "", "成员与团队"),
      h("div", "actions", button("新建成员", "person", addUser, "light", "new-user"),
        button("新建团队", "plus", () => configure(), "primary", "new-team"))),
    block("团队", "团队可参与多个项目。各项目的访问范围由项目管理员单独授权。"),
    board.teams.length ? group(board.teams.map(team =>
      listRow("group", team.name, board.users.filter(user => team.memberIds.includes(user.id))
        .map(user => user.name).join("、") || "暂无成员", button("编辑", "edit", () => configure(team)))))
      : empty("group", "还没有团队", "把共同参与项目的成员编入团队，方便集中授权。"),
    block("空间成员", "空间管理员可以维护团队和成员。项目内容只向已授权的成员开放。"),
    group(board.users.map(user => h("div", "list-row", avatar(user), h("strong", "grow", user.name),
      user.id === board.user.id && badge("本人"), badge(user.admin ? "空间管理员" : "成员", user.admin ? "green" : "")))),
  ]
}

function access({ board, dialog }) {
  const options = { user: board.users, team: board.teams }
  function update(grant, remove = false) {
    const subjectName = options[grant?.subjectType]?.find(item => item.id === grant.subjectId)?.name
    const type = select("授权给", "subjectType", [["user", "成员"], ["team", "团队"]], grant?.subjectType)
    const subject = select("选择对象", "subjectId", [])
    const role = select("项目角色", "role", [])
    const details = hint("")
    const picker = subject.querySelector("select")
    const refresh = () => {
      const kind = type.querySelector("select").value
      role.querySelector("select").replaceChildren(...Object.entries(roles)
        .filter(([key]) => kind !== "team" || key !== "owner")
        .map(([key, values]) => new Option(values[0], key, false, grant?.role === key)))
      role.onchange()
      const users = options[kind].filter(item => !board.grants.some(g => g.subjectId === item.id && g.subjectType === kind))
      picker.replaceChildren(new Option(users.length ? "请选择" : "没有可添加的对象", ""),
        ...users.map(item => new Option(item.name, item.id)))
    }
    type.onchange = refresh
    role.onchange = () => { details.textContent = roles[role.querySelector("select").value][1] }
    refresh()
    dialog({
      title: remove ? "撤销授权" : grant ? "调整角色" : "添加授权",
      fields: [
        ...(grant ? [h("strong", "", subjectName)] : [type, subject]),
        ...(remove ? [warning("撤销这条项目授权后，其他团队或个人授权仍有效。")] : [role, details]),
      ],
      watch: b => [b.grants, b.users, b.teams],
      actions: [remove ? submit("确认撤销", null, "", "danger") : submit("保存授权")],
      onSubmit: values => ({
        path: "grants", data: {
          subjectType: grant?.subjectType ?? values.get("subjectType"),
          subjectId: grant?.subjectId ?? values.get("subjectId"),
          role: remove ? null : values.get("role"),
        }, success: "项目权限已更新",
      }),
    })
  }
  return [
    block("成员与权限", "团队权限随成员变化，与个人授权合并生效。项目管理员仅可授予个人。",
      button("添加授权", "plus", () => update(), "primary", "new-grant")),
    group(board.grants.map(grant => {
      const team = grant.subjectType === "team"
      const subject = options[grant.subjectType].find(item => item.id === grant.subjectId)
      return listRow(team ? "group" : "person", subject?.name ?? "未知成员", team ? "团队授权" : "个人授权",
        badge(roles[grant.role][0], "green"), tool("调整角色", "edit", () => update(grant)),
        tool("撤销授权", "cross", () => update(grant, true)))
    })),
    block("角色说明"),
    group(Object.values(roles).map(([name, description]) => listRow(null, name, description))),
  ]
}

function download(board) {
  return board.cliAvailable
    ? h("a", { className: "light", href: "/api/download/cli", download: "dubhive" },
      icon("download"), "下载 CLI · " + board.cliPlatform)
    : hint("请先在执行机准备好本机版本的 Dubhive CLI。")
}

function step(number, title, ...contents) {
  return h("section", "connect-step", h("span", "step-count", number),
    h("div", "grow", h("h3", "", title), ...contents))
}

function pairRequest(ctx, botId) {
  return { path: "pair", data: {}, after: result => guide(ctx, result.pairingId, result, botId) }
}

function heading(ctx, title) {
  const { board } = ctx
  return { title, className: "connect-dialog", eyebrow: board.projects.find(p => p.id === board.projectId).name }
}
const downloadStep = board => step(1, "下载到执行设备",
  h("div", "connect-download", download(board), board.cliAvailable && hint("已下载可跳过")))
const state = (text, online = false) => h("span", {
  className: "connect-state" + (online ? " online" : ""), role: "status",
}, text)

function registerDevice(ctx, botId) {
  ctx.dialog({
    ...heading(ctx, "连接执行设备"),
    fields: [h("div", "connect-flow", downloadStep(ctx.board),
      step(2, "运行一条连接命令",
        hint("自动创建独立工作区，尝试设置后台自启。客户端断线后会自动重连。"))),
    hint("命令仅限本项目使用，10 分钟内有效。请只在可信设备上运行。")],
    actions: [submit("生成连接命令", "arrow")],
    onSubmit: () => pairRequest(ctx, botId),
  })
}

function connectionGuide(ctx, pending, watch, live) {
  const { board } = ctx
  const legacy = !pending.connectCommand
  const remote = !!(pending.clientUrl && pending.localConnectCommand)
  const mode = remote && select("执行位置", "connectionMode", [
    ["local", "服务器本机"], ["remote", "其他机器 · HTTPS"],
  ], "remote")
  const code = h("code", { id: "connect-command", dir: "ltr", translate: false })
  const expiry = Date.parse(pending.expiresAt)
  const clock = h("span", "connect-clock")
  const status = h("span", { role: "status" })
  const copy = button("复制命令", "copy", async () => {
    if (Date.now() >= expiry) return live(ctx)
    const command = code.textContent
    try {
      await navigator.clipboard.writeText(command)
      if (code.isConnected && command === code.textContent) copy.replaceChildren(icon("check"), "已复制")
    } catch {
      if (!code.isConnected || command !== code.textContent) return
      const selection = window.getSelection()
      selection.selectAllChildren(code)
      status.textContent = "请手动复制已选中的命令。"
    }
  }, "primary", "copy-connect")
  const render = () => {
    const command = legacy ? pending.command.replace(/^dubhive /, "./dubhive ").replace("--code ", "--code=")
      : remote && mode.lastChild.value === "local" ? pending.localConnectCommand : pending.connectCommand
    const executable = /^(windows|win32)/i.test(board.cliPlatform) ? "" : "chmod +x ./dubhive && "
    code.textContent = executable + command
    status.textContent = ""
    copy.replaceChildren(icon("copy"), "复制命令")
  }
  if (mode) mode.onchange = render
  render()
  ctx.dialog({
    ...heading(ctx, "连接执行设备"),
    fields: [h("div", "connect-flow", downloadStep(board),
      step(2, remote ? "在下载目录打开终端" : "在服务器本机的下载目录打开终端",
        mode,
        legacy ? hint("此版本需手动登记。请将示例工作区替换为已授权目录的绝对路径，执行后再启动客户端。")
          : hint("粘贴并运行命令，即可在后台接单并自动重连。"),
        h("div", "command", code),
        h("div", "connect-expiry", icon("clock"), clock, "仅用一次，请勿转发"),
        h("details", "connect-options", h("summary", "", "高级选项与连接帮助"),
          !legacy && hint("默认在 DUBHIVE_CLIENT_HOME 下创建独立工作区，自动检测本机执行端。后台自启状态请查看终端提示。"),
          !legacy && hint("macOS 与 Linux 用户服务在登录后启动。局域网连接如有系统提示，请允许 DubHive 访问本地网络。"),
          !legacy && hint("需要自定义时，在命令末尾追加以下可选参数。"),
          !legacy && h("dl", "",
            h("dt", "", "--name"), h("dd", "", "设备显示名称"),
            h("dt", "", "--workspace"), h("dd", "", "已授权工作区的绝对路径"),
            h("dt", "", "--config"), h("dd", "", "本机 ACP、Git、Skill 和 MCP 配置文件的绝对路径")),
          !remote && !legacy && hint("当前仅支持服务器本机。要接入其他机器，请管理员配置可访问的 HTTPS 地址，例如 DUBHIVE_CLIENT_URL=https://name.local:43923。"),
          h("p", "pair-code", "手动配对码", h("code", "", pending.code)))))],
    actions: [state("等待设备注册"), status, copy],
    watch, live,
    init(form) {
      const tick = () => {
        if (!form.isConnected) return
        const seconds = Math.ceil((expiry - Date.now()) / 1000)
        if (seconds <= 0) return live(ctx)
        const remaining = [Math.floor(seconds / 60), seconds % 60].map(x => String(x).padStart(2, "0")).join(":")
        clock.textContent = remaining + " 后失效"
        setTimeout(tick, 1000)
      }
      tick()
    },
  })
}

// Only follow the public pairing ID after registration. A different device's
// heartbeat can never satisfy this dialog or select an agent's execution target.
function guide(ctx, pairingId, pending, botId) {
  const { board, closeModal, dialog, navigate } = ctx
  const match = b => pairingId && b.devices.find(item => item.pairingId === pairingId)
  const device = match(board)
  const watch = b => {
    const item = match(b)
    return item && [item.id, item.online, item.revoked, !!item.lastSeenAt, item.defaultHarnessId, item.harnesses]
  }
  const live = next => guide(next, pairingId, null, botId)
  if (!device && pending && Date.parse(pending.expiresAt) > Date.now()) return connectionGuide(ctx, pending, watch, live)
  if (!device) return dialog({
    ...heading(ctx, "连接命令已过期"),
    fields: [hint("这次配对还未收到注册回执。请重新生成命令，在目标设备上运行。")],
    watch, live, actions: [submit("重新生成", "refresh")], onSubmit: () => pairRequest(ctx, botId),
  })

  const active = device.online && !device.revoked
  const canBind = active && (!device.harnesses || device.harnesses.some(item => item.status === "ready"))
  const title = device.revoked ? "设备授权已撤销" : active ? "设备已在线" : device.lastSeenAt ? "设备已离线" : "设备已注册"
  const configure = () => {
    navigate("bots")
    agentForm(ctx, { bot: board.bots.find(b => b.id === botId), deviceId: device.id })
  }
  dialog({
    ...heading(ctx, title),
    fields: [
      h("div", "connect-receipt", h("div", "glyph", icon(active ? "check" : "device")),
        h("div", "grow", h("h3", "connect-name", device.name),
          hint([device.workspace, !device.harnesses && device.harness, gitLabel(device)].filter(Boolean).join(" · ")), executionLocation(device))),
      !device.revoked && inventory(device),
      device.revoked ? warning("如需再次使用，请联系项目管理员重新连接。")
        : active ? !device.harnesses && hint("已收到设备心跳。现在可以为它" + (botId ? "绑定智能体。" : "新建智能体。"))
        : [hint(device.lastSeenAt ? "上次在线 " + stamp(device.lastSeenAt) + "。恢复连接后，此页会自动更新。"
          : "正在等待首次心跳。客户端上线后，此页会自动更新。"),
          h("details", "connect-options", h("summary", "", "设备迟迟没有上线"),
            hint("请检查设备网络和终端提示。使用旧版 setup 登记时，在同一目录运行 ./dubhive daemon start 并保持终端开启。"))],
    ],
    actions: [
      !device.revoked && state(active ? "已收到心跳" : device.lastSeenAt ? "等待重连" : "等待上线", active),
      button(ctx.tab === "devices" ? "返回设备列表" : "返回智能体", null, closeModal),
      canBind && button(botId ? "绑定智能体" : "新建智能体", botId ? "arrow" : "plus", configure, "primary", "paired-bot"),
    ],
    watch, live,
  })
}

function devices(ctx) {
  const { board, can, dialog } = ctx
  const revoke = item => dialog({
    title: "撤销设备授权", fields: [h("strong", "", destination(item)),
      warning("本项目将无法继续使用此设备。撤销后请在设备上核对已启动的任务。")],
    watch: b => b.devices.find(d => d.id === item.id)?.revoked,
    actions: [submit("撤销授权", null, "", "danger")],
    onSubmit: () => ({ path: "devices/" + encodeURIComponent(item.id) + "/revoke", data: {}, success: "已撤销设备授权" }),
  })
  return [
    block("执行设备", "在执行设备上运行一次连接命令。客户端会在后台接单，断线后自动重连。",
      can("manage") && button("注册设备", "plus", () => registerDevice(ctx), "primary", "pair-device")),
    board.devices.length ? group(board.devices.map(item => h("article", "device",
      listRow("device", item.name, [[!item.harnesses && item.harness, item.workspace, gitLabel(item)].filter(Boolean).join(" · "), executionLocation(item)],
        item.revoked ? badge("已撤销") : item.online ? badge("在线", "green") : badge("离线", "amber"),
        can("manage") && !item.revoked && button("撤销", null, () => revoke(item), "quiet")),
      !item.revoked && inventory(item),
      h("details", "", h("summary", "", "能力与连接信息"),
        item.git && hint("基准提交　" + item.git.base),
        item.git && hint("本机测试　" + (item.git.check || "未登记")),
        hint("设备 ID　" + item.id), hint("最近在线　" + (stamp(item.lastSeenAt) || "尚未连接")),
        hint("Skill　" + (item.skills.map(s => s.name + " v" + s.version).join("、") || "未配置")),
        hint("MCP　" + (!item.supportsMcp && !item.harnesses?.some(h => h.supportsMcp) ? "此设备不支持附加 MCP" :
          item.mcp.map(m => m.name + "（" + m.tools.join("、") + "）").join("、") || "未配置"))))))
      : empty("device", "还没有执行设备", can("manage") ? "点击「注册设备」，下载 CLI 并连接。设备上线后，即可绑定智能体。"
        : "请联系项目管理员登记执行设备。"),
    can("manage") && h("div", "install", h("div", "grow", h("h3", "", "Dubhive CLI"),
      hint("请使用与目标设备系统、架构匹配的版本。各设备独立保管工作区和凭据。")), download(board)),
  ]
}

export function configureAgent(ctx, after) {
  agentForm(ctx, { after })
}

function connectionState(device) {
  if (!device) return badge("草稿")
  if (device.revoked) return badge("授权已撤销", "amber")
  return device.online ? badge("设备在线", "green") : badge("设备离线", "amber")
}

function agentForm({ board, can, dialog }, { bot, deviceId, after }) {
  if (!can("manage")) return
  const project = board.projects.find(p => p.id === board.projectId)
  const devices = board.devices.filter(d => !d.revoked)
  const location = select("执行设备", "deviceId",
    [["", "暂不绑定，保存为草稿"], ...devices.map(d => [d.id, destination(d) + (d.online ? "" : " · 离线")])],
    deviceId ?? bot?.deviceId, false)
  const current = () => devices.find(d => d.id === location.lastChild.value)
  const target = h("div", "agent-target", location)
  const resources = h("section", { className: "agent-capabilities", "aria-live": "polite" })
  function capabilities() {
    const device = current()
    target.querySelector("[name=harnessId]")?.parentNode.remove()
    if (!device) {
      const revoked = bot?.deviceId && !devices.some(d => d.id === bot.deviceId)
      const reason = revoked ? "原设备授权已撤销，请重新选择设备或保存为草稿。"
        : devices.length ? "草稿不能接单。选择设备后可配置 Skill 和 MCP。"
        : "可先保存草稿。前往「执行设备」登记本机 ACP 执行端，再绑定设备接单。"
      resources.replaceChildren(h("div", "agent-note", icon("device"), hint(reason)))
      return
    }
    const prior = device.id === bot?.deviceId ? bot : null
    const skills = device.skills.map((s, i) => choice("skill", i,
      !!prior?.skills.some(x => x.id === s.id && x.version === s.version), s.name, s.id + " · " + s.version))
    const picker = device.harnesses && harnessPicker(device, prior)
    const scope = h("div", "agent-scope")
    const connections = new Map()
    function updateMcp() {
      const harness = harnessFor(device, picker?.lastChild.value)
      if (connections.has(harness)) return scope.replaceChildren(connections.get(harness))
      const same = prior && harnessFor(device, prior.harnessId)?.id === harness?.id
      const servers = harness?.supportsMcp ? device.mcp.map((m, i) => choice("mcp", i,
        !!same && prior.mcp.some(entry => entry.id === m.id && JSON.stringify(entry.tools) === JSON.stringify(m.tools)),
        m.name, m.tools.join("、"))) : []
      const content = servers.length ? choices("MCP · 每个连接会开放列出的全部工具", servers)
        : hint(!harness ? "选择执行端后可查看 MCP 连接。" : harness.supportsMcp ? "MCP · 此设备未登记连接。" : "MCP · 此执行端不支持附加连接。")
      connections.set(harness, content)
      scope.replaceChildren(content)
    }
    if (picker) {
      target.append(picker)
      picker.onchange = updateMcp
    }
    updateMcp()
    resources.replaceChildren(
      h("div", "agent-endpoint", icon("device"), h("div", "grow", h("strong", "", picker ? device.name : "ACP · " + device.harness),
        executionLocation(device), hint("工作区 · " + device.workspace), device.git && hint(gitLabel(device))), connectionState(device)),
      ...(picker ? [hint(device.harnesses.some(item => item.status === "ready") ? authHint
        : "这台设备没有可选执行端。请在「执行设备」查看配置要求，或暂不绑定并保存草稿。")] : []),
      ...(device.online ? [] : [hint("可提交派工，设备上线后开始接单。超过最晚开始时间的任务将退回待办。")]),
      skills.length ? choices("Skill · 按所选版本附加本机指引", skills) : hint("Skill · 此设备未登记本机指引。"),
      scope,
    )
  }
  location.onchange = capabilities
  capabilities()
  dialog({
    title: bot ? "编辑智能体" : "新建智能体", eyebrow: project.name, className: "agent-editor", wide: true,
    fields: [
      field("智能体名称", "name", { value: bot?.name, maxLength: 120, placeholder: "用名称说明它负责的工作" }),
      field("职责与工作指引", "instructions", { rows: 4, value: bot?.instructions, maxLength: 4000,
        placeholder: "说明工作范围、检查方法和交付要求。每次派工都会附上这份指引。" }),
      target, resources,
    ],
    watch: b => [b.bots.find(item => item.id === bot?.id)?.revision,
      b.devices.map(d => [d.id, d.revoked, d.defaultHarnessId, d.harnesses, d.skills, d.supportsMcp, d.mcp])],
    actions: [submit(bot ? "保存新版本" : "新建智能体", bot ? "check" : "plus")],
    onSubmit: data => {
      const device = current()
      const harness = harnessFor(device, data.get("harnessId"))
      if (device && harness?.status !== "ready") throw new Error("请选择可用的执行端。")
      const skills = data.getAll("skill")
      const mcp = data.getAll("mcp")
      if (mcp.length && !harness?.supportsMcp) throw new Error("此执行端不支持附加 MCP。")
      if (skills.length > 16 || mcp.length > 16) throw new Error("Skill 和 MCP 连接各最多选择 16 项。")
      let savedId
      return {
        path: "bots", success: device ? "智能体已保存" : "已保存草稿，绑定执行设备后即可派工",
        data: {
          ...ref(bot), name: data.get("name"), instructions: data.get("instructions"), deviceId: device?.id ?? null,
          ...(harness?.id && { harnessId: harness.id }),
          skills: skills.map(i => ({ id: device.skills[i].id, version: device.skills[i].version })),
          mcp: mcp.map(i => ({ id: device.mcp[i].id, tools: device.mcp[i].tools })),
        },
        after: result => { savedId = result.id },
        reopen: fresh => after?.(fresh, savedId),
      }
    },
  })
}

function agentCard(ctx, bot) {
  const device = ctx.board.devices.find(d => d.id === bot.deviceId)
  const harness = harnessFor(device, bot.harnessId)
  const bound = device && !device.revoked
  const edit = () => agentForm(ctx, { bot })
  const bind = () => ctx.board.devices.some(d => !d.revoked) ? edit() : registerDevice(ctx, bot.id)
  const manage = ctx.can("manage")
  const skills = bot.skills.map(skill => {
    const local = device?.skills.find(s => s.id === skill.id && s.version === skill.version)
    return (local?.name ?? skill.id) + " · " + skill.version
  })
  const connections = bot.mcp.map(m => device?.mcp.find(item => item.id === m.id)?.name ?? m.id)
  return h("article", "panel bot-card agent-card",
    h("header", "row", avatar(bot), h("h3", "grow", bot.name, h("small", "", "v" + bot.revision)),
      connectionState(device), manage && tool("编辑智能体", "edit", edit)),
    h("p", "prose", bot.instructions),
    bound ? h("dl", "agent-facts",
      h("dt", "", "设备"), h("dd", "", device.name + " · " + device.workspace, executionLocation(device)),
      h("dt", "", "执行端"), h("dd", "", harness?.name ?? bot.harnessId ?? "缺失",
        harness?.status !== "ready" && badge(harnessState(harness)[0], "amber")),
      h("dt", "", "Skill"), h("dd", "", skills.join("、") || "未选择"),
      h("dt", "", "MCP"), h("dd", "", harness?.supportsMcp ? connections.join("、") || "未选择"
        : connections.length ? "连接不可用，请重新确认绑定" : "未启用"))
      : h("div", "agent-setup", icon("device"), h("span", "grow", "绑定设备后可派工"),
        manage && button("绑定设备", "arrow", bind, "quiet")))
}

function bots(ctx) {
  const { board, can } = ctx
  const manage = can("manage")
  const available = board.devices.some(d => !d.revoked)
  const create = manage && button("新建智能体", "plus", () => configureAgent(ctx), "primary", "new-bot")
  const register = manage && !available && button("注册设备", "device", () => registerDevice(ctx), "light")
  if (!board.bots.length) {
    const next = available ? "为智能体写下工作指引，选择设备和执行端后即可派工。"
      : "先写下工作指引，保存为草稿。登记本机 ACP 执行端后，就可以绑定设备接单。"
    return [h("section", "agent-empty",
      h("div", "agent-symbol", icon("bot")),
      h("h2", "", manage ? "为项目添加智能体" : "项目还没有智能体"),
      hint(manage ? next : "项目管理员可以创建智能体并绑定执行设备。"),
      manage && h("div", "actions", create, register))]
  }
  return [
    block("项目智能体", "派工时选择智能体，任务将交给它绑定的 ACP 执行端。", register, create),
    h("div", "agent-grid", board.bots.map(bot => agentCard(ctx, bot))),
  ]
}

function knowledge({ board, can, dialog }) {
  function edit(entry) {
    dialog({
      title: entry ? "编辑知识" : "添加知识", wide: true,
      fields: [field("知识标题", "title", { value: entry?.title }),
        field("正文", "content", { rows: 10, value: entry?.content, placeholder: "写下适用于本项目的约定、背景或参考资料" })],
      watch: b => b.knowledge.find(item => item.id === entry?.id)?.revision,
      actions: [submit(entry ? "保存新版本" : "保存知识")],
      onSubmit: values => ({ path: "knowledge", data: { ...ref(entry), ...Object.fromEntries(values) }, success: "知识已保存" }),
    })
  }
  const notes = group(board.knowledge.map(item => h("div", "list-row",
    h("details", "grow", h("summary", "", item.title, badge("v" + item.revision)),
      h("p", "prose", item.content)),
    can("manage") && tool("编辑知识", "edit", () => edit(item)))))
  return [
    block("项目知识库", "派工时按条目选择，已发出的任务保留当时的版本。",
      can("manage") && button("添加知识", "plus", () => edit(), "primary", "new-note")),
    ...(board.knowledge.length ? filterBox("搜索标题或正文", notes)
      : [empty("book", "还没有项目知识", "将项目约定和交付要求保存在这里，派工时再选择是否附加。")]),
  ]
}

export function renderSettings(ctx) {
  return ({ teams, access, devices, bots, knowledge })[ctx.tab](ctx)
}
