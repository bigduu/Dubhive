import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createAccess } from '../apps/server/access.js'
import { clientCommands } from '../apps/server/client-commands.js'
import { runtimeRegistry } from '../apps/server/runtime-registry.js'
import { runtimePool } from '../apps/server/runtime-pool.js'
import { records } from '../apps/server/storage/records.js'
import { workspaceExecution } from '../apps/server/workspace-execution.js'
import { grantStore } from '../apps/server/storage/grant.js'

test('a detached receipt cannot trigger events or automations in the registration project', () => {
  const db = new Database(':memory:')
  try {
    const access = createAccess(db)
    const { store } = workspaceExecution(db, records(db))
    const registry = runtimeRegistry(db, store, access.allowed)
    db.exec(`INSERT INTO access_projects VALUES ('a','甲'), ('b','乙');
      INSERT INTO access_users(id,name,passwordHash,admin) VALUES ('owner','管理人','',1);
      INSERT INTO access_grants VALUES ('a','user','owner','owner'), ('b','user','owner','owner');`)
    const { code } = registry.pair({id:'owner'}, 'http://localhost', 'a', '甲')
    const registration = registry.register({code, name:'工作机', workspace:'目录', harness:'ACP'}, store.resources.addDevice)
    const { deviceId, token } = registration
    const binding = 'second'
    const grant = store.resources.link({kind:'runtime', actor:'owner', target:'b', resource:deviceId, device:deviceId, binding})
    store.put('b', 'device', { id:binding, shared:true })
    store.put('b', 'assignment', { id:'job', deviceId:binding, generation:1, status:'queued', ticketId:'ticket' })
    const pool = runtimePool(db, store, () => { throw new Error('withdrawn job reached a live queue') })
    const client = clientCommands({ registry, pool })
    grantStore(db).revoke('b', grant, new Date().toISOString())
    const event = {}
    const receipt = { id:'job', generation:1, bindingId:binding, status:'not_started' }
    expect(client('report', 'Bearer ' + token, receipt, event)).toEqual({ok:true})
    expect(event).toEqual({})
  } finally {
    db.close()
  }
})
