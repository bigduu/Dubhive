import { button, choice, field, h, hint, icon, submit, tool } from "./ui.js"
import { picker } from "./triage-picker.js"
import { receipt } from "./ticket-edit.js"
import { copyRepositoryText, repositoryGuide } from "./repository-guide.js"

const selected = (repo,d) => repo ? repo.deviceIds.includes(d.id) : !!d.git && !d.repositoryKey
const short = sha => sha.slice(0,10)

// A machine can serve many project bindings. Never deduplicate by machine,
// alias or display name alone. Keep a removed approval visible for detaching.
function catalog(board) {
  const devices=new Map(board.devices.map(d=>[d.id,d]))
  const groups=new Map()
  function group(alias) {
    if (!groups.has(alias)) groups.set(alias,{alias,entries:new Map()})
    return groups.get(alias)
  }
  for (const repo of board.repositories) group(repo.id).repo=repo
  for (const d of devices.values()) {
    if (!d.git || d.revoked) continue
    const row=group(d.git.repository)
    row.entries.set(d.id,{d,git:d.git,stale:!!d.repositoryKey,active:selected(row.repo,d)})
  }
  for (const {deviceId,git,key} of board.gitOptions ?? []) {
    const d=devices.get(deviceId)
    if (!d || d.revoked) continue
    const row=group(git.repository)
    const bound=d.git?.repository
    const active=bound===row.alias && selected(row.repo,d)
    const stale=active && (d.repositoryUnavailable || d.repositoryKey!==key)
    row.entries.set(d.id,{d,git,key,active,stale,other:bound!==row.alias && bound})
  }
  for (const row of groups.values()) {
    row.entries=[...row.entries.values()]
    for (const entry of row.entries) {
      const d=entry.d
      const agents=board.bots.filter(bot=>bot.deviceId===d.id).map(bot=>bot.name)
      entry.name=[d.name,d.botOnly ? agents.join("、") || "智能体专用" : "执行环境"].join(" · ")
      entry.info=[d.machine,d.id.slice(0,8),entry.git.check && "QA · "+entry.git.check,
        entry.git.publish && "发布 "+entry.git.publish.repo].filter(Boolean).join(" · ")
    }
  }
  return [...groups.values()]
}

function watch(b) {
  return [b.repositories,b.gitOptions,b.devices.map(d=>[d.id,d.revoked,d.git,d.repositoryKey,d.repositoryUnavailable]),
    b.bots.map(x=>[x.id,x.name,x.deviceId]),b.workflows.map(w=>[w.id,w.revision])]
}

function setup(ctx,{alias,entries,repo}) {
  const command=receipt()
  const active=entries.filter(e=>e.active)
  const canDetach=repo && active.length>0 && repo.deviceIds.every(id=>ctx.board.devices.find(d=>d.id===id)?.shared)
  const usable=entries.filter(e=>!e.other && (!e.stale || e.key))
  const branches=new Map()
  for (const {git} of usable) {
    if (!branches.has(git.base) || !branches.get(git.base)) branches.set(git.base,git.branch)
  }
  if (!branches.size) {
    const fallback=repo ?? entries[0].git
    branches.set(fallback.base,fallback.branch)
  }
  const initial=branches.has(repo?.base) ? repo.base : branches.keys().next().value
  const base=picker("基准提交","base",[...branches].map(([sha,branch])=>[sha,short(sha)+(branch ? " · "+branch : "")]),initial,branches.size>6)
  const branch=field("默认分支","branch",{value:(initial===repo?.base && repo.branch) || branches.get(initial) || "main",maxLength:120})
  const rows=h("div","repo-choices")
  const preview=h("div",{className:"repo-preview","aria-live":"polite"})
  const confirm=submit("保存映射","check")
  confirm.id="repo-save"
  const chosen=new Set(active.filter(e=>!e.stale).map(e=>e.d.id))
  const detach=canDetach && button("解除全部绑定",null,()=>{
    chosen.clear()
    detachAll=true
    render()
  },"quiet","repo-detach")
  let detachAll=false
  function refresh(){
    const checked=new Set([...rows.querySelectorAll(":checked")].map(el=>el.value))
    const empty=checked.size===0
    const remove=empty && canDetach && detachAll
    confirm.disabled=empty && !remove
    confirm.textContent=remove ? "确认解除绑定" : "保存映射"
    confirm.className=remove ? "danger" : "primary"
    const changed=entries.filter(e=>!!e.active!==checked.has(e.d.id) || (e.active &&
      (e.stale || e.git.base!==base.lastChild.value || e.git.branch && e.git.branch!==branch.lastChild.value.trim())))
    const impact=ctx.board.bots.filter(b=>changed.some(e=>e.d.id===b.deviceId))
    const flows=ctx.board.workflows.filter(w=>!w.disabled && w.steps.some(s=>impact.some(b=>b.id===s.botId)))
    preview.replaceChildren(hint(remove ? "解除本项目对该仓库的全部绑定，保留执行环境授权。之后可选择其他仓库。" :
      empty ? "请勾选已获本机批准且基准一致的执行环境。" :
      "绑定后，这些执行环境在本项目中仅处理 Git 工作流。已有任务和其他项目的仓库配置保持不变。"))
    if (impact.length) preview.append(hint("受影响的智能体 · "+impact.map(b=>b.name).join("、")))
    if (flows.length) preview.append(hint("绑定变更后请重新选择智能体并保存工作流 · "+flows.map(w=>w.name).join("、")))
  }
  function render() {
    rows.replaceChildren(...entries.map(({d,git,key,active,other,stale,name,info})=>{
      const conflict=git.base!==base.lastChild.value || git.branch && git.branch!==branch.lastChild.value.trim()
      const reason=other ? "请先解除与 "+other+" 的绑定" :
        stale && !key ? "本机批准已撤回" : conflict ? "基准不符" : stale ? "本机批准已变更，请重新选择" :
        active ? "已绑定" : ""
      const disabled=!!(other || (stale && !key) || conflict)
      const box=choice("deviceIds",d.id,!disabled && chosen.has(d.id),name,
        [reason,git.branch || "仅登记提交",short(git.base),info].filter(Boolean).join(" · "))
      box.firstChild.disabled=disabled
      return box
    }))
    refresh()
  }
  rows.onchange=({target})=>{
    if (target.checked) chosen.add(target.value)
    else chosen.delete(target.value)
    detachAll=!chosen.size
    refresh()
  }
  base.onchange=()=>{
    branch.lastChild.value=branches.get(base.lastChild.value) || repo?.branch || "main"
    render()
  }
  branch.lastChild.oninput=render
  render()
  ctx.dialog({title:"配置 Git 仓库",eyebrow:alias,className:"repo-editor",
    fields:[field("仓库名称","name",{value:repo?.name||alias,maxLength:100}),h("div","repo-fields",branch,base),
      h("div","row",h("strong","grow","本项目可用的执行环境"),detach),rows,preview],
    actions:[confirm],watch,
    onSubmit:form=>{
      const deviceIds=form.getAll("deviceIds")
      if (!deviceIds.length && !(canDetach && detachAll)) throw Error("请至少选择一个执行环境。")
      const repositoryKeys=Object.fromEntries(usable.filter(e=>e.key && deviceIds.includes(e.d.id)).map(e=>[e.d.id,e.key]))
      const data={alias,name:form.get("name"),branch:deviceIds.length ? form.get("branch").trim() : repo.branch,
        base:deviceIds.length ? form.get("base") : repo.base,deviceIds,revision:repo?.revision ?? 0}
      if (Object.keys(repositoryKeys).length) data.repositoryKeys=repositoryKeys
      return {...command("repositories",data),success:deviceIds.length ? "项目仓库已更新" : "已解除仓库绑定"}
    }})
}

