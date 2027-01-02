import { avatar, badge, block, button, field, h, hint, icon, listRow, stamp, submit, tool, warning } from "./ui.js"
import { projectLabel } from "./workspace-context.js"
import { picker } from "./triage-picker.js"

function linkReceipt(ctx, result, reset) {
  const noun = reset ? "重置" : "邀请"
  const status = h("span", { role: "status", className: "hint" })
  function copy(label, value, key) {
    const input = h("input", { value, readOnly: true, id: key, "aria-label": label, onclick: e => e.target.select() })
    const action = button("复制" + label, "copy", async () => {
      try {
        await navigator.clipboard.writeText(value)
        status.textContent = "已复制" + label
      } catch {
        input.focus()
        input.select()
        status.textContent = "已选中，请手动复制。"
      }
    }, "light")
    return h("div", "team-copy", input, action)
  }
  ctx.dialog({
    eyebrow: noun + " " + result.id.slice(0, 6) + " · " + stamp(result.expiresAt) + " 到期",
    title: reset ? "已生成重置链接" : "邀请已就绪",
    fields: [hint("请私下发送链接或单次码。关闭后无法再次查看，使用一次后失效。"),
      copy("链接", result.url, "team-link"), copy(noun + "码", result.code, "team-code"),
      !ctx.board.teamUrl && warning("当前仅支持服务器本机访问。要邀请其他机器上的成员，请先启用团队 HTTPS。")],
    actions: [status, button("完成", "check", ctx.closeModal, "primary")],
  })
}

function addAccount(ctx, roles, invitation, existing = null) {
  const { board, dialog } = ctx
  const projects = board.projects.filter(p => board.projectActions[p.id].manage)
  const kind = picker("账号类型", "kind", [["member", "空间成员"], ["guest", "访客 · 项目只读"]], "member")
  if (existing) kind.lastChild.value = existing.guest ? "guest" : "member"
  const project = picker("加入项目", "projectId", [["", "暂不加入"],
    ...projects.map(p => [p.id, projectLabel(p, board.projects)])], "", projects.length > 6)
  const role = picker("项目角色", "role", Object.entries(roles)
    .filter(([key]) => key !== "owner").map(([key, [name]]) => [key, name]), "viewer")
  const team = picker("加入团队", "teamId", [["", "暂不加入"], ...board.teams.filter(t=>!existing || !t.memberIds.includes(existing.id)).map(t => [t.id,t.name])], "", board.teams.length > 6)
  const explain = hint("")
  const preview = hint("")
  const send = submit(existing ? "确认添加" : invitation ? "生成邀请链接" : "创建成员", invitation ? "send" : null)
  function describe() {
    const guest = kind.lastChild.value === "guest"
    team.hidden = team.lastChild.disabled = guest || !invitation
    project.hidden = project.lastChild.disabled = !guest && !invitation
    project.lastChild.required = guest
    project.lastChild.options[0].text = guest ? "选择一个项目" : "暂不加入"
    role.hidden = role.lastChild.disabled = guest || !project.lastChild.value || !invitation
    send.disabled = guest && !project.lastChild.value
    if (existing && !team.lastChild.value && !project.lastChild.value) send.disabled = true
    preview.textContent = [guest ? "访客" : "工作空间成员",
      !team.hidden && team.lastChild.value && "团队 · " + team.lastChild.selectedOptions[0].text,
      !project.hidden && project.lastChild.value && "项目 · " + project.lastChild.selectedOptions[0].text + "（" +
        (guest ? "只读" : role.lastChild.selectedOptions[0].text) + "）"].filter(Boolean).join("　/　")
    if (guest) {
      explain.textContent = projects.length
        ? "访客只能查看明确授权的项目及其工单，不能派工、验收或访问工作空间资料。"
        : "你还没有可管理的项目。请先新建项目，或由项目管理员授予你管理权限。"
    } else if (!invitation) {
      explain.textContent = "请将登录信息私下交给本人。成员可以使用工作空间，项目需要另行授权。"
    } else {
      explain.textContent = team.lastChild.value
        ? "成员会继承团队在各项目的权限，另选的项目角色会叠加生效。"
        : role.hidden ? "仅加入工作空间，暂时看不到已有项目。" : roles[role.lastChild.value][1] + "。"
    }
  }
  kind.onchange = team.onchange = project.onchange = role.onchange = describe
  describe()
  dialog({
    title: existing ? "添加到团队或项目" : invitation ? "邀请成员" : "新建成员", eyebrow: existing?.name || invitation && "一次有效 · 24 小时内",
    fields: [existing ? hint("使用现有账号加入。这里不会修改已有的直接授权。") : invitation ? hint("对方通过链接或邀请码加入，并自行设置用户名和密码。") : [
      field("用户名", "name", { autocomplete: "off" }),
      field("登录密码", "password", { type:"password", autocomplete:"new-password", minLength:8, maxLength:128,
        placeholder:"至少 8 位字符" })], !existing && kind, team, h("div", "team-pair", project, role), invitation && preview, explain],
    watch: b => [b.teams, b.projectActions],
    actions: [send],
    onSubmit(values) {
      const guest = existing ? existing.guest : values.get("kind") === "guest"
      const data = invitation ? {} : {name:values.get("name"), password:values.get("password")}
      if (guest) Object.assign(data, {guest:true, projectId:values.get("projectId"), role:"viewer"})
      else if (invitation) {
        if (values.get("teamId")) data.teamId = values.get("teamId")
        if (values.get("projectId")) Object.assign(data, { projectId: values.get("projectId"), role: values.get("role") })
      }
      if (existing) return {path:"/users/"+existing.id+"/join",data,success:"已添加现有成员"}
      return invitation ? { path: "/invitations", data, after: result => linkReceipt(ctx, result, false) }
        : {path:"/users", data, success:guest ? "已添加只读访客" : "已创建成员"}
    },
  })
}

