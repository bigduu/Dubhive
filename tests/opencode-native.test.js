import { test, expect } from 'bun:test'
import { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { probeAcp } from '../packages/acp/index.js'
import { openJournal } from '../apps/cli/journal.js'
import { configure } from '../apps/cli/local.js'
import { grantRepository, nativeProjects } from '../apps/cli/native-projects.js'
import { openCheckout } from '../apps/cli/opencode-checkout.js'
import { git } from '../apps/cli/git-transport.js'
import manifest from '../examples/opencode-project/plugin.json'

// Opt in to a real installed binary. Exercise cold reload without making a model request.
const command = process.env.DUBHIVE_TEST_OPENCODE
test.skipIf(!command)('OpenCode confirms native owner before cold resume and rejects foreign grants', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'dubhive-open-')))
  const journal = openJournal(join(dir,'client'))
  const root = join(dir,'repo'), storage = join(dir,'home')
  try {
    for (const path of [root,storage]) mkdirSync(path,{mode:0o700})
    await git(root,'init','--quiet','--template=')
    await git(root,'-c','user.name=QA','-c','user.email=qa@localhost','commit','--allow-empty','-qm',randomUUID())
    const harness = {command,manifest,args:['acp','--pure'],projectAdapter:'opencode'}
    const profile = await configure({workspace:root,settings:{harness}})
    journal.register(profile)
    const params = {project:randomUUID(),plugin:manifest.id,name:'QA',repo:root}
    const [row] = await grantRepository(journal.home,params)
    expect(Object.keys(row).sort()).toEqual(['harnessId','key','name','projectId'])
    const job = {projectId:params.project,harnessId:row.harnessId,nativeProjectKey:row.key}
    expect(() => journal.nativeProject({...job,projectId:randomUUID()})).toThrow()
    await expect(grantRepository(journal.home,{...params,project:randomUUID()})).rejects.toThrow()
    const {repository,nativeId} = journal.nativeProject(job)
    const client = {...profile.harness,nativeProjectId:nativeId}
    const cwd = await openCheckout(repository,join(dir,'checkout'),false)
    const probe = (c, resumeId, location=cwd) => probeAcp(c,location,{storage,verifySession:true,resumeId,timeoutMs:30000})
    expect((await probe(client)).projectId).toBe(nativeId)
    function sessions() {
      const db = new Database(join(storage,'.local/share/opencode/opencode.db'),{readonly:true})
      try { return db.query('SELECT id,project_id,directory FROM session').all() }
      finally { db.close() }
    }
    const [session] = sessions()
    expect(session).toMatchObject({project_id:nativeId,directory:cwd})
    await expect(probe({...client,nativeProjectId:'global'},session.id)).rejects.toMatchObject({code:'ACP_PROJECT'})
    await expect(probe(client,session.id,root)).rejects.toMatchObject({code:'ACP_PROJECT'})
    expect((await probe(client,session.id)).projectId).toBe(nativeId)
    expect(sessions()).toEqual([session])
    nativeProjects(journal.home,'remove',{key:row.key})
    expect(() => journal.nativeProject(job)).toThrow()
  } finally {
    journal.close()
    rmSync(dir,{recursive:true,force:true})
  }
},120000)
