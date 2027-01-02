import qwen from '../../plugins/qwen-code/package.json'

// Pinned at Client build time. Neither a Workspace nor an npm manifest can
// supply a package, launcher, environment, model endpoint or install script.
const official = (pluginId, name, version, note) => ({
  id:pluginId+'-'+version, pluginId, package:name, version, note, builtin:true,
})

export const agentRecipes = [{
  id:'qwen-code-0.36.1', pluginId:qwen.dubhive.id, manifest:qwen.dubhive,
  package:'@qwen-code/qwen-code', version:'0.36.1',
  note:'适用于 macOS 和 Linux。需本机 Node.js 和 127.0.0.1:45987 上的 qwen-native 模型，建议至少 32K 上下文。不会读取个人登录信息。',
  npm:{name:qwen.name,version:qwen.version,integrity:'sha512-SseMNEtDGRQciwBgd+gmHXlfBmpvuG4E83ifq5XuvuT+5mxGGOQsmyXOmwFtS2DPGm7v5mY5tbfAwD84HAjAEw=='},
},
  official('bamboo','@bigduu/bamboo-agent','2027.1.1','含原生 ACP 和独立会话存储，支持 Apple 芯片和 Linux x64、arm64。'),
  official('codex','@openai/codex','0.180.0','同时安装 @agentclientprotocol/codex-acp 2.18.0。需要 Node.js 24。'),
  official('claude','@anthropic-ai/claude-code','2.1.358','同时安装 @agentclientprotocol/claude-agent-acp 0.120.1。需要 Node.js 24。'),
  official('qoder','@qoder-ai/qodercli','1.2.9','使用 Qoder CLI 原生 ACP，需要 Node.js 24。'),
  official('zcode','ZCode','4.2.4','提取 CLI 0.18.4，同时安装社区桥 zcode-acp-server 0.120.6，需 Node.js 24。'),
  official('kimi','@moonshot-ai/kimi-code','2.12.0','使用 Kimi Code 独立发行版。'),
]

export function setupRecipe(pluginId,recipeId) {
  return agentRecipes.find(r => r.pluginId === pluginId && r.id === recipeId)
}

export function recipeFor(plugin) {
  const matches = (source,expected) => Object.entries(expected).every(([k,v]) => source?.[k] === v)
  return agentRecipes.find(r => r.builtin
    ? plugin.builtin && r.pluginId === plugin.id && plugin.version === '1.0.0'
    : matches(plugin,r.manifest) && matches(plugin.npm,r.npm))
}
