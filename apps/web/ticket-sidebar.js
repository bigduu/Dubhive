import { button, h, hint, tool } from "./ui.js"
import { dismiss, popup } from "./popup.js"

const names = {
  properties:"属性", workflow:"智能体与工作流", planning:"计划与标签", relations:"关系",
  artifacts:"交付物", execution:"执行环境", metadata:"元数据",
}

export function ticketSidebar(ctx, groups) {
  const { sidebarOrder, ticketSidebar } = ctx.board.preferences
  const original = ticketSidebar ?? {order:sidebarOrder, hidden:[]}
  const content = h("div", "issue-sections")
  const render = ({order, hidden}) => {
    content.replaceChildren(...order.filter(k => !hidden.includes(k) && groups[k].length)
      .map(k => h("section", {className:"issue-section","aria-label":names[k],"data-section":k}, groups[k])))
  }
  render(original)
  const settings = tool("自定义侧边栏", "settings", null, "customize-sidebar")
  const rows = h("div","sidebar-choices")
  let layout, dragging
  function change(key, to) {
    if (to < 0 || to >= layout.order.length) return
    layout.order.splice(layout.order.indexOf(key),1)
    layout.order.splice(to,0,key)
    draw()
    rows.children[to].querySelector(".grip").focus()
  }
  function entry(key, index) {
    const required = key === "properties"
    const handle = tool("移动" + names[key], null, null)
    handle.classList.add("grip")
    handle.title = "拖动或使用上下方向键调整顺序"
    handle.onkeydown = e => {
      if (!["ArrowUp","ArrowDown"].includes(e.key)) return
      e.preventDefault()
      change(key, index + (e.key === "ArrowUp" ? -1 : 1))
    }
    const toggle = button(null,null,() => {
      layout.hidden = layout.hidden.includes(key) ? layout.hidden.filter(k => k !== key) : [...layout.hidden,key]
      toggle.setAttribute("aria-checked", String(!layout.hidden.includes(key)))
      render(layout)
    }, "sidebar-switch")
    toggle.setAttribute("role","switch")
    toggle.setAttribute("aria-label",names[key])
    toggle.setAttribute("aria-checked",String(!layout.hidden.includes(key)))
    toggle.disabled = required
    const row = h("div", {className:"sidebar-choice", draggable:true, "data-key":key},
      handle, h("span","grow",names[key]), required ? hint("始终显示") : !groups[key].length && hint("本单暂无"), toggle)
    row.ondragstart = e => { dragging = key; e.dataTransfer.setData("text/plain",key) }
    row.ondragend = () => { dragging = null }
    row.ondragover = e => {
      if (!dragging) return
      e.preventDefault()
      row.classList.toggle("before",layout.order.indexOf(dragging)>index)
      row.classList.add("drop")
    }
    row.ondragleave = e => { if (!row.contains(e.relatedTarget)) row.classList.remove("drop") }
    row.ondrop = e => {
      e.preventDefault()
      if (dragging) change(dragging,index)
      dragging = null
    }
    return row
  }
  function draw() {
    rows.replaceChildren(...layout.order.map(entry))
    render(layout)
  }
  const reset = button("恢复默认","refresh",() => {
    layout = {order:[...sidebarOrder], hidden:[]}
    draw()
  },"quiet")
  const save = button("保存", "check", () => {
    dismiss()
    ctx.preference("ticketSidebar",layout,save)
  },"primary","save-sidebar")
  const menu = h("div","sidebar-settings",
    h("div","row",h("strong","grow","侧边栏"),reset),rows,
    hint("拖动或用 ↑ ↓ 调整顺序。仅影响你在所有工单中的显示。"),
    h("div","row",h("span","grow"),button("取消",null,dismiss,"quiet"),save))
  const control = popup(settings, menu,"end")
  const open = settings.onclick
  settings.onclick = () => {
    if (menu.hidden) {
      layout = structuredClone(original)
      draw()
    }
    open()
  }
  new MutationObserver(() => { if (menu.hidden) render(original) }).observe(menu,{attributes:true,attributeFilter:["hidden"]})
  return h("aside", "properties issue-side", h("header","row",h("h2","grow","属性"),control),content)
}