function memberActions(ctx, user, roles) {
  const { dialog } = ctx
  const actions = {
    reset: ["重置密码", "原密码和所有登录会话立即失效。请将 30 分钟内有效的单次链接私下交给本人。", "生成重置链接"],
    revoke: ["退出全部会话", "该成员需要在所有浏览器重新登录，原密码仍可使用。", "全部退出"],
    disable: ["停用账号", "立即退出所有会话并暂停全部项目权限。未启动的派工会取消，已运行的任务可能仍在执行。请先交接由此人单独管理的项目。", "确认停用"],
    enable: ["启用账号", "恢复原有个人授权和当前团队权限。已取消的派工不会自动恢复。", "确认启用"],
  }
  function confirm(operation) {
    const [title, info, label] = actions[operation]
    dialog({
      title, eyebrow: user.name, fields: [operation === "disable" ? warning(info) : hint(info)],
      watch: b => b.users.find(u => u.id === user.id),
      actions: [submit(label, null, "", operation === "disable" ? "danger" : "primary")],
      onSubmit: () => ({ path: "/users/" + user.id + "/" + operation, data: {},
        after: operation === "reset" ? result => linkReceipt(ctx, result, true) : undefined,
        success: operation === "reset" ? "" : "账号操作已完成" }),
    })
  }
  if (user.disabled) return confirm("enable")
  const roleChange = (role,label) => button([label,icon("right")],"person",()=>dialog({
    title:label,eyebrow:user.name,watch:b=>[b.user,b.users.find(u=>u.id===user.id)],
    fields:[role==="owner" ? warning("对方将成为唯一的工作空间所有者。你将保留空间管理员身份。")
      : hint(role==="admin" ? "允许管理成员、团队和工作空间设置。" : "移除空间管理权限，未使用的邀请会失效。"),
      hint("对方需要重新登录。项目权限、私人对话和资源所有权均保持不变。")],
    actions:[submit("确认"+label)],
    onSubmit:()=>({path:"/users/"+user.id+"/role",data:{role},success:"空间角色已更新"})
  }),"member-option","role-"+role)
  dialog({
    eyebrow: "成员管理", title: user.name,
    fields: [h("div", "member-tools",
      button(["添加到团队或项目",icon("right")],"plus",()=>addAccount(ctx,roles,true,user),"member-option","member-join"),
      ctx.board.user.workspaceOwner && !user.guest && [user.admin ? roleChange("member","设为普通成员") : roleChange("admin","设为空间管理员"),roleChange("owner","交接所有权")],
      !user.admin && [["reset", "lock"], ["revoke", "exit"], ["disable", "person"]]
      .map(([key, glyph]) => button([actions[key][0], icon("right")], glyph, () => confirm(key), "member-option", "member-" + key)))],
  })
}

