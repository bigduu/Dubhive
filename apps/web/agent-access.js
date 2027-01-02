import { formError } from "./form-kit.js"
import { sharingScope, sharingPayload } from "./agent-form.js"
import { avatar, button, h, hint, icon } from "./ui.js"

const titles = { project:"项目派工成员", private:"仅所有者", members:"指定成员" }
const ownerOf = (board, id) => id === board.user.id ? "我" :
  board.members?.find(person => person.id === id)?.name ?? "智能体所有者"

export function accessSummary(board, bot) {
  const mode = bot.access?.mode ?? "project"
  if (mode === "private" && bot.ownerId === board.user.id) return "仅自己"
  if (mode === "members" && bot.access.memberIds) {
    const names = new Map(board.members.map(person => [person.id,person.name]))
    const members = bot.access.memberIds.map(id => names.get(id) ?? "已失去派工权限")
    return [ownerOf(board, bot.ownerId), ...members].join("、")
  }
  return titles[mode]
}

// Kept only for this editor, even while changing runtime. Copying a bot or
// restoring a text draft never grants another member the original access.
export function accessEditor(board, bot, api) {
  const ownerId = bot?.ownerId ?? board.user.id
  const selected = new Set(bot?.access?.memberIds)
  let mode = bot?.access?.mode ?? "project"
  const choices = { ...titles, project:board.workspace ? "全部派工成员" : titles.project, private: ownerId === board.user.id ? "仅自己" : "仅所有者" }
  const members = board.members.filter(person => person.id !== ownerId)
  const unavailable = [...selected].filter(id => !members.some(person => person.id === id))
  const owner = ownerId === board.user.id ? "你" : ownerOf(board, ownerId)
  const share = h("input",{type:"checkbox",name:"workspaceShared",checked:!!bot?.workspaceShared})
  const chat = h("input",{type:"checkbox",name:"allowChat",checked:!!bot?.allowChat})
  const conversations = board.workspace && h("label","choice",chat,h("span","",
    h("strong","","向成员开放个人对话"),
    hint("符合调用范围的成员可以私聊，每人使用独立会话。关闭后成员旧会话不能续接。")))
  const scope = board.workspace && h("label","choice",share,h("span","",
    h("strong","","向成员开放无项目派工"),
    hint("开启后，符合调用范围的成员可在无项目工单、工作流和 Triage 中使用。关闭时只有你能派无项目工单。")))
  const info = hint("")
  const unavailableSharing = hint("")
  let sharing = { isolated:true, borrowed:false }
  const count = h("small", { "aria-live":"polite" })
  const options = h("div", { className:"agent-access-modes", role:"radiogroup", "aria-label":"调用范围" },
    Object.entries(choices).map(([value, label]) => h("label","",
      h("input", {type:"radio", name:"accessMode", value, checked:mode === value,
        onchange: () => { mode = value; update() } }),
      h("span","",label))))
  function option(person) {
    const input = h("input", { type:"checkbox", name:"accessMember", value:person.id, checked:selected.has(person.id) })
    input.onchange = update
    return { person, input, row:h("label","",avatar(person),h("span","grow truncate",person.name),input) }
  }
  const people = members.map(option)
  const message = hint("")
  message.setAttribute("role","status")
  const list = h("div","agent-access-list",people.map(p => p.row),message)
  const placeholder = board.workspace ? "搜索成员，或输入完整用户名查找" : "搜索派工成员"
  const search = h("input", { type:"search", "aria-label":placeholder, placeholder, autocomplete:"off",
    onkeydown: e => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault()
        lookup?.click()
      }
    } })
  const lookup = board.workspace ? button("查找",null,resolveMember,"light","find-agent-member") : null
  function filter() {
    const term = search.value.trim().normalize("NFC").toLocaleLowerCase()
    for (const {row,person} of people) row.hidden = !person.name.toLocaleLowerCase().includes(term)
    message.hidden = people.some(({row}) => !row.hidden)
    message.textContent = board.workspace ? "可用完整用户名查找其他工作空间成员。" :
      people.length ? "没有匹配的成员。" : "暂无其他派工成员，请先在项目中授权。"
    if (lookup) lookup.disabled = !term
  }
  search.oninput = filter
  filter()
  async function resolveMember() {
    const name = search.value.trim()
    const current = () => search.isConnected && search.value.trim() === name
    lookup.disabled = true
    try {
      const {member} = await api("/library/member",{name})
      if (!current()) return
      if (!member) throw Error("未找到可添加的成员，请核对完整用户名。")
      let entry = people.find(p => p.person.id === member.id)
      if (!entry) {
        entry = option(member)
        people.unshift(entry)
        list.prepend(entry.row)
      }
      filter()
      entry.input.focus()
    } catch (e) {
      if (current()) {
        message.textContent = e.message
        message.hidden = false
      }
    } finally {
      if (current()) lookup.disabled = false
    }
  }
  const error = formError()
  error.textContent = board.workspace ? "请至少选择一名工作空间成员，或更改调用范围。" : "请至少选择一名派工成员，或更改调用范围。"
  const panel = h("div","agent-access-picker",
    (lookup || people.length > 6) && h("div","row",h("label","search grow",icon("search"),search),lookup),
    list,
    unavailable.length > 0 && hint(unavailable.length + (board.workspace ? " 名成员已停用，保存时从名单移除。" : " 名成员已失去派工权限，保存时从名单移除。")),error)
  const ids = () => people.filter(p => p.input.checked).map(p => p.person.id)
  function update() {
    if (board.workspace) {
      const { isolated } = sharing
      share.disabled = chat.disabled = !isolated || mode === "private"
      if (share.disabled) share.checked = chat.checked = false
      scope.hidden = conversations.hidden = !isolated
      unavailableSharing.hidden = isolated
    }
    error.hidden = true
    panel.hidden = mode !== "members"
    count.textContent = panel.hidden ? "" : "已选 " + ids().length + " 人"
    info.textContent = mode === "project" ? board.workspace ? "在获授权的项目内，所有派工成员都可调用。" : "项目中有派工权限的成员可以通过对话、工单和工作流调用。" :
      (mode === "private" ? "仅限" + owner + "调用。" : owner + "和下列选中的成员可以调用。") +
      (board.workspace ? "项目内仍需单独授权，调用范围不改变工单和交付物的可见性。" : "仍需项目派工权限。项目工单和交付物沿用原有可见范围。")
  }
  update()
  const field = h("section","studio-section",h("div","row",h("h3","grow","调用权限"),count),
    h("div","studio-card agent-access",options,info,panel,board.workspace && unavailableSharing,scope,conversations))
  const limited = hint("使用他人授权的资源，仅限自己调用。保存后不能授权给成员或项目。")
  limited.hidden = true
  return {
    fields:[field,limited],
    setResources(device, pins, plugin) {
      if (!board.workspace) return
      sharing = sharingScope(board, device, pins)
      const projectOnly = plugin?.capabilities?.nativeProject === "required"
      if (projectOnly) sharing.isolated = false
      field.hidden = sharing.borrowed
      limited.hidden = !sharing.borrowed
      unavailableSharing.textContent = projectOnly ? "此插件必须绑定原生项目，仅可在已授权的项目内使用。" :
        device ? "此执行环境不支持隔离。更换执行环境后可使用无项目派工与个人对话。" :
        "绑定支持隔离的执行环境后，可开启派工和对话共享。"
      update()
    },
    payload() {
      const memberIds = mode === "members" ? ids() : []
      if (!sharing.borrowed && mode === "members" && !memberIds.length) {
        error.hidden = false
        error.scrollIntoView({block:"center"})
        return null
      }
      return sharingPayload(board.workspace, sharing, { mode, memberIds }, share.checked, chat.checked)
    },
  }
}
