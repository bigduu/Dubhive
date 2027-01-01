import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clientOptions } from '../apps/cli/index.js'
import { openJournal } from '../apps/cli/journal.js'
import { createAutostart } from '../apps/cli/autostart.js'

test('profiles isolate registrations, locks, service identities and default workspaces', async () => {
  const base = mkdtempSync(join(tmpdir(), 'dubhive-profiles-'))
  const service = createAutostart({ platform:'linux', userHome:base, configHome:base,
    run:async () => ({ code:0, stdout:'LoadState=not-found' }) })
  const journals = []
  try {
    expect(clientOptions(['status'], base)).toEqual({ home:base, args:['status'] })
    const qa = clientOptions(['--profile','qa','status'],base)
    expect(qa).toEqual(clientOptions(['status','--profile=qa'],base))
    expect(qa).toEqual({ home:join(base,'profiles','qa'), args:['status'] })
    const labels = new Set()
    for (const home of [base, qa.home, clientOptions(['status','--profile','dev-1'],base).home]) {
      const journal = openJournal(home)
      journals.push(journal)
      const workspace = join(home, 'workspace')
      journal.register({ workspace })
      labels.add((await service.serviceStatus(home)).label)
    }
    expect(labels.size).toBe(3)
    expect(new Set(journals.map(journal=>journal.profile().workspace)).size).toBe(3)
    for (const args of [['--profile'],['--profile='],['--profile','../'],['--profile','Dev'],
      ['--profile','dev','--profile=qa'],['--profile','x'.repeat(49)]]) {
      expect(()=>clientOptions(args,base)).toThrow()
    }
  } finally {
    for (const journal of journals) journal.close()
    rmSync(base, { recursive:true, force:true })
  }
})
