import qwen from '../../plugins/qwen-code/package.json'

// Pinned at Client build time. Neither a Workspace nor an npm manifest can
// supply a package, launcher, environment, model endpoint or install script.
export const agentRecipes = [{
  id:'qwen-code-0.36.1', pluginId:qwen.dubhive.id, manifest:qwen.dubhive,
  package:'@qwen-code/qwen-code', version:'0.36.1',
  note:'适用于 macOS 和 Linux。需本机 Node.js 和 127.0.0.1:45987 上的 qwen-native 模型，建议至少 32K 上下文。不会读取个人登录信息。',
  npm:{name:qwen.name,version:qwen.version,integrity:'sha512-SseMNEtDGRQciwBgd+gmHXlfBmpvuG4E83ifq5XuvuT+5mxGGOQsmyXOmwFtS2DPGm7v5mY5tbfAwD84HAjAEw=='},
}]

export function setupRecipe(pluginId,recipeId) {
  return agentRecipes.find(r => r.pluginId === pluginId && r.id === recipeId)
}

export function recipeFor(plugin) {
  const matches = (source,expected) => Object.entries(expected).every(([k,v]) => source?.[k] === v)
  return agentRecipes.find(r => matches(plugin,r.manifest) && matches(plugin.npm,r.npm))
}