function repository(ctx,row) {
  const {alias,entries,repo}=row
  const bound=entries.filter(e=>e.active)
  // Existing direct registrations are already bound before the first explicit map.
  const editing=!!repo || bound.length>0
  const stale=bound.some(e=>e.stale)
  const target=repo ?? entries[0]?.git
  const label=stale ? "需重新授权" : !entries.length ? "等待本机批准" :
    entries.every(e=>e.other) ? "执行环境已绑定其他仓库" :
    bound.length ? bound.length+" 个绑定" : "待绑定"
  const detail=h("details","repo-clients",h("summary","",icon("chevron"),label),
    entries.map(({d,git,name,info,stale,active,key,other})=>h("div","repo-client",icon(d.botOnly ? "bot" : "device"),
      h("div","grow",h("strong","",name),hint(info)),h("code","",short(git.base)),
      h("span","",other ? "已绑定 "+other : stale ? key ? "批准已变更" : "批准已撤回" :
        !active ? "未选择" : d.online ? "在线" : "离线"))))
  return h("section",{className:"repo-entry","data-repository":alias},
    h("div","row",icon("git"),h("div","grow",h("strong","",repo?.name || alias),
      h("div","repo-branch",repo?.name!==alias && repo && h("code","",alias),
        h("span","",target?.branch || "仅登记提交"),target && h("code",{title:target.base},short(target.base)))),
      entries.length ? button(editing ? "配置映射" : "绑定执行环境",editing ? "edit" : "plus",()=>setup(ctx,row),"light") :
        button("查看接入指南","terminal",()=>repositoryGuide(ctx),"quiet")),
    stale && hint("Client 撤回或变更了批准。请重新选择执行环境，或解除旧绑定。"),
    entries.length ? detail : hint(label))
}

export function repositoryList(ctx) {
  const rows=catalog(ctx.board)
  const dedicated=ctx.tab==="repositories"
  return h("section",{className:"repo-list",id:"project-repositories"},
    h("header","row",h("h2","grow","Git 仓库"),
      !dedicated && button("项目仓库设置","arrow",()=>ctx.navigate("repositories"),"quiet"),
      button("接入仓库","plus",()=>repositoryGuide(ctx),"primary","repo-guide")),
    hint("在 Client 批准本机仓库，再为当前项目选择执行环境。同一绑定一次只能使用一个仓库。"),
    rows.length ? h("div","repo-grid",rows.map(row=>repository(ctx,row))) :
      h("section","repo-empty",icon("git"),h("h3","","还没有可用的仓库"),
        hint("授权执行环境或智能体后，在执行机器上同步仓库列表。"),
        button("查看工作空间执行环境","device",()=>ctx.navigate("runtimes"),"light","repo-runtimes")),
    dedicated && h("footer","row",h("span","hint","项目 ID"),h("code","truncate",ctx.board.projectId),
      tool("复制项目 ID","copy",event=>copyRepositoryText(ctx,ctx.board.projectId,event.currentTarget),"copy-project-id"),
      h("span","grow"),button("项目连接","workflow",()=>ctx.navigate("connections"),"quiet")))
}
