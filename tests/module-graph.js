import { dirname, relative, resolve } from 'node:path'

export async function moduleGraph(app) {
  const root = resolve(import.meta.dir, '../apps', app)
  const scanner = new Bun.Transpiler({ loader:'js' })
  const graph = new Map()
  for (const file of new Bun.Glob('**/*.js').scanSync({ cwd:root, absolute:true })) {
    const name = relative(root, file)
    const imports = scanner.scanImports(await Bun.file(file).text())
      .filter(entry => entry.path.startsWith('.'))
      .map(entry => relative(root, resolve(dirname(file), entry.path)))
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
  return graph
}
