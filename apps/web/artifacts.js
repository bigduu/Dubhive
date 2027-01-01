import { ticketCode } from "./ticket-code.js"
import { contextRoot, ticketUrl } from "./workspace-context.js"
import { button, h, hint, icon, select, stamp, submit } from "./ui.js"

const source = { upload:"附件", delivery:"交付", check:"QA" }
const size = n => n < 1024 ? n + " B" : (n / 1024).toFixed(1) + " KiB"
const byTicket = (ctx, ticket) => ctx.board.artifacts.filter(f => f.ticketId === ticket.id)
const path = (ctx, file) => "/api" + contextRoot(ctx.board.projectId) + "/tickets/" + file.ticketId + "/artifacts/" + file.id
const label = (f, shortHash = true) => [
  f.generation && "第 " + f.generation + " 轮", f.actorName,
  f.kind === "check" && (f.exitCode === 0 ? "测试通过" : "未通过 · 退出码 " + f.exitCode),
  shortHash && f.head?.slice(0, 8),
].filter(Boolean).join(" · ")

function download(ctx, file, full = false) {
  return h("a", { className: full ? "light" : "tool", title:"下载 " + file.name,
    "aria-label":"下载 " + file.name, href:path(ctx, file), download:file.name },
    icon("download"), full && "下载")
}

function upload(ctx, ticket) {
  const op = crypto.randomUUID()
  const deliveries = ctx.board.assignments.filter(a => a.ticketId === ticket.id && a.completedAt && a.summary).reverse()
  const options = [["", "工单附件"], ...deliveries.map(a => [a.id,
    ["第 " + a.generation + " 轮", a.submitterName || a.botName, a.git?.head?.slice(0, 8)].filter(Boolean).join(" · ")])]
  const input = h("input", { type:"file", accept:".txt,.md,.log,.csv,.json,.patch,.diff,.png,.jpg,.jpeg", required:true })
  const action = submit("上传", "up")
  const feedback = hint("单个文件最多 1 MiB。支持文本、Markdown、日志、CSV、JSON、补丁、PNG 和 JPEG。")
  let base64
  action.disabled = true
  input.onchange = () => {
    action.disabled = true
    const file = input.files[0]
    if (!file || !file.size || file.size > 1024 * 1024) {
      feedback.textContent = "请选择非空文件，单个文件最多 1 MiB。"
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (file !== input.files[0]) return
      base64 = reader.result.slice(reader.result.indexOf(",") + 1)
      action.disabled = false
      const previous = byTicket(ctx, ticket).filter(f => f.kind === "upload" && f.name === file.name.trim().normalize())
      feedback.textContent = size(file.size) + (previous.length ? " · 将新增同名版本并保留历史文件" : "")
    }
    reader.onerror = () => { feedback.textContent = "无法读取文件，请重新选择。" }
    reader.readAsDataURL(file)
  }
  const chosen = deliveries.some(a => a.id === ticket.assignmentId) ? ticket.assignmentId : ""
  ctx.dialog({
    title:"上传附件", eyebrow:ticketCode(ticket.number), className:"artifact-upload",
    fields:[h("label","field","选择文件",input),feedback,
      ...(deliveries.length ? [select("关联到","assignmentId",options,chosen,false)] : []),
      hint("对所有能查看这张工单的成员可见。文件不会自动发送给智能体。")],
    actions:[action],
    onSubmit(data) {
      if (action.disabled || !base64) return
      return { path:"tickets/" + ticket.id + "/artifacts",
        data:{ operationId:op, name:input.files[0].name, assignmentId:data.get("assignmentId") || null, base64 },
        success:"附件已上传" }
    },
  })
}

async function renderPreview(ctx, file, host) {
  try {
    const response = await fetch(path(ctx, file), { cache:"no-store", signal:AbortSignal.timeout(12000) })
    if (!response.ok) throw new Error()
    if (file.preview === "text") {
      host.replaceChildren(h("pre","",await response.text()))
      return
    }
    const image = h("img", { alt:file.name })
    const reader = new FileReader()
    reader.onload = () => { image.src = reader.result }
    reader.onerror = image.onerror = () => host.replaceChildren(hint("无法显示这张图片。"))
    reader.readAsDataURL(new Blob([await response.arrayBuffer()], { type:file.preview }))
    host.replaceChildren(image)
  } catch {
    host.replaceChildren(hint("无法预览，请刷新后核对文件和访问权限。"))
  }
}

