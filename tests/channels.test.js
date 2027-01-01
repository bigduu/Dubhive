import { test,expect } from 'bun:test'
import { createHmac,randomBytes } from 'node:crypto'
import { slackHandler,feishuHandler } from '../apps/integrations/channels.js'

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
  expect(calls[0]).toMatchObject({action:'create',title:'检查项目'})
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
