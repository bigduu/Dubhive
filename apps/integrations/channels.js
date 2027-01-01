import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { projectLink } from '../../packages/project-link.js'

function ticket(source,id,text){
  if(typeof text!=='string'||!text.trim()||text.includes('\0')||[...text].length>4000) throw Error('需要 1 至 4000 个字符。')
  const eventId=source+':'+createHash('sha256').update(id).digest('hex')
  return {action:'create',eventId,title:[...text.trim().split(/\r?\n/)[0]].slice(0,160).join(''),description:text.trim()}
}

export function slackHandler(env,send){
  const { SLACK_SIGNING_SECRET:secret, SLACK_TEAM_ID:team, SLACK_CHANNEL_ID:channel }=env
  if(!secret||secret.length<24||!team||!channel) throw Error('请指定 Slack 签名密钥、团队和频道。')
  return async req=>{
    const reject=status=>new Response(null,{status})
    if(req.method!=='POST'||new URL(req.url).pathname!=='/slack') return reject(404)
    const time=req.headers.get('x-slack-request-timestamp')
    const signature=req.headers.get('x-slack-signature')
    if(!/^\d+$/.test(time)||Math.abs(Date.now()/1000-Number(time))>300||!/^v0=[0-9a-f]{64}$/.test(signature)) return reject(401)
    const body=Buffer.from(await req.arrayBuffer())
    const digest=createHmac('sha256',secret).update('v0:'+time+':').update(body).digest()
    if(!timingSafeEqual(digest,Buffer.from(signature.slice(3),'hex'))) return reject(401)
    const params=new URLSearchParams(body.toString())
    const trigger=params.get('trigger_id')
    if(params.get('team_id')!==team||params.get('channel_id')!==channel||params.get('command')!=='/dubhive'||!trigger)
      return reject(403)
    let data
    try{ data=ticket('slack',team+'/'+trigger,params.get('text')) } catch { return reject(400) }
    try {
      const result=await send(data)
      return Response.json({response_type:'ephemeral',text:'已创建未指派工单 #'+result.number})
    } catch { return reject(502) }
  }
}

export function feishuHandler(env,send) {
  const {FEISHU_CHAT_ID:chat}=env
  if(!chat) throw Error('请指定飞书群聊。')
  return async ({sender,message}={})=>{
    if(message?.chat_id!==chat||!message.message_id||sender?.sender_type!=='user'||message.message_type!=='text') return
    let text
    try {text=JSON.parse(message.content).text} catch {return}
    if(typeof text!=='string'||!/^\/dubhive\s+\S/.test(text)) return
    await send(ticket('feishu',chat+'/'+message.message_id,text.replace(/^\/dubhive\s+/,'')))
  }
}

export async function startChannel(channel,env){
  const send=projectLink(env)
  if(channel==='slack')return Bun.serve({hostname:'127.0.0.1',port:Number(env.PORT??43952),development:false,
    maxRequestBodySize:65536,fetch:slackHandler(env,send),error:()=>new Response(null,{status:500})})
  if(channel!=='feishu'||!env.FEISHU_APP_ID||!env.FEISHU_APP_SECRET) throw Error('请选择 slack 或 feishu，并提供对应应用配置。')
  const lark=await import('@larksuiteoapi/node-sdk')
  const handler=feishuHandler(env,send)
  const loggerLevel=lark.LoggerLevel.error
  const logger={error:()=>console.error('飞书连接发生错误，请检查应用配置和网络。'),warn(){},info(){},debug(){},trace(){}}
  const eventDispatcher=new lark.EventDispatcher({loggerLevel,logger}).register({'im.message.receive_v1':async data=>{
    try { await handler(data) } catch { console.error('飞书建单失败，请在 DubHive 核对。'); throw Error('Delivery failed') }
  }})
  const client=new lark.WSClient({appId:env.FEISHU_APP_ID,appSecret:env.FEISHU_APP_SECRET,loggerLevel,logger})
  return client.start({eventDispatcher})
}
if(import.meta.main) await startChannel(process.argv[2],process.env)
