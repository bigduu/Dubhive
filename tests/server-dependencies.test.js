import { expect, test } from 'bun:test'
import { dirname, relative, resolve } from 'node:path'

test('server modules have no import cycles and only composition roots assemble business services', async () => {
  const root = resolve(import.meta.dir, '../apps/server')
  const scanner = new Bun.Transpiler({ loader:'js' })
  const owners = new Map([
    ...['work', 'automations', 'workflows', 'library', 'catalog', 'chats', 'runtime-pool', 'runtime-registry', 'capacity']
      .map(name => [name + '.js', 'index.js']),
    ['agent-library.js','library.js'], ['workflow-definition.js','workflows.js'], ['workflow-bindings.js','workflows.js'],
    ['chat-client.js','chats.js'], ['chat-turns.js','chats.js'], ['agent-design.js','chats.js'],
    ['assignment-client.js','work.js'], ['routing-client.js','routing.js'],
    ['ticket-commands.js', 'work.js'], ['routing.js', 'work.js'], ['dispatch.js', 'work.js'],
  ])
  const graph = new Map()
  for (const file of new Bun.Glob('**/*.js').scanSync({ cwd:root, absolute:true })) {
    const name = relative(root, file)
    const imports = scanner.scanImports(await Bun.file(file).text())
      .filter(entry => entry.path.startsWith('.'))
      .map(entry => relative(root, resolve(dirname(file), entry.path)))
    for (const target of imports) {
      if (owners.has(target)) expect(name, name + ' imports ' + target).toBe(owners.get(target))
    }
    graph.set(name, imports)
  }
  const done = new Set()
  function visit(name, path) {
    if (done.has(name) || !graph.has(name)) return
    if (path.includes(name)) throw new Error([...path, name].join(' -> '))
    for (const target of graph.get(name)) visit(target, [...path, name])
    done.add(name)
  }
  for (const name of graph.keys()) visit(name, [])
})
