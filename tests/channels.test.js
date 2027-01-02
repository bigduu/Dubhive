import { test,expect } from 'bun:test'
import { createHmac,randomBytes } from 'node:crypto'
import { slackHandler,feishuHandler } from '../apps/integrations/channels.js'
import { channelTicket, projectReader, hookDelivery } from '../packages/integration-kit.js'

test('kit preserves Unicode titles, hides upstream IDs and enforces input limits',()=>{
  const text='📌'.repeat(161)+'\r\n说明'
  const ticket=channelTicket('chat','tenant/private-id',text)
  expect(ticket.title).toBe('📌'.repeat(160))
  expect(ticket.description).toBe(text)
  expect(ticket.eventId).not.toContain('private-id')
  expect(channelTicket('chat','tenant/private-id',text)).toEqual(ticket)
  for(const bad of ['', ' ', '\0','文'.repeat(4001)]) expect(()=>channelTicket('chat','id',bad)).toThrow()
  expect(()=>channelTicket('chat','',text)).toThrow()
})

test('project tools cannot use automation callbacks and both transports reject remote HTTP',()=>{
  const id=crypto.randomUUID(), token=randomBytes(32).toString('base64url')
  const reader=url=>projectReader({DUBHIVE_LINK_URL:url,DUBHIVE_LINK_TOKEN:token})
  const hook=url=>hookDelivery({DUBHIVE_HOOK_URL:url,DUBHIVE_HOOK_TOKEN:token})
  const local='http://127.0.0.1/api/hooks/'+id
  expect(()=>reader(local)).toThrow()
  expect(hook(local).project).toBe(false)
  for(const factory of [reader,hook]){
    expect(()=>factory('http://example.org/api/links/'+id)).toThrow()
    expect(()=>factory('https://example.org/api/links/'+id+'?key=a')).toThrow()
    expect(()=>factory('https://example.org/api/board')).toThrow()
  }
})

test('only a fresh Slack slash command signed for the allowed team and channel builds a repeatable intake',async()=>{
  const secret=randomBytes(32).toString('hex')
  const calls=[]
  const handler=slackHandler({SLACK_SIGNING_SECRET:secret,SLACK_TEAM_ID:'T',SLACK_CHANNEL_ID:'C'},data=>{
    calls.push(data);return {number:7}
  })
  const request=async(change={},age=0,key=secret)=>{
    const body=new URLSearchParams({team_id:'T',channel_id:'C',command:'/dubhive',trigger_id:'123',text:'检查项目\n说明',...change}).toString()
    const time=Math.floor(Date.now()/1000)-age
    const signature='v0='+createHmac('sha256',key).update('v0:'+time+':'+body).digest('hex')
    return handler(new Request('http://localhost/slack',{method:'POST',body,headers:{'x-slack-signature':signature,'x-slack-request-timestamp':String(time)}}))
  }
  expect((await request({channel_id:'wrong'})).status).toBe(403)
  expect((await request({},400)).status).toBe(401)
  expect((await request({},0,'wrong')).status).toBe(401)
  expect((await request()).status).toBe(200)
  await request()
  expect(calls).toHaveLength(2)
  expect(calls[0]).toEqual(calls[1])
  expect(calls[0]).toEqual({eventId:expect.stringMatching(/^slack:[a-f0-9]{64}$/),title:'检查项目',description:'检查项目\n说明'})
})
test('Feishu only takes explicitly prefixed text commands from people in one chat', async()=>{
  const calls=[]
  const receive=feishuHandler({FEISHU_CHAT_ID:'one'},data=>calls.push(data))
  const send=(chat_id,text,sender_type='user')=>receive({message:{chat_id,message_type:'text',message_id:'m1',content:JSON.stringify({text})},sender:{sender_type}})
  await send('one','普通对话')
  await send('one','/dubhive 重复','app')
  await send('two','/dubhive 错误')
  await send('one','/dubhive 追踪')
  expect(calls).toHaveLength(1)
  expect(calls[0].title).toBe('追踪')
})
