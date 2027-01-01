import { createInterface } from 'node:readline'

// A management client has no access to the local execution host or its configuration.
export function projectLink(env) {
  const url = URL.parse(env.DUBHIVE_LINK_URL)
  const key = env.DUBHIVE_LINK_TOKEN
  if (!url || url.username || url.password || url.hash || url.search ||
    !/^\/api\/links\/[a-f0-9-]{36}$/.test(url.pathname) ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) ||
    !/^[\w-]{43}$/.test(key)) throw Error('请配置 DUBHIVE_LINK_URL 和 DUBHIVE_LINK_TOKEN，使用 HTTPS 或本机连接。')
  return async data => {
    const r = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify(data)})
    if(!r.ok) throw Error('项目请求失败，HTTP '+r.status)
    return r.json()
  }
}

const tools = [
  {name:'list_tickets',description:'列出此项目的工单摘要',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'get_ticket',description:'按 ID 查看工单描述和验收标准',inputSchema:{type:'object',
    properties:{id:{type:'string'}},required:['id'],additionalProperties:false}}
].map(t=>({...t,annotations:{readOnlyHint:true}}))

export async function rpc(request,send) {
  const {id,method,params} = request ?? {}
  const base = {jsonrpc:'2.0',id:id??null}
  const error = (code,message)=>({...base,error:{code,message}})
  if(request?.jsonrpc!=='2.0'||typeof method!=='string') return error(-32600,'Invalid Request')
  if(id===undefined) return
  const ok = result=>({...base,result})
  if(method==='initialize') {
    const versions=['2025-06-18','2025-03-26','2024-11-05']
    return ok({protocolVersion:versions.includes(params?.protocolVersion)?params.protocolVersion:versions[0],
      capabilities:{tools:{}},serverInfo:{name:'dubhive-project',version:'0.2.0'}})
  }
  if(method==='ping')return ok({})
  if(method==='tools/list')return ok({tools})
  if(method!=='tools/call') return error(-32601,'Method not found')
  const args=params?.arguments??{}
  const get=params?.name==='get_ticket'
  if(!tools.some(t=>t.name===params?.name)||Array.isArray(args)||typeof args!=='object'||
    (get ? Object.keys(args).length!==1||!/^[a-f0-9-]{36}$/.test(args.id) : Object.keys(args).length!==0))
    return error(-32602,'Invalid tool or arguments')
  try {
    const data=await send(get?{action:'get',ticketId:args.id}:{action:'list'})
    return ok({content:[{type:'text',text:JSON.stringify(data)}]})
  } catch {
    return ok({isError:true,content:[{type:'text',text:'无法查询工单，请检查项目连接和工单编号。'}]})
  }
}

async function main([action,...args]) {
  const send=projectLink(process.env)
  if(action==='mcp'){
    for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
      let reply
      try { reply=await rpc(JSON.parse(line),send) }
      catch { reply={jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}} }
      if(reply) process.stdout.write(JSON.stringify(reply)+'\n')
    }
    return
  }
  if(action==='publish' && args.length===5){
    const [ticketId,mirror,repo,branch,sha]=args
    const {tickets}=await send({action:'get',ticketId})
    const {publish}=await import('./publish.js')
    publish(tickets[0]?.ci,{mirror,repo,branch,sha})
    return console.log(JSON.stringify({ticketId,repo,branch,sha}))
  }
  if(action==='list'&&!args.length) return console.log(JSON.stringify(await send({action})))
  if(action==='get'&&args.length===1) return console.log(JSON.stringify(await send({action,ticketId:args[0]})))
  if(action==='create'&&[2,3].includes(args.length)){
    const [eventId,title,description]=args
    return console.log(JSON.stringify(await send({action,eventId,title,description})))
  }
  throw Error('dubhive-manage list | get <id> | create <event-id> <title> [description] | publish <ticket-id> <mirror> <owner/repo> <branch> <sha> | mcp')
}

if(import.meta.main) main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1})
