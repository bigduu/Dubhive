import { h, hint, icon, tool } from "./ui.js"

export function guideStep(number, title, ...contents) {
  return h("section","guide-step",
    h("span","step-count",number),
    h("div","grow",h("h3","",title),contents))
}

// Static instructions only. Expiring connection commands stay in the pairing dialog.
export function copyButton(label, source, id) {
  const button = tool(label, "copy", async () => {
    const value = source.textContent
    try {
      await navigator.clipboard.writeText(value)
      if (!button.isConnected || value !== source.textContent) return
      button.replaceChildren(icon("check"))
      feedback("已复制")
    } catch {
      if (!source.isConnected) return
      window.getSelection()?.selectAllChildren(source)
      feedback("请手动复制选中的内容")
    }
  }, id)
  button.classList.add("guide-copy")
  const status = h("span",{className:"copy-feedback",role:"status"})
  let timer
  function feedback(message) {
    clearTimeout(timer)
    button.title = message
    button.append(status)
    status.textContent = message
    timer = setTimeout(() => {
      button.title = label
      button.replaceChildren(icon("copy"))
    }, 1800)
  }
  return button
}

export function command(description, text) {
  const code = h("code",{dir:"ltr",translate:false},text)
  return h("div","guide-command",h("div","grow",hint(description),code),copyButton("复制命令",code))
}
