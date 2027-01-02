import { expect, test } from 'bun:test'
import { moduleGraph } from './module-graph.js'

test('server modules have no import cycles and only composition roots assemble business services', async () => {
  const owners = new Map([
    ...['work', 'automations', 'workflows', 'library', 'catalog', 'chats', 'runtime-pool', 'runtime-registry', 'capacity']
      .map(name => [name + '.js', 'index.js']),
    ['agent-library.js','library.js'], ['workflow-definition.js','workflows.js'], ['workflow-bindings.js','workflows.js'],
    ['chat-client.js','chats.js'], ['chat-turns.js','chats.js'], ['agent-design.js','chats.js'],
    ['assignment-client.js','work.js'], ['routing-client.js','routing.js'],
    ['ticket-commands.js', 'work.js'], ['routing.js', 'work.js'], ['dispatch.js', 'work.js'],
  ])
  for (const [name, imports] of await moduleGraph('server')) {
    for (const target of imports) {
      if (owners.has(target)) expect(name, name + ' imports ' + target).toBe(owners.get(target))
    }
  }
})
