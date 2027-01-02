// Public, data-only catalog. Executables, arguments and account paths are Client-only.
export const agentPlugins = Object.freeze([
  { id:'bamboo', name:'Bamboo' },
  { id:'codex', name:'Codex' },
  { id:'claude', name:'Claude Code' },
  { id:'qoder', name:'Qoder' },
  { id:'zcode', name:'ZCode' },
  { id:'kimi', name:'Kimi Code' },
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
