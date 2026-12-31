import { avatar, badge, block, button, choice, empty, field, filterBox, h, hint, icon,
  listRow, select, stamp, submit, tool, warning } from "./ui.js"

const roles = {
  viewer: ["只读成员", "查看项目和交付记录"],
  reviewer: ["验收人", "查看、验收或退回交付"],
  dispatcher: ["派工人", "管理目标和工单、派工、取消预约"],
  owner: ["项目管理员", "管理授权、设备、Bot 和知识，派工和验收"],
}
const group = (...rows) => h("div", "panel row-group", ...rows)
const choices = (label, items) => h("fieldset", "choices", h("legend", "", label), items)
const ref = item => item ? { id: item.id, revision: item.revision } : {}
const destination = device => [device.name, device.workspace, device.harness].join(" / ")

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

function command(text) {
  const status = h("span", { role: "status" })
  return h("div", "command", h("div", "grow", h("code", "", text), status), tool("复制命令", "copy", async () => {
    try {
      await navigator.clipboard.writeText(text)
      status.textContent = "已复制命令"
    } catch { status.textContent = "请选中命令后手动复制" }
  }))
}

function step(number, title, done, ...contents) {
  return h("section", "connect-step" + (done ? " done" : ""),
    h("span", "step-count", done ? icon("check") : number),
    h("div", "grow", h("h3", "", title), ...contents))
}

function pairRequest(ctx) {
  return { path: "pair", data: {}, after: result => guide(ctx, result.pairingId, result) }
}

// Only the issuing project can associate a registration with this pairing.
// After registration, follow the public ID alone and discard the setup command.
function guide(ctx, pairingId, pending) {
  const { board, closeModal, dialog, navigate } = ctx
  const match = b => pairingId && b.devices.find(item => item.pairingId === pairingId)
  const device = match(board)
  const active = device?.online && !device.revoked
  const expiry = pending && Date.parse(pending.expiresAt)
  const waiting = !device && expiry > Date.now()
  const clock = h("span")
  const back = button("返回设备列表", null, closeModal)
  const watch = b => {
    const item = match(b)
    return item && [item.id, item.online, item.revoked]
  }
  const live = next => guide(next, pairingId)
  if (!device && !waiting) {
    return dialog({
      title: "配对码已过期",
      fields: [hint("尚未收到这次注册的回执。请重新生成配对码，用新命令在本机登记。")],
      watch, live, actions: [submit("重新生成", "refresh")], onSubmit: () => pairRequest(ctx),
    })
  }
  const register = waiting ? step(1, "登记设备和工作区", false,
    hint("在下载目录打开终端，把 --workspace 后的示例改成已授权目录的绝对路径。"),
    command("chmod +x ./dubhive\n" + pending.command.replace(/^(?:\.\/)?dubhive /, "./dubhive ").replace("--code ", "--code=")),
    h("details", "", h("summary", "", "可选配置 · Skill 与 MCP"),
      hint("在 setup 命令末尾追加 --config /absolute/path/config.json，指定本机已批准的 Skill 和受限 MCP 连接。")),
    h("div", "pair-code", "配对码", h("code", "", pending.code), clock))
    : step(1, "设备已注册", true, h("p", "connect-name", destination(device)))
  const start = step(2, active ? "设备已在线" : "启动执行端", active,
    active ? hint("设备已连接到当前项目。现在可以为它配置 Bot。") :
      [hint("在同一目录运行并保持终端开启。连接后此页会自动更新。"), command("./dubhive daemon start")])
  const configure = () => {
    navigate("bots")
    configureBot(ctx, null, device.id)
  }
  dialog({
    eyebrow: board.projects.find(p => p.id === board.projectId).name, wide: true,
    title: active ? "设备已就绪" : device?.revoked ? "设备授权已撤销" : "在本机完成注册",
    fields: [h("div", "connect-flow", register,
      device?.revoked ? warning("如需再次使用，请联系项目管理员重新登记。") : start)],
    actions: [
      !device?.revoked && h("span", { className: "connect-state" + (active ? " online" : ""), role: "status" },
        active ? "已在线" : waiting ? "等待设备注册" : "已注册，等待上线"),
      back, active && button("新建 Bot", "plus", configure, "primary", "paired-bot"),
    ],
    watch, live,
    init(form) {
      if (!waiting) return
      const tick = () => {
        if (!form.isConnected) return
        const seconds = Math.ceil((expiry - Date.now()) / 1000)
        if (seconds <= 0) return live(ctx)
        const remaining = [Math.floor(seconds / 60), seconds % 60].map(x => String(x).padStart(2, "0")).join(":")
        clock.textContent = "单次有效 · " + remaining
        setTimeout(tick, 1000)
      }
      tick()
    },
  })
}

