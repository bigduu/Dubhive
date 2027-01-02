// Public, data-only catalog. Executables, arguments and account paths are Client-only.
export const agentPlugins = Object.freeze([
  { id:'bamboo', name:'Bamboo', preinstalled:true, description:'DubHive 默认执行端，支持独立工作目录和持久化会话。' },
  { id:'codex', name:'Codex', description:'通过 Codex ACP 适配器连接 OpenAI Codex。' },
  { id:'claude', name:'Claude Code', description:'通过 Claude Agent ACP 适配器连接 Claude Code。' },
  { id:'qoder', name:'Qoder CLI', description:'使用 Qoder CLI 原生 ACP 服务。' },
  { id:'zcode', name:'ZCode', description:'使用 ZCode CLI 和第三方社区 ACP 桥。' },
  { id:'kimi', name:'Kimi Code', description:'使用 Kimi Code 原生 ACP 服务。' },
].map(Object.freeze))

// A peer can select capabilities, never supply a label, control type or script.
export function pluginFields(capabilities) {
  const fields = []
  if (capabilities?.model !== false)
    fields.push({ key:'modelId', scope:'agent', type:'text', label:'ACP 模型 ID' })
  const mode = capabilities?.nativeProject
  if (mode === 'optional' || mode === 'required')
    fields.push({ key:'nativeProjectId', scope:'project', type:'select', label:'原生项目', required:mode === 'required' })
  return fields
}
