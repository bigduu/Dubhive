import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loginLink } from '../packages/agent-plugins/login.js'
import { runLogin } from '../apps/cli/browser-login.js'
import { runAgentSetup } from '../apps/cli/agent-setup.js'
import { WORKSPACE_ID } from '../packages/resource-wire.js'
import { agentRecipes } from '../packages/agent-plugins/recipes.js'

const link = 'https://chat.z.ai/api/oauth/authorize?'+new URLSearchParams({
  client_id:'test',state:randomUUID(),response_type:'code',redirect_uri:'https://zcode.z.ai/api/v1/oauth/cli/callback/zai',
})
test('a login page may only target the pinned provider and callback',()=>{
  expect(loginLink('zcode',link)).toBe(link)
  for(const bad of [link+'&code=other',link.replace('zcode.z.ai','example.com'),link.replace('https:','http:'),
    link.replace('chat.z.ai','user@chat.z.ai'),link+'#code=1',link.replace('response_type=code','response_type=token')])
    expect(loginLink('zcode',bad)).toBeUndefined()
  for(const id of ['codex','claude','qoder','x-community']) expect(loginLink(id,link)).toBeUndefined()
})

test('a revoked login only exposes one entry URL and stops the local process',async()=>{
  const cwd = realpathSync(mkdtempSync(join(tmpdir(),'dubhive-login-')))
  const offered=[]
  const abort=new AbortController()
  try {
    const script = 'console.log("private output"); console.log(process.env.ENTRY); console.log(process.env.ENTRY); setInterval(()=>{},1000)'
    const code=await runLogin('zcode',process.execPath,['-e',script],cwd,{ENTRY:link},{
      signal:AbortSignal.any([abort.signal,AbortSignal.timeout(3000)]),
      offer:url=>{offered.push(url);abort.abort()},
    })
    expect(offered).toEqual([link])
    expect(code).not.toBe(0)
  } finally {rmSync(cwd,{recursive:true,force:true})}
})

test('a login cannot accept a command, replace an active account, or target an uninstalled provider',async()=>{
  const {id:recipeId,pluginId}=agentRecipes.find(r=>r.pluginId==='qoder')
  const base={id:randomUUID(),action:'login',pluginId,recipeId,revision:1}
  const profile={projectId:WORKSPACE_ID,agentSetup:true,harnesses:[{id:pluginId,status:'login_required'}]}
  const journal={heartbeat() {},claimSetup(){throw Error('unexpected execution')}}
  for(const input of [base,{...base,command:'login'}, {...base,link},base]){
    const replies=[]
    await runAgentSetup(journal,profile,input,new AbortController().signal,body=>{replies.push(body);return {ok:true}})
    expect(replies.at(-1)).toMatchObject({status:'failed',code:'unsupported'})
    profile.installations={qoder:{id:recipeId}}
    if (input.link) profile.harnesses[0].status='ready'
  }
})