function devices(ctx) {
  const { board, can, dialog } = ctx
  const project = board.projects.find(p => p.id === board.projectId)
  const pair = () => dialog({
    title: "注册执行设备",
    fields: [
      h("div", "connect-intro", h("div", "glyph", icon("device")),
        h("div", "grow", h("h3", "", "将本机接入「" + project.name + "」"), hint("下载 CLI，在本机登记工作区并启动接单。"))),
      download(board),
      hint("下一步生成本项目的一次性配对码，10 分钟内有效。只在可信设备上使用，请勿转发。"),
    ],
    actions: [submit("生成配对码", "arrow")],
    onSubmit: () => pairRequest(ctx),
  })
  const revoke = item => dialog({
    title: "撤销设备授权", fields: [h("strong", "", destination(item)),
      warning("本项目将无法继续使用此设备。撤销后请在设备上核对已启动的任务。")],
    watch: b => b.devices.find(d => d.id === item.id)?.revoked,
    actions: [submit("撤销授权", null, "", "danger")],
    onSubmit: () => ({ path: "devices/" + encodeURIComponent(item.id) + "/revoke", data: {}, success: "已撤销设备授权" }),
  })
  return [
    block("执行设备", "设备通过独立的 Dubhive CLI 接收任务，工作区和凭据保留在本机。",
      can("manage") && button("注册设备", "plus", pair, "primary", "pair-device")),
    board.devices.length ? group(board.devices.map(item => h("article", "device",
      listRow("device", item.name, item.harness + " · " + item.workspace,
        item.revoked ? badge("已撤销") : item.online ? badge("在线", "green") : badge("离线", "amber"),
        can("manage") && !item.revoked && button("撤销", null, () => revoke(item), "quiet")),
      h("details", "", h("summary", "", "能力与连接信息"),
        hint("设备 ID　" + item.id), hint("最近在线　" + (stamp(item.lastSeenAt) || "尚未连接")),
        hint("Skill　" + (item.skills.map(s => s.name + " v" + s.version).join("、") || "未配置")),
        hint("MCP　" + (!item.supportsMcp ? "此入口不支持附加 MCP" :
          item.mcp.map(m => m.name + "（" + m.tools.join("、") + "）").join("、") || "未配置"))))))
      : empty("device", "还没有执行设备", can("manage") ? "在执行机登记已授权的工作区，即可为 Bot 选择执行位置。"
        : "请联系项目管理员登记执行设备。"),
    can("manage") && h("div", "install", h("div", "grow", h("h3", "", "Dubhive CLI"),
      hint("通过 --config 提供本机已批准的 Skill 版本和受限 MCP 连接。")), download(board)),
  ]
}

function configureBot({ board, dialog }, bot, deviceId) {
  const devices = board.devices.filter(d => !d.revoked)
  const location = select("执行位置", "deviceId",
    [["", "暂不绑定，保存为草稿"], ...devices.map(d => [d.id, destination(d) + (d.online ? "" : " · 离线")])],
    bot?.deviceId ?? deviceId, false)
  const current = () => devices.find(d => d.id === location.querySelector("select").value)
  const resources = h("div", "stack")
  function capabilities() {
    const device = current()
    const prior = device && device.id === bot?.deviceId ? bot : null
    if (!device) {
      resources.replaceChildren(hint("先保存职责。绑定设备后可以选择 Skill 和 MCP。"))
      return
    }
    const missing = hint("设备未提供可选项。通过 CLI 的 --config 登记已授权的本机配置。")
    resources.replaceChildren(
      h("h3", "", "Skill 指引"),
      device.skills.length ? choices("按版本附加说明", device.skills.map((s, i) =>
        choice("skill", i, !!prior?.skills.some(x => x.id === s.id && x.version === s.version),
          s.name, s.id + " · v" + s.version))) : missing,
      h("h3", "", "MCP 连接"),
      !device.supportsMcp ? hint("此入口不支持附加 MCP。请改选已获授权的兼容执行端。")
        : device.mcp.length ? choices("按连接选择，将开放列出的全部工具", device.mcp.map((m, i) =>
          choice("mcp", i, !!prior?.mcp.some(entry => entry.id === m.id),
            m.name, m.tools.join("、")))) : missing.cloneNode(true),
    )
  }
  location.onchange = capabilities
  capabilities()
  dialog({
    title: bot ? "编辑 Bot" : "新建 Bot", wide: true,
    fields: [field("Bot 名称", "name", { value: bot?.name, placeholder: "例如，发布验收员" }),
      field("职责与工作指引", "instructions", { rows: 5, value: bot?.instructions, placeholder: "说明任务范围、工作方法和交付要求" }),
      location, resources],
    watch: b => [b.bots.find(item => item.id === bot?.id)?.revision, b.devices.map(d => [d.id, d.revoked, d.skills, d.mcp])],
    actions: [submit(bot ? "保存新版本" : "创建 Bot")],
    onSubmit: data => {
      const device = current()
      return { path: "bots", success: "Bot 已保存", data: {
        ...ref(bot), name: data.get("name"), instructions: data.get("instructions"), deviceId: device?.id ?? null,
        skills: data.getAll("skill").map(i => ({ id: device.skills[i].id, version: device.skills[i].version })),
        mcp: data.getAll("mcp").map(i => ({ id: device.mcp[i].id, tools: device.mcp[i].tools })),
      } }
    },
  })
}

function bots(ctx) {
  const { board, can } = ctx
  const configure = item => configureBot(ctx, item)
  return [
    block("项目 Bot", "定义协作者的职责和交付要求。绑定执行设备后即可派工。",
      can("manage") && button("新建 Bot", "plus", () => configure(), "primary", "new-bot")),
    board.bots.length ? h("div", "cards", board.bots.map(item => {
      const device = board.devices.find(d => d.id === item.deviceId)
      const status = !device ? badge("草稿") : device.revoked ? badge("需重新绑定", "amber")
        : device.online ? badge("在线", "green") : badge("设备离线", "amber")
      return h("article", "panel bot-card",
        h("div", "row", h("div", "glyph", icon("bot")), h("h3", "grow", item.name, h("small", "", "v" + item.revision)),
          status, can("manage") && tool("编辑 Bot", "edit", () => configure(item))),
        h("p", "prose", item.instructions),
        h("div", "attachment", icon("device"), device ? destination(device) : "未绑定执行位置"),
        h("div", "row", badge(item.skills.length + " 个 Skill"), badge(item.mcp.length + " 个 MCP")))
    })) : empty("bot", "还没有项目 Bot", can("manage") ? "暂时没有在线设备也可先创建 Bot 草稿。" : "请联系项目管理员配置 Bot。"),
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
