import { button, h, hint, icon, tool } from "./ui.js"

export const settingsPages = {
  preferences: ["偏好设置", "display"],
  appearance: ["外观", "sun"],
  shortcuts: ["快捷键", "command"],
}
const actions = { search:"打开搜索", compose:"新建工单", rail:"切换导航", panel:"切换右侧栏", preferences:"打开个人设置" }
const light = matchMedia("(prefers-color-scheme: light)")
const mac = /Mac|iPhone|iPad/.test(navigator.platform)
const label = value => value ? value.replace("Mod+",mac ? "⌘ " : "Ctrl + ").replace("Shift+","⇧ ") : "已停用"
export const searchHint = b => b.preferences.shortcuts.search ? "  " + label(b.preferences.shortcuts.search) : ""

export function applyPreferences({theme, density}) {
  const root = document.documentElement
  root.dataset.theme = theme === "system" ? (light.matches ? "light" : "dark") : theme
  root.dataset.density = density
}

export function followSystem(current, render) {
  light.onchange = () => {
    if (current()?.theme === "system") {
      applyPreferences(current())
      render()
    }
  }
}

function combination(e) {
  if (e.altKey || e.metaKey && e.ctrlKey) return
  const key = e.key.toUpperCase()
  // Physical punctuation keys still work when Shift changes the character.
  const value = ({ Slash:"/", Comma:"," })[e.code] ?? (/^Digit\d$/.test(e.code) ? e.code.at(-1) : key)
  if (/^[A-Z0-9/,]$/.test(value)) return (e.ctrlKey || e.metaKey ? "Mod+" : "") + (e.shiftKey ? "Shift+" : "") + value
}

export function shortcutAction(event, board) {
  if (event.defaultPrevented || event.isComposing || event.repeat ||
      event.target.closest?.('input,textarea,select,[contenteditable=true],[role=combobox],[role=textbox]') ||
      document.querySelector('.pop-body:not([hidden]),:popover-open')) return
  const value = combination(event)
  if (!value) return
  return Object.keys(actions).find(k => board.preferences.shortcuts[k] === value)
}

function options(ctx, key, choices) {
  const selected = ctx.board.preferences[key]
  return h("div", {className:"pref-choices pref-" + key,role:"group"}, choices.map(([value, text, preview]) => {
    const item = button([preview, text, value === selected && preview && icon("check")], null,
      event => { if (value !== selected) ctx.preference(key, value, event.currentTarget) }, "pref-choice")
    item.dataset.value = value
    item.setAttribute("aria-pressed", String(value === selected))
    return item
  }))
}

const miniature = kind => h("div", {className:"pref-sample sample-" + kind,"aria-hidden":"true"},
  h("i"), h("div","", h("b"),h("b"),h("b")), kind === "preview" && h("em"))
const section = (title, description, body) => h("section", "pref-group", h("h2","",title),hint(description),body)

function keyboard(ctx) {
  const { shortcuts:keys, defaultKeys } = ctx.board.preferences
  function record(key) {
    const status = h("p",{className:"hint",role:"status"},"按下新的快捷键，按 Esc 取消。")
    const capture = button("等待按键…", null, null, "pref-key")
    capture.onkeydown = e => {
      if (e.key === "Escape" || e.key === "Tab" || e.isComposing) return
      e.preventDefault()
      const value = combination(e)
      if (!value) return
      const match = Object.keys(actions).find(other => other !== key && keys[other] === value)
      if (match) {
        status.textContent = "已用于「" + actions[match] + "」，请换一个组合。"
        return
      }
      capture.textContent = label(value)
      capture.value = value
      status.textContent = "保存后生效。"
    }
    const save = h("button",{type:"submit",className:"primary"},"保存快捷键")
    ctx.dialog({title:actions[key],eyebrow:"个人设置 / 快捷键",className:"pref-capture",
      fields:[capture,status,hint("支持字母、数字、逗号或斜杠，可同时按下 Ctrl 或 ⌘ 及 Shift。")],
      actions:[save], watch:b=>b.preferences.revision,
      init:()=>requestAnimationFrame(()=>capture.focus()),
      onSubmit:()=>{
        if (!capture.value) throw new Error("请先按下新的快捷键。")
        return preferenceCommand(ctx.board,"shortcuts",{...keys,[key]:capture.value})
      }})
  }
  const entries = Object.entries(actions).filter(([k])=>k!=="compose" || !ctx.board.user.guest)
  return h("section","pref-group",
    h("div","row",h("h2","grow","常规"),
      button("恢复默认设置","refresh",e=>ctx.preference("shortcuts",defaultKeys,e.currentTarget),"quiet","keys-reset")),
    hint("点击快捷键重新录入。输入文字或打开弹窗时不会触发全局快捷键。"),
    h("div","pref-bindings",entries.map(([key,title])=>{
      const bind = button(label(keys[key]),null,()=>record(key),"pref-key","key-"+key)
      bind.setAttribute("aria-label","修改「"+title+"」快捷键")
      const change = (value,e)=>ctx.preference("shortcuts",{...keys,[key]:value},e.currentTarget)
      return h("div","row",h("span","grow",title),
        keys[key] !== defaultKeys[key] && tool("重置「"+title+"」","refresh",e=>change(defaultKeys[key],e)),
        keys[key] && tool("停用「"+title+"」","cross",e=>change("",e)),bind)
    })))
}

export function preferenceCommand(board,key,value) {
  return {path:"/account/preferences",data:{userId:board.user.id,revision:board.preferences.revision,key,value}}
}

export function preferencePage(ctx) {
  const { tab,board } = ctx
  const body = tab === "shortcuts" ? keyboard(ctx) : tab === "appearance" ? [
    section("主题","跟随系统时，外观会随设备的浅色或深色模式切换。",
      options(ctx,"theme",[["light","浅色",miniature("light")],["dark","深色",miniature("dark")],["system","跟随系统",miniature("system")]])),
    section("信息密度","调整导航、列表和看板卡片的间距。",
      options(ctx,"density",[["compact","紧凑",miniature("compact")],["standard","标准",miniature("standard")],["comfortable","宽松",miniature("comfortable")]]))
  ] : [
    section("工单打开方式","点击工单时默认使用以下方式。按住 Shift 点击可临时切换，通知里的定位链接始终打开详情页。",
      options(ctx,"ticketOpen",[["preview","侧边栏预览",miniature("preview")],["page","详情页",miniature("page")]])),
    h("div","pref-links",["appearance","shortcuts"].map(k=>button([icon(settingsPages[k][1]),h("span","grow",settingsPages[k][0]),icon("right")],
      null,()=>ctx.navigate(k),"quiet")))
  ]
  return h("div","pref-page",h("h1","",settingsPages[tab][0]),h("p","hint","仅对 "+board.user.name+" 生效 · 自动保存到当前账号"),body)
}
