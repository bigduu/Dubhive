import { button, empty, field, h, hint, icon, select, stamp, submit, warning } from "./ui.js"
import { repositoryList } from "./repositories.js"
import { showHook } from "./ticket-wait.js"

const kinds = { github:"GitHub", read:"管理 CLI / MCP", intake:"外部建单" }
const descriptions = {
  github:"为同一仓库的工单共用一个 GitHub Actions 回调。接入签名验证服务后，在工单 CI 等待中选择此仓库。",
  read:"只允许列出工单和读取单张工单正文、验收标准和待检查的 Git 引用。不提供会话、配置和附件。",
  intake:"只允许投递未指派的工单。可用于 Slack 与飞书命令建单，不会自动派工。",
}

function edit(ctx, kind, item, action = "create") {
  const create = action === "create"
  const revoke = action === "revoke"
  const repos = [...new Set(ctx.board.devices.filter(d => !d.revoked && d.git).map(d => d.git.repository))]
  const alias = repos.length ? select("Client 仓库标识", "alias", repos.map(r=>[r,r]),repos[0]) :
    field("Client 仓库标识","alias",{placeholder:"与 Client 登记的 repository 一致"})
  const operationId = crypto.randomUUID()
  let result
  ctx.dialog({
    eyebrow:kinds[kind], title:create ? "新建连接" : revoke ? "停用连接" : "轮换密钥",
    fields:create ? [hint(descriptions[kind]),field("连接名称","name",{maxLength:80,placeholder:"便于识别来源"}),
      kind==="github" && [field("GitHub 仓库","repo",{placeholder:"owner/repository"}),alias,
        field("工作流文件","workflow",{value:".github/workflows/test.yml"}),
        field("交付分支前缀","prefix",{value:"dubhive-ci/"}),
        hint("分支名为前缀加工作流运行 ID。需在 GitHub 中为它启用 push 检查。")]
    ] : [h("strong","",item.name),warning(revoke ?
      "原密钥将失效，关联的 CI 等待会转为人工处理。" : "原密钥将立即失效，请更新使用此连接的调用方。")],
    actions:[submit(create?"生成连接":revoke?"确认停用":"生成新密钥",null,"",revoke?"danger":"primary")],
    watch:b=>b.connections,
    onSubmit:form=>({path:"connections",data:{operationId,action,kind,...(create?
      Object.fromEntries(form):{ id:item.id,revision:item.revision })},
      after:r=>{result=r},reopen:fresh=>{if(!revoke)showHook(fresh,result,{integration:kind})}})
  })
}

export function connectionsPage(ctx) {
  const sections = Object.entries(kinds).map(([kind,title])=>{
    const items = ctx.board.connections.filter(c=>c.kind===kind)
    return h("section","auto-section",h("div","row",h("h3","grow",title),
      button("添加"+title,"plus",()=>edit(ctx,kind), "quiet")),
      hint(descriptions[kind]),
      kind==="read" && ctx.board.manageAvailable && h("div","row",
        h("a",{className:"light",href:"/api/download/manage",download:"dubhive-manage"},"下载管理 CLI · "+ctx.board.cliPlatform),
        hint("在调用端配置连接地址和密钥后，运行 dubhive-manage list 或 dubhive-manage mcp。")),
      kind==="intake" && hint("为每个消息渠道单独建连接。接入服务只接收 /dubhive 命令。"),
      items.map(c=>h("div","auto-row",icon(kind==="github"?"workflow":"terminal"),
        h("div","grow auto-copy",h("strong","truncate",c.name),
          c.repo && h("code","truncate",c.repo+"  ·  "+c.alias+"  ·  "+c.workflow+"  ·  "+c.prefix),
          h("small","",c.actorName+" · "+stamp(c.createdAt)+" · v"+c.revision)),
        button("轮换密钥","refresh",()=>edit(ctx,kind,c,"rotate"),"quiet"),
        button("停用",null,()=>edit(ctx,kind,c,"revoke"),"quiet"))))
  })
  return h("section","project-tools",h("div","row",h("h2","grow","项目连接"),
    button("查看自动化","clock",()=>ctx.navigate("automations"),"quiet")),
    hint("每个密钥只用于当前项目和选定的操作。请为每个调用方单独创建。"),repositoryList(ctx),sections)
}

export function usagePage(ctx){
  const b=ctx.board, body=h("div","stack")
  const days=select("统计范围","days",[["7","近 7 天"],["30","近 30 天"],["90","近 90 天"]],"30")
  const by=select("分组","by",[["botId","智能体"],["deviceId","设备"],["harness","执行端"]],"botId")
  function render(){
    const group=by.lastChild.value, start=Date.now()-Number(days.lastChild.value)*86400000
    const counts=new Map()
    for(const a of b.assignments){
      if(!a.botId || Date.parse(a.createdAt)<start)continue
      const key=a[group]
      if(!counts.has(key))counts.set(key,{label:group==="botId"?a.botName:group==="deviceId"?a.deviceName:a.harness,
        total:0,failed:[],durations:[],tokens:0,reports:0,costs:new Map()})
      const c=counts.get(key)
      c.total++
      if(["failed","unknown"].includes(a.status)||a.outcome==="fail") c.failed.push(a)
      if(a.startedAt && a.completedAt)c.durations.push(Math.max(0,Date.parse(a.completedAt)-Date.parse(a.startedAt)))
      if(a.usage) {
        c.tokens+=a.usage.totalTokens
        c.reports++
        if(a.usage.cost) {
          const {amount,currency}=a.usage.cost
          c.costs.set(currency,(c.costs.get(currency)||0)+amount)
        }
      }
    }
    const list=[...counts.values()].sort((a,b)=>b.total-a.total)
    const line=(...cells)=>h("div","usage-line",cells.map(text=>h("span","truncate",text)))
    if (!list.length) {
      const any = b.assignments.some(a => a.botId)
      body.replaceChildren(empty("pulse", any ? "这段时间内没有派工" : "还没有智能体派工",
        any ? "可以调整统计范围，或在项目动态中查看历史记录。" : "工单交给智能体后，这里会显示执行次数、耗时和用量。个人对话不计入统计。",
        button(any ? "查看项目动态" : "查看项目工单", any ? "history" : "board", () => ctx.navigate(any ? "activity" : "board"), "light")))
      return
    }
    body.replaceChildren(line(by.lastChild.selectedOptions[0].text,"派工","失败或待核对","平均耗时","Token","费用"),
      ...list.map(c=>{
        const row=line(c.label,c.total,c.failed.length,c.durations.length?
          Math.round(c.durations.reduce((a,b)=>a+b,0)/c.durations.length/1000)+" 秒":"—",
          c.reports?c.tokens.toLocaleString()+" ("+c.reports+"/"+c.total+")":"未上报",
          [...c.costs].map(([unit,n])=>n.toFixed(4)+" "+unit).join(" / ")||"未上报")
        if(!c.failed.length)return row
        return h("details","usage-errors",h("summary","",row),c.failed.map(a=>{
          const ticket=b.tickets.find(t=>t.id===a.ticketId)
          return button(ticket.title+" · "+(a.notice||a.outcome||a.status),"right",()=>ctx.openTicket({...ticket,projectId:b.projectId}),"quiet")
        }))
      }),hint("平均耗时只计已完成的执行。括号内为 Token 上报轮数与总轮数。费用仅汇总执行端上报金额，私聊不计入。"))
  }
  days.lastChild.onchange=by.lastChild.onchange=render
  render()
  return h("section","project-tools",h("h2","","项目运行统计"),
    h("div","row",days,by),body)
}
