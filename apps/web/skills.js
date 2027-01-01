import { activeClients } from "./client-groups.js"
import { packageFiles, lengthOf, downloadPack } from "./skill-package.js"
import { badge, block, button, empty, field, h, hint, icon, stamp, submit, tool } from "./ui.js"

// Preview local files before publishing a project version.
function metadata(text) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? ""
  const line = key => header.split(/\r?\n/).find(l => l.startsWith(key+":"))?.slice(key.length+1)
    .trim().replace(/^(['"])(.*)\1$/, "$2") ?? ""
  return { name: line("name") || /^#\s+(.+)$/m.exec(text)?.[1] || "", description: line("description") }
}

export const versionOf = (board, ref) => board.projectSkills?.find(s=>s.id===ref.id)?.versions.find(v=>v.revision===ref.revision)
function address(item, revision) {
  const url = new URL(location.href)
  if (item) url.searchParams.set("skill", item.key)
  else url.searchParams.delete("skill")
  if (revision) url.searchParams.set("revision", revision)
  else url.searchParams.delete("revision")
  return url
}

export function editor(ctx, current, source = current, importing = false) {
  const label = field("名称", "name", { maxLength: 120, placeholder: "例如，发布前检查", value: source?.name ?? "" })
  const description = field("适用场景", "description", { optional: true, maxLength: 500,
    placeholder: "告诉成员何时使用这份指引", value: source?.description ?? "" })
  const text = field("指引正文 · Markdown", "text", { rows: 11, value: source?.text ?? "",
    placeholder: "写下具体步骤、需要收集的证据和输出格式。这里只保存文字。" })
  const count = hint("")
  const references = packageFiles(source)
  const file = h("input", { type:"file", accept:".md,.json,text/markdown", "aria-label":"选择 SKILL.md" })
  const note = h("p", { className:"hint", role:"status" })
  const action = submit(current ? "保存新版本" : ctx.workspace ? "创建 Skill" : "创建项目 Skill", "check")
  const counter = () => {
    const size = [...text.lastChild.value].length
    count.textContent = size + " / 12,000"
    text.lastChild.setCustomValidity(size > 12000 ? "正文超过 12,000 个字符。" : "")
  }
  text.oninput = counter
  counter()
  file.onchange = async () => {
    const entry = file.files[0]
    if (!entry) return
    action.disabled = true
    try {
      const pack=/\.json$/i.test(entry.name)
      if (pack ? entry.size>196608 : !/\.md$/i.test(entry.name) || entry.size>49152)
        throw new Error("请选择不超过 48 KiB 的 Markdown 或 192 KiB 的项目 Skill 包。")
      const raw = new TextDecoder("utf-8", { fatal:true }).decode(await entry.arrayBuffer())
      if (!raw.trim() || raw.includes("\0")) throw new Error("文件中没有可用的 Markdown 正文。")
      const meta = pack ? JSON.parse(raw) : metadata(raw)
      if (pack && (meta?.format!=="dubhive.skill.v1" || typeof meta.name!=="string" ||
        typeof meta.description!=="string" || typeof meta.text!=="string")) throw new Error("无法识别此 Skill 包。")
      if(pack || !current) references.set(pack?meta.files:[])
      label.lastChild.value = [...meta.name].slice(0,120).join("")
      description.lastChild.value = [...meta.description].slice(0,500).join("")
      text.lastChild.value = pack ? meta.text : raw
      note.textContent = ctx.workspace ? "已在本地读取。请核对后保存到工作空间。" : "已在本地读取。请先核对内容，保存后项目成员才能看到。"
      counter()
    } catch (err) {
      file.value = ""
      note.textContent = err instanceof TypeError ? "请选择 UTF-8 编码的 Markdown 文件。" : err.message
    } finally { action.disabled = false }
  }
  let pending, last, savedId
  ctx.dialog({
    title: importing && !current ? "导入 SKILL.md" : (current ? "编辑" : "新建") + (ctx.workspace ? "工作空间" : "项目") + " Skill",
    className: "skill-editor", wide: true,
    fields: [importing && h("div", "skill-file", hint(current ? "选择新的源文件，核对后保存新版本。Markdown 保留原参考文件，JSON 包替换全部内容。" : "选择 SKILL.md 或导出的项目 Skill 包（JSON）"),file, note), label, description, text,
      h("div", "row", hint(ctx.workspace ? "授权项目会收到只读版本。请移除密钥、私人信息和不受信的指令。" : "所有项目成员都能查看历史版本。请移除密钥、私人信息和不受信的指令。"), count),
      references.field,
      current && hint("保存后，已绑定的智能体仍使用原版本。请在智能体中手动升级。")],
    actions: [action],
    watch: b=>b.projectSkills?.find(s=>s.id===current?.id)?.revision,
    onSubmit: data => {
      const body = {...Object.fromEntries(data),files:references.value()}
      if (current) Object.assign(body,{ id:current.id,revision:current.revision })
      const signature = JSON.stringify(body)
      if (signature!==last) { last = signature; pending = crypto.randomUUID() }
      const command = {path:"skills",data:{ ...body,operationId:pending }}
      if (ctx.workspace) return { ...command,success:"工作空间 Skill 已保存",
        after:saved=>{savedId=saved.id},reopen:fresh=>fresh.showResource("skill",savedId) }
      return { ...command, success:"项目 Skill 已保存",
        after: saved => {
          const url = address({key:saved.id})
          if (!current) history.pushState({}, "", url)
          else history.replaceState(history.state, "", url)
        } }
    },
  })
}

function records(b) {
  const project = (b.projectSkills ?? []).map(skill => ({ ...skill, key:skill.id,
    users:b.bots.filter(bot=>bot.projectSkills?.some(ref=>ref.id===skill.id)) }))
  const local = b.devices.filter(d=>!d.revoked && !d.botOnly).flatMap(device=>device.skills.map(skill => ({
    ...skill, device, key:device.id+"/"+skill.id, users:b.bots.filter(bot=>bot.deviceId===device.id &&
      bot.skills.some(s=>s.id===skill.id && s.version===skill.version)) })))
  return [...project,...local]
}

function source(item) {
  if (item.device) return "设备本地"
  if (item.botOnly) return "智能体专用"
  return item.shared ? "工作空间授权" : "项目内创建"
}

function description(item) {
  if (item.device) return item.device.name
  if (item.botOnly) return item.users.length ? "仅限 "+item.users.map(bot=>bot.name).join("、")+" 使用" : "随智能体授权"
  return item.description || (item.shared ? "固定版本 · 只读" : "项目指引")
}

function detail(ctx, item, studio, back) {
  const selected = Number(new URL(location.href).searchParams.get("revision"))
  const version = item.versions?.find(v=>v.revision===selected) ?? item.versions?.at(-1)
  const title = version?.name ?? item.name
  const device = item.device
  const old = version && item.revision!==version.revision
  const use = bot => studio(ctx, device ? { deviceId: device.id, deviceSkill:item, bot }
    : { projectSkill:{ id:item.id, revision:version.revision }, bot })
  const manageable = ctx.can("manage")
  const editable = manageable && !item.shared && item.canEdit!==false
  const assign = () => {
    const bots = ctx.board.bots.filter(b=>!b.shared && b.canEdit!==false && (!device || b.deviceId===device.id))
    if (!bots.length) return use()
    ctx.dialog({title:"将「"+title+"」用于智能体", fields:[hint("选定后进入配置，确认版本并保存才会生效。"),
      button("新建智能体","plus",()=>use(),"light","skill-new-agent"),
      h("div","results",bots.map(b=>button([b.name, item.users.includes(b) && badge("已绑定")],"bot",()=>use(b),"result")))]})
  }
  function switchVersion(revision) {
    history.replaceState(history.state, "", address(item,revision))
    ctx.redraw()
  }
  const download = () => {
    const href = URL.createObjectURL(new Blob([version.text],{type:"text/markdown;charset=utf-8"}))
    h("a",{download:"SKILL.md",href}).click()
    setTimeout(()=>URL.revokeObjectURL(href),5000)
  }
  return h("section",{id:"skill-detail"},
    h("div","row skill-top",button("全部 Skill","back",back,"quiet","skill-back"),h("span","grow"),
      version && button("下载版本包","download",()=>downloadPack(version),"quiet","download-skill-package"),
      version && tool("下载此版本的 SKILL.md","download",download),
      editable && version && !old && button("从文件更新","refresh",()=>editor(ctx,item,version,true),"quiet","refresh-skill"),
      editable && version && button(old?"以此为基础编辑":"编辑","edit",()=>editor(ctx,item,version),"light","edit-skill"),
      manageable && !item.botOnly && button("用于智能体","bot",assign,"primary","use-skill")),
    h("div","skill-split",h("article","skill-body",
      h("h1","",title),h("div","row",badge(source(item)),
        badge(device?item.version:"v"+version.revision),version && hint(stamp(version.createdAt)),old && button("查看最新版",null,()=>switchVersion(null),"quiet")),
      version?.description && h("p","prose",version.description),
      version ? [h("pre","skill-text",version.text),
        version.files?.length && h("section","",h("h3","","参考文件 · "+version.files.length),
          version.files.map(f=>h("details","skill-reference",h("summary","",f.path),h("pre","kb-text",f.text))))] : [
        h("h3","","本地指引"), hint("正文保留在 "+device.name+"，只在派工时由该设备读取。"),
        command(ctx,"核对本机登记信息","./dubhive skills inspect "+item.id),
        button("查看 CLI 用法","terminal",()=>ctx.navigate("cli"),"light")]),
    h("aside","skill-aside",
      device ? [h("h3","","来源"),button(device.name,"device",()=>ctx.openResource("devices","device",device.id),"quiet"),hint(device.online?"在线":"离线")] :
      [h("h3","","版本历史"), item.versions.toReversed().map(v=>h("button",{
        type:"button",className:"skill-history","aria-pressed":version===v,"data-rev":v.revision,onclick:()=>switchVersion(v.revision)},
        "v"+v.revision, h("span","grow",stamp(v.createdAt)),version===v && icon("check")))],
      h("h3","","已绑定智能体 · "+item.users.length),
      item.users.length ? item.users.map(bot=>{
        const ref = bot.projectSkills?.find(s=>s.id===item.id)
        const link = button([h("span","truncate grow",bot.name), !device && badge("v"+ref.revision)],"bot",
          ()=>ctx.openResource("bots","agent",bot.id),"skill-history")
        return link
      }) : hint("还没有智能体选用这份指引。"),
      item.botOnly ? hint("随智能体一并授权，不能分配给其他智能体。") : item.shared ? hint("工作空间授权的版本为只读。源指引更新后，需重新授权才能使用新版本。") : version && hint("更新 Skill 后，智能体继续使用已选版本。"))))
}

export function skills(ctx, studio) {
  const list = records(ctx.board), manage = ctx.can("manage")
  const key = new URL(location.href).searchParams.get("skill")
  function open(entry) {
    const url = address(entry)
    if (entry) history.pushState({fromSkills:true}, "", url)
    else if (history.state?.fromSkills) return history.back()
    else history.replaceState(history.state, "", url)
    ctx.redraw()
    document.querySelector("#page").scrollTop=0
  }
  if (key) {
    const entry = list.find(x=>x.key===key)
    return [entry ? detail(ctx,entry,studio,()=>open()) : empty("skill","本项目没有这份 Skill","设备授权或项目可能已变化。",
      button("全部 Skill","back",()=>open()))]
  }
  const state = ctx.filters.skillList ??= {source:"all",term:""}
  const rows = h("div","skill-directory")
  const tabs = h("div","skill-tabs")
  const search = h("input",{ type:"search", name:"skillSearch", placeholder:"搜索 Skill 或设备",
    "aria-label":"搜索 Skill 或设备",value:state.term })
  function draw() {
    const visible = list.filter(item => (state.source==="all" || (item.device?"local":item.shared?"workspace":"project")===state.source)
      && [item.name,item.description,item.device?.name,item.id].join(" ").toLowerCase().includes(state.term.trim().toLowerCase()))
    for (const el of tabs.children) el.setAttribute("aria-pressed", el.value===state.source)
    rows.replaceChildren(...(visible.length ? visible.map(row) : [noResults()]))
  }
  function row(item) {
    return h("button",{type:"button",className:"skill-row","data-skill":item.key,onclick:()=>open(item)},
      icon(item.device?"device":"skill"),
      h("div","grow",h("strong","truncate",item.name),h("span","truncate hint",description(item))),
      h("span","hint",item.device?"本地":item.botOnly?"专用":item.shared?"授权":"项目"),
      h("code","truncate",item.device?item.version:"v"+item.revision),
      h("span","hint",icon("bot"),item.users.length), icon("right"))
  }
  function noResults() {
    if (state.term) return empty("search","没有匹配的 Skill","试试其他名称或切换来源。",
      button("清除搜索","cross",()=>{search.value=state.term=""; draw()},"light"))
    if (state.source==="local") return empty("device","还没有登记本地 Skill","连接 CLI 时指定 SKILL.md，正文保留在执行设备上。",
      button("查看 CLI 接入","terminal",()=>ctx.navigate("cli"),"light"))
    if (state.source==="workspace") return empty("skill","还没有工作空间授权的 Skill","工作空间 Skill 需授权到本项目，项目只能使用指定版本。",
      manage && button("查看工作空间 Skill","skill",()=>ctx.navigate("librarySkills"),"light"))
    return empty("skill","让智能体复用工作方法",
      manage?"可以授权工作空间已有版本，或为当前项目单独编写指引。":"请联系项目管理员添加指引并绑定智能体。",
      manage && button("从示例开始","plus",()=>editor(ctx,null,{name:"交付检查",description:"交付前核对验收项和测试结果",
        text:"# 交付检查\n\n1. 逐条核对工单的验收标准。\n2. 运行项目测试并记录命令、通过数和失败项。\n3. 列出尚未验证的场景。"}),"light","skill-example"))
  }
  for (const [k,title] of [["all","全部"],["workspace","工作空间授权"],["project","项目内创建"],["local","设备本地"]]) {
    const value = button(title,null,()=>{state.source=k;draw()},"quiet")
    value.value=k
    tabs.append(value)
  }
  search.oninput=()=>{state.term=search.value;draw()}
  draw()
  return [block("Skill","工作空间授权的指引只读。项目内指引可编辑，设备本地指引仅登记名称、ID 和版本。",
    manage && button("导入 SKILL.md 或版本包","download",()=>editor(ctx,null,null,true),"light","import-skill"),
    manage && button("项目内新建","plus",()=>editor(ctx),"light","new-skill"),
    manage && button("工作空间 Skill","skill",()=>ctx.navigate("librarySkills"),"primary","workspace-skills")),
    h("div","row skill-filters",tabs,h("span","grow"),h("label","view-search",icon("search"),search)),rows]
}

export function projectGrants(ctx, pins) {
  const list = (ctx.board.projectSkills ?? []).filter(s=>!s.botOnly)
  const count = h("small")
  const area = h("div","grant-list")
  const manage = h("a", {className:"quiet",target:"_blank",rel:"noopener",
    href:ctx.workspace ? "/?view=librarySkills" : "/?project="+encodeURIComponent(ctx.board.projectId)+"&view=skills"},"管理 Skill",icon("expand"))
  const title = h("div","row",h("strong","grow",ctx.workspace ? "工作空间 Skill" : "项目 Skill"),count,manage)
  const checked = () => [...pins].map(([id,revision])=>({id,revision}))
  const size = () => checked().reduce((total,s)=>total+lengthOf(versionOf(ctx.board,s)),0)
  function update() {
    count.textContent = pins.size+" / 16 · "+size()+" / 24,000 字"
    for (const el of area.querySelectorAll("input")) el.disabled=pins.size>=16 && !el.checked
  }
  for(const skill of list) {
    const box = h("input",{type:"checkbox",name:"projectSkill",value:skill.id,checked:pins.has(skill.id)})
    const choice = h("select",{"aria-label":skill.name+" 版本",disabled:!box.checked},
      skill.versions.toReversed().map(v=>new Option("v"+v.revision+(v.revision===skill.revision?" · 最新":""),v.revision,false,
        v.revision===(pins.get(skill.id) ?? skill.revision))))
    const name = h("span")
    function change() {
      const v = skill.versions.find(v=>v.revision===Number(choice.value))
      name.replaceChildren(v.name,h("small","",v.description))
      if(box.checked) pins.set(skill.id,v.revision)
      else pins.delete(skill.id)
      choice.disabled=!box.checked
      update()
    }
    box.onchange=choice.onchange=change
    change()
    area.append(h("div","row skill-select",h("label","choice grow",box,name),choice))
  }
  update()
  return {
    field:h("section","agent-grants project-grants",title,
      list.length ? [hint("首次派工附加选中版本。续接原生会话沿用原指引，自动分配阶段不使用。"),area] :
        hint("暂时没有可用的 Skill。可在新标签页创建，重新打开配置后选择。")),
    payload() {
      if(pins.size>16 || size()>24000) throw new Error("Skill 最多 16 项，合计不超过 24,000 字。")
      return checked()
    },
  }
}

function command(ctx,help,code) {
  return h("div","cli-command",h("div","grow",hint(help),h("code","",code)),tool("复制命令","copy",async()=>{
    try { await navigator.clipboard.writeText(code); ctx.toast("已复制命令") }
    catch { ctx.toast("请选中命令手动复制。") }
  }))
}

export function cliGuide(ctx, download, connect) {
  const devices=activeClients(ctx.board.devices)
  const online=devices.filter(d=>d.online).length
  const manage=ctx.can("manage")
  const step=(number,title,...body)=>h("section","cli-guide-step",h("span","step-count",number),h("div","grow",h("h3","",title),body))
  return [h("div","cli-layout",
    block("Client CLI","项目可以复用已授权的工作空间执行环境，也可以单独配对一台设备。",button("设备列表 · "+online+" / "+devices.length+" 在线","device",()=>ctx.navigate("devices"),"light")),
    manage && block("复用工作空间执行环境","在执行环境详情中授权给本项目即可。各项目使用独立工作目录，无需重复配对。",
      button("工作空间执行环境","device",()=>ctx.navigate("runtimes"),"primary","cli-runtimes")),
    step(1,"仅为本项目配对 · 下载 CLI",hint("请核对目标设备的系统与架构。以下命令只为当前项目登记设备。"),
      manage ? download(ctx.board) : hint("请联系项目管理员下载并配对设备。")),
    step(2,"在下载目录运行一条命令",hint("本机和远程连接都使用一次性配对码。命令 10 分钟内有效，连接后尝试设置登录自启，断线自动重连。"),
      manage && button("生成连接命令","terminal",()=>connect(ctx),"light","cli-connect"),
      h("details","",h("summary","","在同一台机器连接多个项目"),
        hint("推荐在工作空间登记一次，分别授权给各项目。如需独立登记，为另一个项目生成配对命令，在末尾加 --profile qa。每个名称独立保存登记、默认工作区、会话和自启服务。指定目录时请为各项目选择不同的工作区。"),
        command(ctx,"查看 qa 设备","./dubhive --profile qa status"),
        command(ctx,"核对 qa 登录自启","./dubhive --profile qa service status")),
      h("details","",h("summary","","同时登记本地 Skill"),
        hint("配对前核对文件。在连接命令末尾添加 --skill ./SKILL.md，与 --config 二选一。"),
        command(ctx,"预览登记信息","./dubhive skills inspect --file ./SKILL.md"),
        command(ctx,"将指引写入新的本机配置文件","./dubhive skills import --file ./SKILL.md --out ./client.json"),
        hint("使用新配置时在配对命令末尾加 --config \"$PWD/client.json\"。已登记设备不会自动更新。"))),
    step(3,"选择执行端，创建智能体",hint("设备上线后选择本机可用的执行端，按需授权 MCP 和 Skill。"),
      h("div","row",manage && button("新建智能体","bot",()=>ctx.newAgent(),"light"),
        button("查看 Skill","skill",()=>ctx.navigate("skills"),"quiet"))),
    h("h3","","常用命令"),
    command(ctx,"查看最近派工与设备状态","./dubhive status"),
    command(ctx,"核对后台自启","./dubhive service status"),
    command(ctx,"重新发现执行端","./dubhive harnesses --refresh"),
    command(ctx,"列出已登记的本地指引","./dubhive skills list"))]
}
