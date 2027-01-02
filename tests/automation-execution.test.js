import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { WORKSPACE_SCOPE } from '../packages/resource-wire.js'
import { createAccess } from '../apps/server/access.js'
import { createAutomations } from '../apps/server/automations.js'
import { createAccountStore } from '../apps/server/storage/account.js'
import { automationStore } from '../apps/server/storage/automation.js'
import { records } from '../apps/server/storage/records.js'

test('a rejected automation rolls back ticket creation but commits its attention entry and hook receipt', () => {
  const db = new Database(':memory:')
  try {
    const access = createAccess(db)
    const user = { id:'author', name:'Owner', admin:true }
    createAccountStore(db).create(user, 'unused')
    const scope = access.commandScope(user, WORKSPACE_SCOPE)
    const store = records(db)
    const rules = automationStore(db)
    const calls = []
    const automations = createAutomations(db, store, access, rules, {
      previewDispatch: () => 'Delivery',
      createTicket(context, input) {
        calls.push(context)
        store.put(context.projectId, 'ticket', { id:input.operationId, title:input.title })
        throw Object.assign(new Error('dispatch rejected'), { status:409 })
      },
    })
    const { id, token } = automations.command(scope, 'automations', {
      operationId:'create', kind:'webhook', name:'Delivery',
      template:{ title:'Build', description:'', acceptance:'Tests pass' },
      dispatch:{ workflowId:'delivery', workflowRevision:1 },
    })
    const deliver = () => automations.receive.immediate(id, 'Bearer ' + token, { eventId:'build' }).result
    expect(deliver().status).toBe('attention')
    expect(deliver()).toEqual({status:'attention', duplicate:true})
    expect(calls).toEqual([{ projectId:WORKSPACE_SCOPE, user:{id:user.id, name:user.name}, permissions:['dispatch'] }])
    expect(store.all(WORKSPACE_SCOPE,'ticket')).toEqual([])
    expect(rules.get(WORKSPACE_SCOPE,id).runs).toMatchObject([{status:'attention', reason:'dispatch rejected'}])
  } finally {
    db.close()
  }
})
