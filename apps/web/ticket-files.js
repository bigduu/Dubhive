import { button, h, hint, tool } from "./ui.js"

// A buffer belongs to one mounted editor. No public URLs, draft storage or
// shared cache. Changing the audience invalidates the previous confirmation.
export function ticketFiles(ctx) {
  const items = []
  const files = h("div", "compose-files")
  const input = h("input", {type:"file", multiple:true, hidden:true,
    accept:".txt,.md,.log,.csv,.json,.patch,.diff,.png,.jpg,.jpeg"})
  const add = button("附件", "plus", () => input.click(), "quiet")
  add.title = "选择附件或直接粘贴截图 · 最多 4 个，共 1 MiB"
  const confirm = h("input",{type:"checkbox"})
  let destination, changed = false
  function draw() {
    files.hidden = !items.length
    files.replaceChildren(...items.map(item=>h("div","row",
      h("span","truncate grow",item.file.name), hint(item.error || (item.base64 ? Math.ceil(item.file.size/1024)+" KiB" : "读取中…")),
      tool("移除 "+item.file.name,"close",()=>{
        items.splice(items.indexOf(item),1)
        if (!items.length) changed=false
        draw()
      }))))
    if (changed && items.length) files.append(h("label","row",confirm,"确认将上述附件公开给新范围内的成员"))
  }
  function read(batch) {
    if (items.length + batch.length > 4 || [...items.map(i=>i.file),...batch].reduce((n,f)=>n+f.size,0)>1024*1024)
      return ctx.toast("最多 4 个附件，合计不能超过 1 MiB。")
    for (const file of batch) {
      const item = {file}
      items.push(item)
      const reader = new FileReader()
      reader.onload = () => { item.base64=reader.result.split(",")[1]; draw() }
      reader.onerror = () => { item.error="读取失败"; draw() }
      reader.readAsDataURL(file)
    }
    draw()
  }
  input.onchange = () => { read([...input.files]); input.value="" }
  draw()
  return {
    fields:[input,add], files,
    mount(form) {
      form.onpaste = event => {
        const batch = [...(event.clipboardData?.files || [])]
        if (batch.length) { event.preventDefault(); read(batch) }
      }
    },
    target(id) {
      if (items.length && destination!==id) { changed=true; confirm.checked=false }
      destination=id
      draw()
    },
    value() {
      if (!items.length) return
      if (changed && !confirm.checked) throw Error("所属范围已更改，请重新确认附件或移除。")
      if (items.some(i=>!i.base64)) throw Error("请等附件读取完成，或移除无效文件。")
      return {projectId:destination,files:items.map(i=>({name:i.file.name,base64:i.base64}))}
    },
  }
}
