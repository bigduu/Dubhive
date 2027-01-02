import { clientKey } from "./client-groups.js"
import { command } from "./guide-kit.js"
import { picker } from "./picker.js"
import { projectField } from "./plugin-config.js"
import { button, h, hint, icon, submit } from "./ui.js"

// A grouped Client can have multiple scoped handles. Apply each change only to
// the handle shown, including a bot-only handle with its own project binding.
export function projectPlugins(board, device) {
  if (!board.projectId || !board.permissions.includes("manage") || device.revoked) return []
  const bots = board.bots.filter(bot => bot.deviceId === device.id)
  const plugins = new Map((device.harnesses ?? []).map(plugin => [plugin.id, plugin]))
  for (const id of Object.keys(device.nativeBindings ?? {})) {
    if (!plugins.has(id)) plugins.set(id, { id, name:id })
  }
  const rows = []
  for (const [id,plugin] of plugins) {
    const field = projectField(plugin)
    const previousKey = device.nativeBindings?.[id] ?? null
    const names = bots.filter(b => (b.harnessId ?? device.defaultHarnessId) === id).map(b => b.name)
    if (!previousKey && (!field || (device.botOnly && !names.length))) continue
    const options = field && plugin.status === "ready"
      ? (device.nativeProjects ?? []).filter(item => item.harnessId === id &&
        (!item.projectId || item.projectId === board.projectId)) : []
    rows.push({ deviceId:device.id, plugin, previousKey, options, names, field })
  }
  return rows
}

function projectLabel(item, options) {
  const duplicate = options.some(other => other.key !== item.key && other.name === item.name)
  return duplicate ? item.name + " · " + item.key.slice(0,8) : item.name
}

function editor(ctx, row) {
  const { deviceId, plugin, field, previousKey, options } = row
  const current = options.find(item => item.key === previousKey)
  const choices = [["", previousKey ? "解除绑定" : "请选择原生项目"],
    ...options.map(item => [item.key,projectLabel(item,options)])]
  const select = picker(field?.label || "原生项目", "nativeProjectId", choices, current?.key, options.length > 6)
  const save = submit("保存绑定", "check")
  function sync() {
    const key = select.lastChild.value || null
    save.disabled = key === previousKey
    save.textContent = key ? "保存绑定" : previousKey ? "解除绑定" : "保存绑定"
  }
  select.onchange = sync
  sync()
  const git = plugin.capabilities?.projectSource === "git"
  const cli = "dubhive native-projects add --project " + ctx.board.projectId +
    " --plugin " + plugin.id + (git ? " --repo /absolute/path/to/repo" : " --native ID") + " --name LABEL"
  ctx.dialog({
    title:"绑定原生项目", eyebrow:plugin.name,
    fields:[
      previousKey && !current && hint("原绑定不可用。请重新选择或解除绑定。"),
      options.length > 0 ? select : hint("执行设备尚未提供可选项目。"),
      field && command(git ? "在执行设备上填写本地 Git 仓库的绝对路径，将 LABEL 换为公开名称。"
        : "在执行设备上将 ID 和 LABEL 换为原生项目编号和显示名称。", cli),
      field && git && hint("授权锁定仓库的当前提交。Client 用该提交及其历史创建独立的会话副本，发送任务前核对 OpenCode 的原生项目 ID。"),
      hint("绑定仅适用于当前项目中的这项执行授权。更换或解除绑定后，旧会话无法继续。"),
    ],
    actions: options.length || previousKey ? [save] : [button("完成",null,ctx.closeModal,"light")],
    authorized: board => {
      if (board.projectId !== ctx.board.projectId) return false
      const device = board.devices.find(d => d.id === deviceId)
      return device && projectPlugins(board,device).some(next => next.plugin.id === plugin.id &&
        next.plugin.capabilities?.projectSource === plugin.capabilities?.projectSource &&
        next.previousKey === previousKey && JSON.stringify(next.options) === JSON.stringify(options))
    },
    onSubmit: data => {
      const key = data.get("nativeProjectId") || null
      if (key === previousKey) return
      if (key && !options.some(item => item.key === key)) throw Error("请重新选择原生项目。")
      return { path:"native-projects", data:{deviceId,harnessId:plugin.id,key,previousKey},
        success:key ? "原生项目已绑定" : "已解除原生项目绑定" }
    },
  })
}

export function nativeProjects(ctx, device) {
  if (!ctx.can("manage") || device.revoked) return null
  const rows = ctx.board.devices.filter(d => clientKey(d) === clientKey(device))
    .flatMap(d => projectPlugins(ctx.board,d))
  if (!rows.length) return null
  return h("section","native-projects",h("h3","","原生项目"),
    hint("由设备所有者提供可选项目。绑定不会授予 Git 发布权限。"),
    rows.map(row => {
      const { plugin, options, previousKey, names } = row
      const current = options.find(item => item.key === previousKey)
      const status = current ? projectLabel(current,options) : previousKey ? "绑定已失效" : row.field.required ? "需绑定" : "可选"
      return button([h("span","grow",h("strong","",plugin.name),
        names.length > 0 && hint(names.join("、"))),h("span","truncate",status),icon("right")],
      "folder",()=>editor(ctx,row),"skill-history")
    }))
}