function preview(ctx, file, versions) {
  const content = h("div", { className:"artifact-content", "aria-live":"polite" }, hint("正在读取…"))
  const chooser = select("版本","revision",versions.map(f => [f.id,"v" + f.revision + " · " + stamp(f.createdAt)]),file.id)
  chooser.querySelector("select").onchange = e => preview(ctx, versions.find(f => f.id === e.target.value), versions)
  const copy = button("复制版本链接","copy",async () => {
    const url = ticketUrl({projectId:ctx.board.projectId, id:file.ticketId})
    url.searchParams.set("artifact", file.id)
    try {
      await navigator.clipboard.writeText(url.href)
      ctx.toast("已复制此版本链接")
    } catch {
      ctx.toast("暂时无法复制链接。")
    }
  },"quiet")
  const reference = file.head ? h("div", "artifact-reference", icon("workflow"), "提交 ", h("code", "", file.head)) : null
  ctx.dialog({ title:file.name, eyebrow:source[file.kind] + " · " + size(file.size), className:"artifact-preview",
    fields:[h("div","row",h("div","grow",label(file, false)),chooser),reference,content],
    actions:[copy,download(ctx,file,true)], init:() => renderPreview(ctx,file,content) })
}

// Preserve a selected revision when another one arrives. A deep link always
// opens the exact version and is consumed once, including on a live refresh.
function followLink(ctx, ticket, files, groups, section) {
  const url = new URL(location.href)
  const key = url.searchParams.get("artifact")
  if (!key || url.searchParams.get("ticket") !== ticket.id) return
  const file = files.find(f => f.id === key)
  requestAnimationFrame(() => {
    if (!section.isConnected || location.href !== url.href || document.querySelector("#modal[open]")) return
    url.searchParams.delete("artifact")
    history.replaceState(history.state, "", url)
    if (file) preview(ctx,file,groups.get(file.kind + "/" + file.name))
    else ctx.toast("当前工单中未找到此文件。")
  })
}

export function ticketArtifacts(ctx, ticket) {
  const section = h("section",{ id:"ticket-artifacts", tabIndex:-1, "aria-label":"交付物与附件" })
  let expanded = false, seen
  function draw(current, item) {
    const files = byTicket(current, item)
    const groups = new Map()
    for (const f of files) {
      const key = f.kind + "/" + f.name
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).unshift(f)
    }
    followLink(current,item,files,groups,section)
    const signature = JSON.stringify([files, expanded])
    if (seen === signature) return
    seen = signature
    const rows = [...groups.values()].sort(([a],[b]) =>
      b.createdAt.localeCompare(a.createdAt) || Number(b.kind === "check") - Number(a.kind === "check"))
    const canUpload = current.can("dispatch") || current.can("review")
    section.hidden = !rows.length && !canUpload
    function row(versions) {
      const f = versions[0]
      return h("div",{ className:"artifact-row", "data-artifact":f.id, "data-source":f.kind },
        button([icon(f.kind === "check" ? "terminal" : "doc"),
          h("div","grow",h("div","row",h("span","truncate",f.name),h("small","",source[f.kind])),
            h("div","truncate hint",label(f))), h("span","hint artifact-size",size(f.size))],
          null,() => preview(current,f,versions),"artifact-open"),
        versions.length > 1 && button("v"+f.revision,"history",() => preview(current,f,versions),"quiet artifact-versions"),
        download(current,f))
    }
    const list = (expanded ? rows : rows.slice(0,4)).map(row)
    section.replaceChildren(h("div","row",h("h3","", "交付物与附件"),h("span","hint grow", String(rows.length)),
      rows.length > 4 && button(expanded ? "收起" : "查看全部", null, () => {
        expanded = !expanded
        draw(current,item)
      }, "quiet"),
      canUpload && button("上传附件","plus",() => upload(current,item),"quiet","upload-artifact")),
      ...list)
  }
  section.sync = draw
  draw(ctx,ticket)
  return section
}

export function artifactShortcut(ctx, ticket) {
  const count = new Set(byTicket(ctx,ticket).map(f => f.kind + "/" + f.name)).size
  if (!count && !ctx.can("dispatch") && !ctx.can("review")) return null
  return h("div","issue-prop",h("span","hint","交付物"),
    button(count ? count + " 个文件" : "上传附件",count ? "doc" : "plus",() => {
      if (document.querySelector("#modal[open]")) ctx.closeModal()
      const section = document.querySelector("#ticket-artifacts")
      if (!count) return section.querySelector("#upload-artifact")?.click()
      section.focus({ preventScroll:true })
      section.scrollIntoView({ block:"center" })
    },"resource","artifact-shortcut"))
}
