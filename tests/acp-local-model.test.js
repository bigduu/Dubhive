import { test, expect } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAcp } from '../packages/acp/index.js'
import { localModel } from '../packages/acp/local-model.js'
import { privateDirectory, sessionHome } from '../packages/acp/session-home.js'

const baseUrl = 'http://127.0.0.1:63370/v1'
const model = 'local-model'
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'dubhive-local-')))
  const create = name => {
    const path = join(root,name)
    mkdirSync(path,{mode:0o700})
    return path
  }
  const accountRoot = create('account')
  const file = join(accountRoot,'.dubhive-model.json')
  return {root,create,accountRoot,file,
    configure: data=>writeFileSync(file,JSON.stringify(data),{mode:0o600}),
    [Symbol.dispose]() { rmSync(root,{recursive:true,force:true}) }}
}

test('the managed endpoint accepts only a private loopback model specification',async () => {
  using f = fixture()
  expect(await localModel(f.accountRoot)).toBeUndefined()
  for (const url of ['https://remote.test/v1','http://127.0.0.1:60@example.test/v1',
    'http://localhost:1234/v1','http://127.0.0.1:99999/v1',baseUrl+'?key=value',baseUrl+'#x']) {
    f.configure({baseUrl:url,model})
    await expect(localModel(f.accountRoot)).rejects.toThrow()
  }
  for (const invalid of [{baseUrl,model,extra:true},{baseUrl,model:'a"\nunsafe = true'}]) {
    f.configure(invalid)
    await expect(localModel(f.accountRoot)).rejects.toThrow()
  }
  rmSync(f.file)
  symlinkSync(join(f.root,'outside'),f.file)
  await expect(localModel(f.accountRoot)).rejects.toThrow()
})

for (const id of ['claude','codex']) test(id+' pins the local endpoint without using another account or model',async () => {
  using f = fixture()
  const {accountRoot} = f
  const account = f.create('account/.'+id)
  const login = id==='codex' ? 'auth.json' : '.credentials.json'
  writeFileSync(join(account,login),'{}')
  f.configure({baseUrl,model})
  const client = {id,accountRoot,accountIdentity:await privateDirectory(accountRoot)}
  const storage = f.create('session')
  const home = await sessionHome(client,undefined,storage)
  try {
    expect(home.localModel).toBe(model)
    expect(existsSync(join(storage,'.'+id,login))).toBe(false)
    if (id==='codex') {
      const config = readFileSync(join(home.env.CODEX_HOME,'config.toml'),'utf8')
      expect(config).toContain(baseUrl)
      expect(config).toContain('model = "local-model"')
    } else {
      expect(home.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:63370')
      expect(home.env.ANTHROPIC_MODEL).toBe(model)
    }
  } finally { await home.close() }
  await expect(runAcp({...client,command:'/unavailable'},f.root,'prompt',{storage,modelId:'wrong'}))
    .rejects.toMatchObject({code:'ACP_MODEL'})
  f.configure({baseUrl,model:'changed'})
  await expect(sessionHome(client,undefined,storage)).rejects.toThrow('Session provider changed')
  rmSync(f.file)
  await expect(sessionHome(client,undefined,storage)).rejects.toThrow('Session provider changed')
})
