import { knowledge } from "./knowledge.js"
import { devicesPage } from "./devices.js"
import { memberDirectory } from "./team.js"
import { agentDirectory } from "./agent-directory.js"
import { badge, block, button, choice, field, gitTransportName, h, hint, listRow, submit, tool, warning } from "./ui.js"
import { picker } from "./triage-picker.js"
import { agentForm, clientDownload, gitLabel, registerDevice } from "./device-pairing.js"
import { projectGuide } from "./device-guide.js"
import { skills } from "./skills.js"

const roles = {
  viewer: ["只读成员", "查看项目和交付记录"],
  reviewer: ["验收人", "查看、验收或退回交付"],
  dispatcher: ["派工人", "管理目标和工单、派工、取消预约"],
  owner: ["项目管理员", "管理授权、设备、智能体和知识，派工和验收"],
}
const group = (...rows) => h("div", "panel row-group", ...rows)
const choices = (label, items) => h("fieldset", "choices", h("legend", "", label), items)
const destination = d => [d.name, d.machine, d.workspace, !d.harnesses && d.harness, d.git && gitTransportName(d), gitLabel(d)].filter(Boolean).join(" / ")

function teams(ctx) {
  const { board, dialog } = ctx
  function configure(team) {
    dialog({
      title: team ? "编辑团队" : "新建团队",
      fields: [
        field("团队名称", "name", { value: team?.name ?? "" }),
        choices("团队成员", board.users.filter(user => !user.guest).map(user =>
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
  return memberDirectory(ctx, roles, configure)
}

function access({ board, dialog, navigate }) {
  const options = { user: board.users, team: board.teams }
  const candidates = kind => options[kind].filter(item => !item.disabled &&
    !board.grants.some(g => g.subjectId === item.id && g.subjectType === kind))
  const owners = board.grants.filter(g => g.role === "owner" && options.user.some(u => u.id === g.subjectId && !u.disabled))
  const kinds = [["user", "成员"], ["team", "团队"]].filter(([key]) => candidates(key).length)
  function update(grant, remove = false) {
    if (!grant && !kinds.length) {
      dialog({
        title: "没有可添加的成员或团队",
        fields: [hint(board.user.admin ? "可用的成员和团队均已授权。可前往工作空间邀请成员或创建团队，再回到项目分配角色。" :
          "可用的成员和团队均已授权。请联系工作空间管理员添加成员或团队。")],
        actions: board.user.admin ? [button("成员与团队", "group", () => navigate("teams"), "primary")] : [],
      })
      return
    }
    const subjectName = options[grant?.subjectType]?.find(item => item.id === grant.subjectId)?.name
    const type = picker("授权给", "subjectType", kinds)
    const subject = picker("选择对象", "subjectId", [], "", true)
    const role = picker("项目角色", "role", [])
    const details = hint("")
    const save = remove ? submit("确认撤销", null, "", "danger") : submit("保存授权")
    const refreshRoles = () => {
      const kind = grant?.subjectType ?? type.lastChild.value
      const id = grant?.subjectId ?? subject.lastChild.value
      const guest = kind === "user" && board.users.find(user => user.id === id)?.guest
      save.disabled = !id
      role.lastChild.replaceChildren(...Object.entries(roles)
        .filter(([key]) => guest ? key === "viewer" : kind !== "team" || key !== "owner")
        .map(([key, values]) => new Option(values[0], key, false, grant?.role === key)))
      role.onchange()
    }
    type.onchange = () => {
      const items = candidates(type.lastChild.value)
      subject.lastChild.replaceChildren(new Option("请选择", ""),
        ...items.map(item => new Option(item.name + (item.guest ? " · 访客" : ""), item.id)))
      refreshRoles()
    }
    subject.onchange = refreshRoles
    role.onchange = () => { details.textContent = roles[role.lastChild.value][1] }
    if (grant) refreshRoles()
    else type.onchange()
    dialog({
      title: remove ? "撤销授权" : grant ? "调整角色" : "添加授权",
      fields: [
        ...(grant ? [h("strong", "", subjectName)] : [type, subject]),
        ...(remove ? [warning("撤销这条项目授权后，其他团队或个人授权仍有效。")] : [role, details]),
      ],
      watch: b => [b.grants, b.users, b.teams],
      actions: [save],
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
    block("成员与权限", "团队权限与个人授权合并生效。项目管理员角色只能授予个人。",
      button("添加授权", "plus", () => update(), "primary", "new-grant")),
    group(board.grants.map(grant => {
      const team = grant.subjectType === "team"
      const subject = options[grant.subjectType].find(item => item.id === grant.subjectId)
      const lastOwner = owners.length === 1 && owners[0] === grant
      return listRow(team ? "group" : "person", subject?.name ?? "未知成员", team ? "团队授权" : subject?.disabled ? "账号已停用" : subject?.guest ? "访客授权" : "个人授权",
        badge(roles[grant.role][0], subject?.disabled ? "" : "green"),
        lastOwner ? hint("至少保留一位项目管理员") : [
          !subject?.disabled && !subject?.guest && tool("调整角色", "edit", () => update(grant)),
          tool("撤销授权", "cross", () => update(grant, true))])
    })),
    block("角色说明"),
    group(Object.values(roles).map(([name, description]) => listRow(null, name, description))),
  ]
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
  return devicesPage(ctx,{pair:registerDevice,download:clientDownload,revoke,studio:agentForm})
}

export function configureAgent(ctx, after, proposal) {
  agentForm(ctx, { after, proposal })
}

function bots(ctx) {
  return agentDirectory(ctx, options => agentForm(ctx, options), id => registerDevice(ctx, id))
}

export function renderSettings(ctx) {
  if (ctx.tab === "skills") return skills(ctx, agentForm)
  if (ctx.tab === "cli") return projectGuide(ctx)
  return ({ teams, access, devices, bots, knowledge })[ctx.tab](ctx)
}
