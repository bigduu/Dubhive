import { devicesPage } from "./devices.js"
import { memberDirectory } from "./team.js"
import { agentDirectory } from "./agent-directory.js"
import { badge, block, button, choice, empty, executionLocation, field, filterBox, gitTransportName, h, hint, icon,
  listRow, select, stamp, submit, tool, warning } from "./ui.js"
import { inventory } from "./harnesses.js"
import { agentStudio } from "./agent-studio.js"
import { cliGuide, skills } from "./skills.js"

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

function teams(ctx) {
  const { board, dialog } = ctx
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
          choice("memberIds", user.id, !!team?.memberIds.includes(user.id), user.name, user.disabled && "已停用"))),
        team ? warning("变更会同步影响本团队参与的所有项目。移出成员后，其他团队或个人授权仍有效。")
          : hint("创建后由各项目管理员单独设置团队角色。")],
      watch: b => b.teams.find(item => item.id === team?.id),
      actions: [submit(team ? "保存变更" : "创建团队")],
      onSubmit: data => ({ path: "/teams", data: {
        id: team?.id, name: data.get("name"), memberIds: data.getAll("memberIds"),
      }, success: "团队已保存" }),
    })
  }
  return memberDirectory(ctx, roles, addUser, configure)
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
      const users = options[kind].filter(item => !item.disabled && !board.grants.some(g => g.subjectId === item.id && g.subjectType === kind))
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
      return listRow(team ? "group" : "person", subject?.name ?? "未知成员", team ? "团队授权" : subject?.disabled ? "账号已停用" : "个人授权",
        badge(roles[grant.role][0], subject?.disabled ? "" : "green"), !subject?.disabled && tool("调整角色", "edit", () => update(grant)),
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
            h("dt", "", "--skill"), h("dd", "", "本地 SKILL.md 文件路径，与 --config 二选一"),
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
      button(ctx.tab === "devices" ? "返回设备列表" : ctx.tab === "cli" ? "返回 CLI" : "返回智能体", null, closeModal),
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
  return devicesPage(ctx,{pair:registerDevice,download,revoke,studio:agentForm})
}

export function configureAgent(ctx, after) {
  agentForm(ctx, { after })
}

function agentForm(ctx, options) {
  agentStudio(ctx, options, registerDevice)
}

function bots(ctx) {
  return agentDirectory(ctx, options => agentForm(ctx, options), id => registerDevice(ctx, id))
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
  if (ctx.tab === "skills") return skills(ctx, agentForm)
  if (ctx.tab === "cli") return cliGuide(ctx, download, current => current.save(pairRequest(current)))
  return ({ teams, access, devices, bots, knowledge })[ctx.tab](ctx)
}
