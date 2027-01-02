import { badge, block, button, empty, h, hint, icon, stamp } from "./ui.js"
import { executionLocation } from "./execution-location.js"
import { activeClients, clientKey } from "./client-groups.js"
import { nativeProjects } from "./native-projects.js"
import { inventory } from "./harnesses.js"

const available = d=>d.revoked ? [] : d.harnesses?.filter(x=>x.status==="ready").map(x=>x.name) ?? [d.harness]
const status = d=>h("span","device-signal "+(d.revoked?"revoked":d.online?"connected":"offline"),
  d.revoked?"已撤销":d.online?"在线":"离线")
const title = d=>[d.name,d.machine,d.workspace,d.git?.repository].filter(Boolean).join(" · ")

export function devicesPage(ctx, { pair, download, revoke, studio }) {
  const { board } = ctx
  const manage = ctx.can("manage")
  const id = new URL(location.href).searchParams.get("device")
  const cli = () => button("设备接入指南","terminal",()=>ctx.navigate("cli"),"light")
  const back = () => button("全部设备","back",()=>history.state?.fromResource?history.back():(()=>{
    const url=new URL(location.href)
    url.searchParams.delete("device")
    history.replaceState(history.state,"",url)
    ctx.redraw()
  })(),"quiet")
  const groups = new Map(board.devices.map(d=>[d.id,clientKey(d)]))
  const users = d => board.bots.filter(b=>groups.get(b.deviceId)===clientKey(d))
  const active = activeClients(board.devices)
  const revoked = board.devices.filter(d=>d.revoked)
  if (id) {
    const d = board.devices.find(d=>d.id===id)
    if(!d) return [empty("device","本项目中没有该设备",null,back())]
    const bots = users(d)
    const editable = manage && !d.shared && d.canEdit!==false && !d.revoked
    const refresh = () => ctx.save({ path:"devices/"+d.id+"/refresh", data:{operationId:crypto.randomUUID()},
      success:"已请求重新发现，Client 将在空闲时更新执行端。" })
    const row = (text,value)=>h("div","device-property",hint(text),h("span","",value))
    const links = (items,render)=>items.length ? items.map(render) : hint("暂无")
    return [h("section",{id:"device-detail",className:"device"},
      h("div","row skill-top",back(),h("span","grow"),cli(),
        manage && !d.botOnly && available(d).length>0 && button("在此设备创建智能体","plus",()=>studio(ctx,{deviceId:d.id}),"primary")),
      h("div","skill-split",h("article","skill-body",
        h("h1","",d.name),h("div","row",status(d),executionLocation(d),badge(d.workspace)),
        !d.revoked && (inventory(d) || h("div","device-native",h("h3","","执行端"),hint(d.harness))),
        editable && d.harnesses && h("div","row",
          !d.supportsRefresh ? hint("升级 Client 后可远程刷新执行端。") :
          d.refreshId ? hint("已请求重新发现 · 等待 Client 空闲") :
          button("重新发现执行端","refresh",refresh,"light","refresh-harnesses"),
          d.refreshedAt && hint("上次刷新 "+stamp(d.refreshedAt))),
        nativeProjects(ctx,d),
        d.botOnly && hint("下方仅展示当前智能体授权的工具，其他智能体的配置请在各自详情中查看。"),
        h("h3","","本地 Skill"),links(d.skills,skill=>button([skill.name,badge(skill.version)],"skill",
          ()=>ctx.openResource("skills","skill",d.id+"/"+skill.id),"skill-history")),
        h("h3","","MCP 连接"),links(d.mcp,m=>row(m.name,m.tools.join("、"))),
        h("h3","","已绑定智能体 · "+bots.length),links(bots,b=>button([b.name,badge("v"+b.revision)],"bot",
          ()=>ctx.openResource("bots","agent",b.id),"skill-history"))),
      h("aside","skill-aside",h("h3","","连接信息"),
        row("最近在线",stamp(d.lastSeenAt)||"尚未连接"),row("工作区",d.workspace),
        d.git && [row("仓库",d.git.repository),row("基准提交",d.git.base),row("本机测试",d.git.check||"未登记")],
        d.repositoryUnavailable && hint("本机仓库批准已失效，请到项目 Git 仓库重新选择或解除绑定。"),
        manage && button("项目 Git 仓库","git",()=>ctx.navigate("repositories"),"quiet","device-repository"),
        row("设备 ID",d.id),!d.online && !d.revoked && hint("离线时已安排的任务会等待重连。可在执行机运行 ./dubhive status。"),
        d.shared && hint(d.botOnly?"由团队授权，仅供指定智能体使用。":"由工作空间授权，使用独立项目工作区。"),
        editable && button("撤销设备授权",null,()=>revoke(d),"quiet","revoke-device"))))]
  }
  const state = ctx.filters.deviceDirectory ??= { term:"",filter:"active" }
  const search = h("input",{type:"search",name:"deviceQuery","aria-label":"查找设备或执行端",placeholder:"查找设备或执行端",value:state.term})
  const tabs = h("div","skill-tabs")
  const directory = h("div","device-directory")
  function show() {
    const rows = (state.filter==="revoked" ? revoked : active).filter(d=>(state.filter!=="online" || d.online) &&
      (title(d)+" "+[d.harness,...(d.harnesses??[]).map(x=>x.name)].join(" ")).toLowerCase().includes(state.term.toLowerCase().trim()))
    for (const tab of tabs.children) tab.setAttribute("aria-pressed",tab.value===state.filter)
    directory.replaceChildren(...(rows.length ? rows.map(d=>{
      const ready=available(d), label=ready.join("、")
      return h("article","device",h("button",{type:"button",className:"device-row","data-device":d.id,
        onclick:()=>ctx.openResource("devices","device",d.id),title:title(d)},
        icon("device"),h("div","grow",h("strong","truncate",d.name),executionLocation(d) || hint(d.workspace)),
        h("span","truncate",label || (d.revoked?"已停用":"暂无可用执行端")),
        h("span","hint",users(d).length+" 个智能体"),status(d),icon("right")),
        !d.revoked && d.harnesses && h("details","device-list-probe",h("summary","","执行端检测 · "+ready.length+" / "+d.harnesses.length+" 可用"),inventory(d)))
    }) : [empty("device",board.devices.length?"没有匹配的设备":"还没有执行设备",
      board.devices.length?"调整搜索内容或切换设备状态。":manage?"可授权工作空间执行环境，或在本项目内注册设备。":"请联系项目管理员登记。")]))
  }
  for(const [value,label] of [["active","已登记 "+active.length],["online","在线 "+active.filter(d=>d.online).length],
    ["revoked","已撤销 "+revoked.length]]) {
    const tab=button(label,null,()=>{state.filter=value;show()},"quiet")
    tab.value=value
    tabs.append(tab)
  }
  search.oninput=()=>{state.term=search.value;show()}
  show()
  return [block("执行设备","点击设备查看执行环境、项目绑定和最近在线时间。",cli(),
    manage && button("项目内注册","plus",()=>pair(ctx),"light","pair-device"),
    manage && button("工作空间执行环境","device",()=>ctx.navigate("runtimes"),"primary","workspace-runtimes")),
    h("div","row skill-filters",tabs,h("span","grow"),h("label","view-search",icon("search"),search)),directory,
    manage && !active.length && download(board)]
}
