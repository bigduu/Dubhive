// Only the two supported controls can cross the plugin boundary. A project
// binding never becomes an agent form value or a workspace default.
const model = { key:"modelId", type:"text", scope:"agent", label:"ACP 模型 ID" }
const native = { key:"nativeProjectId", type:"select", scope:"project", label:"原生项目" }

function control(plugin, shape) {
  const field = plugin.fields?.find(f => f.key === shape.key && f.type === shape.type && f.scope === shape.scope)
  return field || (!plugin.fields && shape)
}

export function modelField(plugin) {
  if (!plugin?.capabilities) return model
  return plugin.capabilities.model && control(plugin, model)
}

export function projectField(plugin) {
  const mode = plugin?.capabilities?.nativeProject
  const field = (mode === "required" || mode === "optional") && control(plugin, native)
  return field && { ...field, required: mode === "required" }
}

export function nativeProblem(plugin) {
  if (plugin?.capabilities?.nativeProject === "required" && !plugin.nativeBound) return "需要绑定原生项目"
  if (plugin?.nativeUnavailable) return "原生项目授权已失效"
  return ""
}

export function pluginLabels(plugin) {
  const caps = plugin.capabilities
  return [plugin.supportsMcp && "MCP", caps?.model && "指定模型", caps?.resume && "原生续接",
    nativeProblem(plugin) || (plugin.nativeBound ? "已绑定原生项目" : projectField(plugin) && "可绑原生项目")].filter(Boolean)
}
