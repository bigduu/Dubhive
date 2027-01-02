import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { createAccess } from '../apps/server/access.js'
import { createLibrary } from '../apps/server/library.js'
import { records } from '../apps/server/storage/records.js'
import { workspaceExecution } from '../apps/server/workspace-execution.js'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

test('saving an unchanged project agent keeps workspace consent and separate project grants', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dubhive-agent-library-'))
  const server = createServer({ home, port:0 })
  try {
    const owner = connection(server)
    await owner.request('setup', { name:'Owner', password:crypto.randomUUID() })
    const direct = await owner.request('projects', { name:'Direct' })
    const other = await owner.request('projects', { name:'Other' })
    const { code } = await owner.project(direct, 'pair', {})
    const { token, deviceId } = await owner.client('register', { code, name:'Runner', harness:'ACP', workspace:'local' })
    await connection(server,token).client('poll', { sharedProjects:true, sessions:true, nativeSessions:true })
    const data = { name:'Writer', instructions:'Write', deviceId }
    const { id, revision } = await owner.project(direct, 'bots', data)
    const shared = await owner.request('library/bots', { ...data, id, revision, workspaceShared:true, allowChat:true })
    const alias = await owner.request('library/grant', { operationId:crypto.randomUUID(), targetId:other.id, resourceId:id, revision })

    const input = { ...data, id, revision, workspaceShared:false, allowChat:false }
    const saved = await owner.project(direct, 'bots', input)
    expect(saved.revision).toBe(revision)
    expect(saved.allowChat).toBeUndefined()
    const library = async () => (await owner.request('board?library=1')).library.bots.find(bot => bot.id===id)
    expect(await library()).toMatchObject({ revision, workspaceShared:true, allowChat:true, sharingRevision:shared.sharingRevision })
    const changed = await owner.project(direct, 'bots', { ...input, avatar:'🦊' })
    expect(changed.revision).toBe(revision)
    expect(await library()).toMatchObject({ revision, workspaceShared:true, allowChat:true, sharingRevision:shared.sharingRevision+1 })
    expect((await owner.board(other)).bots).toMatchObject([{ id:alias.id, revision, avatar:'🦊' }])
    await owner.request('library/revoke', { operationId:crypto.randomUUID(), grantId:alias.id })
    expect((await owner.board(other)).bots).toEqual([])
    expect((await owner.board(direct)).bots).toMatchObject([{ id, revision }])
    expect(await library()).toMatchObject({ workspaceShared:true, allowChat:true })

    const grant = await owner.request('library/grant', { operationId:crypto.randomUUID(), targetId:other.id, resourceId:id, revision })
    expect(grant.id).not.toBe(alias.id)
    await owner.project(other, 'bots', { ...input, id:grant.id }, 403)
    await owner.project(direct, 'bots', { ...input, instructions:'Review' }, 409)
    const updated = await owner.project(direct, 'bots', { ...changed, instructions:'Review' })
    expect(updated.revision).toBe(revision+1)
    expect((await owner.board(other)).bots).toEqual([])
    expect((await owner.board(direct)).bots).toMatchObject([{ id, revision:updated.revision }])
  } finally {
    await server.stop()
    rmSync(home, { recursive:true, force:true })
  }
})

test('a cached project scope cannot manage the workspace or keep writing after demotion', () => {
  const db = new Database(':memory:')
  try {
    const access = createAccess(db)
    const { store } = workspaceExecution(db, records(db))
    const library = createLibrary(db, store, access, {})
    db.exec(`INSERT INTO access_projects VALUES ('p','Project');
      INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('u','Owner','',1);
      INSERT INTO access_grants VALUES ('p','user','u','owner')`)
    const user = { id:'u', admin:true, name:'Owner' }
    const scope = access.commandScope(user,'p')
    const projectSave = project => library.projectCommand(project, 'bots', {}, null, {})
    expect(() => projectSave(access.commandScope(user,WORKSPACE_SCOPE))).toThrow(expect.objectContaining({ status:403 }))
    db.exec("UPDATE access_grants SET role='viewer' WHERE projectId='p'")
    expect(() => projectSave(scope)).toThrow(expect.objectContaining({ status:403 }))
    const save = () => library.command(user, 'bots', { operationId:'create', name:'Draft', instructions:'Write' }, {})
    expect(save().name).toBe('Draft')
    db.exec("UPDATE access_users SET disabled=1 WHERE id='u'")
    expect(save).toThrow(expect.objectContaining({ status:403 }))
  } finally {
    db.close()
  }
})
