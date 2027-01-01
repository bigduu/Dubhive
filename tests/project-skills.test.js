import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJournal } from '../apps/cli/journal.js'
import { execute, setup } from '../apps/cli/service.js'
import { sessionPool } from '../apps/cli/sessions.js'
import { createServer } from '../apps/server/index.js'
import { connection } from './http.js'

// Exercise the real CLI and wire protocol. Only the model is replaced by a scripted ACP peer.
test('Triage, workflow handoff and native rework keep local and shared Skill versions separate', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dubhive-skills-')))
  const start = () => createServer({ home: join(root, 'server'), port: 0, clientPort: 0 })
  let server = start()
  const journal = openJournal(join(root, 'client'))
  const sessions = sessionPool()
  try {
    const owner = connection({ get url() { return server.url } })
    await owner.request('setup', { name: '管理员', password: 'project-skills-test' })
    const project = await owner.request('projects', { name: '内容' })
    const post = (path, data) => owner.project(project, path, { operationId: crypto.randomUUID(), ...data })
    const board = () => owner.board(project)
    const first = await post('skills', { name: '初稿', description: '仅供选用', text: '# 写作\n\n说明来源。' })
    const revise = revision => post('skills', { id: first.id, revision, name: '校对', description: '',
      text: revision === 1 ? '逐一核对来源。' : '后来才发布的指引' })
    const second = await revise(1)
    await server.stop()
    server = start()
    expect((await board()).projectSkills).toEqual([second])

    const workspace = join(root, 'workspace'), config = join(root, 'config.json')
    const trace = join(root, 'trace'), answer = join(root, 'reply')
    mkdirSync(workspace)
    const local = { id: first.id, name: '本机排版', version: 'file-v1', text: '设备私有的格式要求' }
    const harness = { name: 'Scripted ACP', command: process.execPath,
      args: [join(import.meta.dir, 'client-peer.js'), 'delivery', trace, answer, 'resumable'] }
    writeFileSync(config, JSON.stringify({ harness, skills: [local] }))
    const { code } = await post('pair', {})
    await setup(journal, { server: server.clientUrl, code, name: '执行机', workspace, config })
    const profile = journal.profile()
    const { client } = connection({ url: server.clientUrl }, profile.token)
    const agent = (name, revision, withLocal = false) => post('bots', {
      deviceId: profile.deviceId, name, instructions: '遵守本轮要求', projectSkills: [{ id: first.id, revision }],
      skills: withLocal ? [{ id: local.id, version: local.version }] : [],
    })
    const classifier = await agent('分流', 1, true)
    const author = await agent('编辑', 1, true)
    const reviewer = await agent('复核', 2)
    const bind = bot => ({ botId: bot.id, botRevision: bot.revision })
    const flow = await post('workflows', { name: '发布', steps: [
      { ...bind(author), name: '起草' }, { ...bind(reviewer), name: '验稿', onFailure: 0 },
    ] })
    await post('tickets/triage-settings', { ...bind(classifier), revision: 0, mode: 'auto',
      targets: [{ kind: 'workflow', id: flow.id, revision: flow.revision }] })
    const t = await post('tickets', { title: '通知', acceptance: '依据完整' })
    const run = async reply => {
      const { job } = await client('poll', { sessions: true, nativeSessions: true })
      expect(job).not.toHaveProperty('projectSkills')
      expect(job.prompt).not.toContain(local.text)
      writeFileSync(answer, reply)
      await execute(journal, profile, job, undefined, sessions)
      expect(journal.status().receipt).toMatchObject({ id: job.id, status: 'completed' })
      const calls = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      return calls.findLast(call => call.method === 'session/prompt').params.prompt[0].text
    }
    const triage = await run('{"choice":"T1","reason":"适合发布"}')
    const newer = await revise(2)
    const draft = await run('完成初版')
    const check = await run('DUBHIVE_REWORK\n需要再核对一遍')
    await sessions.close()
    const rework = await run('已修订')
    const final = await run('复核通过')
    for (const [prompt, localCount, firstCount, secondCount] of [
      [triage, 0, 0, 0], [draft, 1, 1, 0], [check, 0, 0, 1], [rework, 0, 0, 0], [final, 0, 0, 1],
    ]) {
      expect(prompt).not.toContain(newer.text)
      expect(prompt).not.toContain(first.description)
      expect(prompt.split(local.text).length - 1).toBe(localCount)
      expect(prompt.split(first.text).length - 1).toBe(firstCount)
      expect(prompt.split(second.text).length - 1).toBe(secondCount)
    }
    expect(rework).toContain('需要再核对一遍')
    const review = await board()
    expect(review.assignments.map(a => a.projectSkills)).toEqual([first, second, first, second].map(
      ({ id, revision, name }) => [{ id, revision, name }]))
    expect(review.assignments[2].sessionMode).toBe('loaded')
    expect(JSON.stringify(review)).not.toContain(local.text)
    await post('tickets/' + t.id + '/review', { version: review.tickets[0].version, decision: 'accept' })
    expect((await board()).tickets[0].status).toBe('accepted')
  } finally {
    await sessions.close()
    journal.close()
    await server.stop()
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)
