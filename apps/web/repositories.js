import { button, choice, field, h, hint, icon, select, submit } from "./ui.js"
import { receipt } from "./ticket-edit.js"

const clientInfo = d => [d.machine, d.workspace, d.git.check, d.git.publish &&
  (d.git.publish.transport==="ssh"?"GitHub 发布":"本机镜像")+" · "+d.git.publish.repo].filter(Boolean).join(" · ")
const version = d => [d.id, d.revoked, d.git]

function setup(ctx,alias,devices,current) {
  const command=receipt()
  const available=devices.filter(d=>!d.revoked)
  if (!available.length) return ctx.navigate("devices")
  const branches=new Map(available.map(d=>[d.git.base,d.git.branch]))
  const base=select("基准提交","base",[...branches].map(([sha])=>[sha,sha.slice(0,12)+" · "+available.filter(d=>d.git.base===sha).length+" 台设备"]),
    branches.has(current?.base)?current.base:available[0].git.base)
  const branch=field("默认分支","branch",{value:current?.branch || branches.get(base.lastChild.value) || "main",maxLength:120})
  const rows=h("div","repo-choices")
  const preview=hint("")
  function refresh(){
    const checked=new Set([...rows.querySelectorAll(":checked")].map(el=>el.value))
    const affected=ctx.board.workflows.filter(w=>!w.disabled&&w.steps.some(s=>{
      const id=ctx.board.bots.find(b=>b.id===s.botId)?.deviceId
      return devices.some(d=>d.id===id)&&!checked.has(id)
    }))
    preview.textContent=affected.length ? "以下流程需要重新绑定设备才能再次派工　"+affected.map(w=>w.name).join("、") :
      "仅限制新工作流派工。既有执行保留已确认的步骤和设备。"
  }
  const selected=new Set(current?.deviceIds ?? available.map(d=>d.id))
  function render() {
    const sha=base.lastChild.value
    rows.replaceChildren(...available.map(d=>{
      const conflict=d.git.base!==sha || d.git.branch && d.git.branch!==branch.lastChild.value.trim()
      const box=choice("deviceIds",d.id,!conflict && selected.has(d.id),d.name,
        [clientInfo(d),d.git.branch||"仅登记提交",d.git.base.slice(0,8),conflict&&"基准不符"].filter(Boolean).join(" · "))
      box.firstChild.disabled=!!conflict
      return box
    }))
    refresh()
  }
  rows.onchange=({target})=>{
    if(target.checked) selected.add(target.value)
    else selected.delete(target.value)
    refresh()
  }
  base.lastChild.onchange=()=>{
    branch.lastChild.value=branches.get(base.lastChild.value)||current?.branch||"main"
    render()
  }
  branch.lastChild.onchange=render
  render()
  ctx.dialog({title:"配置 Git 仓库",eyebrow:alias,
    fields:[field("仓库名称","name",{value:current?.name||alias,maxLength:100}),h("div","auto-times",branch,base),
      hint("使用 Client 登记时锁定的提交。仅登记 SHA 的设备需要你核对分支名。目录和测试命令由各设备本机配置。"),
      h("strong","","允许派工的设备"),rows,preview],
    actions:[submit("保存映射","check")],
    watch:b=>[b.repositories,b.devices.filter(d=>d.git).map(version),b.workflows.map(w=>w.revision)],
    onSubmit:form=>{
      const deviceIds=form.getAll("deviceIds")
      if (!deviceIds.length) throw Error("请至少选择一台基准一致的设备。")
      return {...command("repositories",{alias,name:form.get("name"),branch:form.get("branch"),base:form.get("base"),
        deviceIds,revision:current?.revision??0}),success:"项目仓库已更新"}
    }
  })
}

export function repositoryList(ctx) {
  const b=ctx.board
  const aliases=new Map((b.repositories||[]).map(r=>[r.id,[]]))
  for(const d of b.devices.filter(d=>d.git)){
    const key=d.git.repository
    if(!aliases.has(key)&&!d.revoked) aliases.set(key,[])
    aliases.get(key)?.push(d)
  }
  const repos=[...aliases].map(([alias,devices])=>{
    const repo=b.repositories.find(r=>r.id===alias)
    const active=devices.filter(d=>!d.revoked&&(!repo||repo.deviceIds.includes(d.id)))
    const checks=[...new Set(active.map(d=>d.git.check).filter(Boolean))]
    return h("div","repo-entry",
      h("div","row",icon("workflow"),h("strong","truncate",repo?.name||alias),
        repo&&repo.name!==alias&&h("code","",alias),h("span","grow"),
        repo?h("code","",repo.branch+" · "+repo.base.slice(0,8)):hint("待配置"),
        button("配置映射","edit",()=>setup(ctx,alias,devices,repo),"quiet")),
      h("details","repo-clients",h("summary","",active.length+" 台可用设备　"+(checks.join("、")||"未登记测试命令")),
        devices.map(d=>h("div","row",h("span","truncate",d.name),hint(clientInfo(d)),
          h("span","grow"),h("code","",d.git.base.slice(0,8)),
          hint(d.revoked?"已撤销":!active.includes(d)?"未选择":d.online?"在线":"离线")))))
  })
  return h("section","auto-section",h("div","row",h("h3","grow","Git 仓库"),
    button("执行设备","device",()=>ctx.navigate("devices"),"quiet")),
    repos.length?repos:hint("先在 Client 登记 Git 工作区，同一仓库标识的设备会归到一起。"),
    h("details","repo-guide",h("summary","","如何登记工作区和自动发布"),
      hint("在本机 Client 配置文件的 git 字段中填写仓库标识、远端和本地分支。登记时锁定分支提交。"),
      h("pre","",JSON.stringify({git:{repository:"source",remote:"origin",branch:"main",
        publish:{remote:"github",repo:"owner/repo",prefix:"dubhive-ci/",transport:"ssh"}}},null,2)),
      hint("示例中 origin 是本机交接裸仓库，github 是开发机已授权的 GitHub SSH 远端。自动发布需要另在工单的 CI 等待中勾选。不需要时移除 publish。")))
}