function invitations(ctx, roles) {
  const { board, dialog } = ctx
  const name = (items, key) => items.find(item => item.id === key)?.name
  function cancel(entry) {
    dialog({
      title: "撤销链接", fields: [hint("已分享的链接和单次码会立即失效。")],
      actions: [submit("确认撤销", null, "", "danger")],
      onSubmit: () => ({ path: "/invitations/" + entry.id + "/revoke", data: {}, success: "链接已撤销" }),
    })
  }
  const pending = board.invitations ?? []
  if (!pending.length) return null
  return [block("待使用的链接", "链接仅在生成时显示。未能送达时，可撤销后重新生成。"),
    h("div", "panel row-group", pending.map(entry => {
      const label = entry.target ? "重置密码 · " + name(board.users, entry.target)
        : [entry.guest && "访客", name(board.teams, entry.teamId), name(board.projects, entry.projectId), roles[entry.role]?.[0]].filter(Boolean).join(" · ")
      return listRow(entry.target ? "lock" : "send", label || "仅加入工作空间",
        "编号 " + entry.id.slice(0, 6) + " · " + stamp(entry.expiresAt) + " 到期",
        button("撤销", null, () => cancel(entry), "light"))
    }))]
}

export function memberDirectory(ctx, roles, configure) {
  const { board } = ctx
  const people = board.users.map(user => {
    const own = user.id === board.user.id
    const teams = board.teams.filter(t => t.memberIds.includes(user.id))
    return h("div", "list-row team-member", avatar(user),
      h("div", "grow", h("strong", "", user.name, own && h("small", "", "本人")),
        h("p", "hint", user.guest ? "仅限授权项目 · 只读" : teams.map(t => t.name).join("、") || "未加入团队")),
      badge(user.disabled ? "已停用" : user.workspaceOwner ? "空间所有者" : user.admin ? "空间管理员" : user.guest ? "访客" : "成员", user.disabled ? "failed" : user.admin ? "green" : ""),
      !own && (!user.admin || board.user.workspaceOwner) ? button(user.disabled ? "启用" : "管理", null, () => memberActions(ctx, user, roles), "light")
        : h("span", "team-spacer"))
  })
  return [h("div", "team-view",
    h("div", "page-heading", h("h1", "", "成员与团队"),
      h("div", "actions", button("新建成员", "person", () => addAccount(ctx, roles, false), "light", "new-user"),
        button("邀请成员", "plus", () => addAccount(ctx, roles, true), "primary", "invite-member"))),
    h("div", "team-scope", icon("lock"), board.teamUrl
      ? h("span", "", "团队访问", h("strong", "", board.teamUrl))
      : h("span", "", "仅本机访问", h("strong", "", "启用团队 HTTPS 后可从其他机器加入"))),
    block("空间成员 · " + people.length, "新成员只会看到已获授权的项目。"),
    h("div", "panel row-group", people),
    invitations(ctx, roles),
    block("团队 · " + board.teams.length, "每个项目单独授权，同一团队可在不同项目承担不同角色。",
      button("新建团队", "plus", () => configure(), "light", "new-team")),
    h("div", "team-grid", board.teams.map(team => h("div", "panel team-tile",
      h("div", "row", icon("group"), h("strong", "grow", team.name),
        tool("编辑" + team.name, "edit", () => configure(team))),
      h("div", "team-people", board.users.filter(u => team.memberIds.includes(u.id)).slice(0, 5).map(u => avatar(u)),
        hint(team.memberIds.length + " 位成员"))))),
    !board.teams.length && hint("按部门或协作小组创建团队，即可一次为多人授权。"))]
}
