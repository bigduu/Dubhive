import { button, field, select, hint, submit, tool } from "./ui.js"
import { bindings } from "./harnesses.js"

// A reply may propose text only. Never transfer runtime, invocation policy,
// MCP or other permissions from the chat.
export function proposal(text) {
  try {
    const value = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/,""))
    if (typeof value?.instructions !== "string" || !value.instructions.trim()) return
    const read = (key,max) => typeof value[key] === "string" ? [...value[key]].slice(0,max).join("") : ""
    return { name:read("name",120), description:read("description",500), instructions:read("instructions",4000) }
  } catch { return }
}

function builder(ctx,bots) {
  let id
  const operationId = crypto.randomUUID()
  ctx.dialog({
    title:"对话创建智能体",
    fields:[
      select("请谁协助设计","bot",bots.map(b=>[b.id,b.name+" · "+b.device.name]),ctx.board.leadBotId),
      field("希望新智能体完成什么工作？","goal",{rows:4,maxLength:3000,placeholder:"例如，检查每次发布的变更，按影响范围撰写中文更新日志。"}),
      hint("在私人对话里补充要求。收到草稿后，点击「检查并创建」，自行选择环境和权限，确认后才会创建。"),
    ],
    actions:[submit("开始对话","chat")],
    onSubmit(data) {
      const bot=bots.find(b=>b.id===data.get("bot"))
      const message = "请帮我为项目设计一个智能体。只起草文本，不要操作工具。信息不足时先追问我。准备好后只回复一个 JSON 对象，字段为 name（名称，最多 120 字）、description（简介，最多 500 字）、instructions（工作指令，最多 4000 字），均为字符串。\n\n"+data.get("goal")
      return {path:"chats/send",data:{operationId,botId:bot.id,botRevision:bot.revision,message},
        after:r=>{id=r.id},reopen:next=>{
          if(next.filters.chat) Object.assign(next.filters.chat,{id,query:"",archived:false,history:null,position:null})
          delete next.filters.chatBotId
          next.openResource("chat","chat",id)
        }}
    }
  })
}

export function builderControls(ctx) {
  const bots=[...bindings(ctx.board).values()].filter(b=>!b.device.git && b.canInvoke!==false)
  const cap=ctx.board.capacity
  return [
    cap && tool("项目并发设置","pulse",()=>ctx.dialog({title:"项目并发设置",
      fields:[field("同时执行的任务数","max",{type:"number",min:1,max:1000,optional:true,value:cap.max??"",placeholder:"不限"}),
        hint("限制本项目所有设备的工单、分配分析、协助和对话。每台设备仍只执行一个任务。留空取消限制，调低上限不会中断运行中的任务。")],
      watch:b=>b.capacity?.revision,actions:[submit("保存","check")],
      onSubmit:data=>({path:"capacity",data:{revision:cap.revision,max:Number(data.get("max"))||null},success:"已更新项目并发设置"})
    }),"project-capacity"),
    bots.length>0 && ctx.can("dispatch") && button("对话创建","chat",()=>builder(ctx,bots),"quiet","agent-builder")
  ]
}
