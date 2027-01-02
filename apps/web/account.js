import { bindCommandForm, formError } from "./form-kit.js"
import { button, field, h, hint, icon, submit } from "./ui.js"

// Codes never enter a request target, page title or saved application state.
export function readAccountLink() {
  const match = /^#(invite|reset)=([\w-]{43})$/.exec(location.hash)
  if (!match) return null
  history.replaceState(history.state, "", location.pathname + location.search)
  return { mode: match[1], code: match[2] }
}

const password = (label, name, current = false) => field(label, name, {
  type: "password", minLength: 8, maxLength: 128, placeholder: current ? "输入密码" : "至少 8 位字符",
  autocomplete: current ? "current-password" : "new-password",
})

export function accountForm({ setup, localSetupRequired, link, existing, mutate }) {
  const form = h("form", { id: "login" })
  if (localSetupRequired) {
    form.append(h("h1", "", "等待空间初始化"), hint("请先在服务器本机设置首位管理员，再回来登录。"),
      button("重新检查", "refresh", () => location.reload(), "primary"))
    return form
  }
  const screens = {
    login: ["登录枢巢", "使用工作空间分配的账号继续。", "登录", "/login"],
    setup: ["初始化工作空间", "创建首个管理员账号，用于管理本空间的成员和团队。", "创建并进入", "/setup"],
    invite: ["加入工作空间", "为自己设置登录名和密码，接受邀请后即可进入。", "接受邀请", "/invitations/accept"],
    reset: ["重置密码", "为重置链接所对应的账号设置新密码。", "重置并登录", "/account/reset"],
  }
  function render(mode) {
    const [title, text, action, path] = screens[mode]
    const code = mode === link?.mode && link.code
    const joining = mode === "invite" || mode === "reset"
    const fail = formError()
    const fields = h("fieldset", "", h("h1", "", title), hint(text),
      existing && hint("当前已登录「" + existing.name + "」。继续后将切换账号。"),
      joining && (code ? h("div", "auth-received", icon("check"), "已读取" + (mode === "invite" ? "邀请" : "重置") + "码")
        : field(mode === "invite" ? "邀请码" : "重置码", "code", { autocomplete: "one-time-code", placeholder: "粘贴管理员发来的单次码" })),
      mode !== "reset" && field("用户名", "name", { placeholder: "输入用户名", maxLength: 100, autocomplete: "username" }),
      password(mode === "reset" ? "新密码" : "密码", "password", mode === "login"),
      mode !== "login" && password("确认密码", "confirm"),
      fail, submit(action, "arrow"),
      !setup && h("div", "auth-links", mode === "login" ? [
        button("使用邀请码", null, () => render("invite"), "quiet", "join-space"),
        button("重置密码", null, () => render("reset"), "quiet", "reset-password"),
      ] : button(existing ? "返回原账号" : "返回登录", "back", () => existing ? location.reload() : render("login"), "quiet")))
    form.replaceChildren(fields)
    bindCommandForm(form, { fields, fail, mutate, onSubmit(values) {
      const data = Object.fromEntries(values)
      if (mode !== "login" && data.password !== data.confirm) throw Error("两次输入的密码不一致。")
      delete data.confirm
      if (joining) data.code = code || data.code.trim()
      return { path, data }
    } })
    form.querySelector("input")?.focus()
  }
  render(setup ? "setup" : link?.mode ?? "login")
  return form
}

export function accountDialog({ board: b, dialog, navigate }) {
  const change = () => dialog({
    title: "修改密码", eyebrow: b.user.name, fields: [
      password("当前密码", "currentPassword", true), password("新密码", "password"), password("确认新密码", "confirm"),
      hint("保存后，其他浏览器需要重新登录。"),
    ],
    actions: [submit("保存新密码")],
    onSubmit(values) {
      const { currentPassword, password, confirm } = Object.fromEntries(values)
      if (password !== confirm) throw new Error("两次输入的新密码不一致。")
      return { path: "/account/password", data: { currentPassword, password }, success: "已修改密码" }
    },
  })
  const revoke = () => dialog({
    title: "退出全部会话", eyebrow: b.user.name,
    fields: [hint("所有浏览器都需要重新登录。已开始的任务会继续执行。")],
    actions: [submit("全部退出", "exit", "", "danger")], onSubmit: () => ({ path: "/account/revoke", data: {} }),
  })
  dialog({
    title: b.user.name, fields: [hint(b.user.guest ? "项目访客 · 只读" : b.user.admin ? "空间管理员" : "空间成员"),
      button("个人设置","settings",()=>navigate("preferences"),"light","account-preferences"),
      h("div", "actions", button("修改密码", "lock", change, "light"), button("退出全部会话", "exit", revoke, "light")),
      hint("退出当前会话后，已开始的任务会继续执行。")],
    actions: [submit("退出登录", "exit")], onSubmit: () => ({ path: "/logout", data: {} }),
  })
}

function brand() {
  return h("div", "brand", icon("logo"), h("strong", "", "Dubhive"), h("span", "", "枢巢"))
}

export function renderLogin(session, options) {
  const form = accountForm(options)
  session.replaceChildren(h("div", "login-layout",
    h("div", "login-cover", brand(), h("div", "cover-art", icon("hive")),
      h("div", "cover-copy", h("h2", "", "和团队、智能体一起工作。"),
        h("p", "", "从一张工单开始，分配任务、跟进进度、验收交付。"))),
    h("div", "login-side", form)))
}
