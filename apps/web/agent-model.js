import { field, h, hint, select, warning } from "./ui.js"
import { modelField } from "./plugin-config.js"
import { harnessFor } from "./harnesses.js"

// Unsaved choices belong to one exact device and harness. A copy or draft
// never borrows the source agent's provider authorization.
export function agentModel(bot, deviceId, harnessId, modelId, modelProfileId) {
  const key = (device,harness) => JSON.stringify([device,harness])
  const cache = new Map()
  if (modelId || modelProfileId) cache.set(key(deviceId,harnessId),{modelId,modelProfileId})

  return function modelControl() {
    const node = h("div","studio-model")
    let read
    function render(device,harness) {
      const pair = key(device?.id,harness?.id)
      const same = bot && bot.deviceId===device?.id && harnessFor(device,bot.harnessId)?.id===harness?.id
      const initial = cache.get(pair) ?? (same ? bot : {})
      const options = device?.modelProfiles?.[harness?.id] ?? []
      const required = harness?.profileRequired
      const spec = !required && modelField(harness)
      const configured = initial.modelProfileId
      const missing = configured && !options.some(p=>p.id===configured)
      const mode = missing ? "" : configured || (required ? "" : "default")
      const picker = (options.length || required || missing) && select("模型配置","modelProfileId",[
        ...(!mode ? [["",missing ? "原配置已失效，请重新选择" : "请选择工作空间模型配置"]] : []),
        ...(!required ? [["default",spec ? "使用执行端设置或指定 ACP 模型" : "使用执行端设置"]] : []),
        ...options.map(p=>[p.id,p.name+" · "+p.model]),
      ],mode)
      const control = spec && field(spec.label,spec.key,{ optional:true,maxLength:120,
        value:initial.modelId ?? "",placeholder:"默认使用执行端设置" })
      const note = hint("")
      node.hidden = !picker && !control
      node.replaceChildren(...[picker,control,note].filter(Boolean))
      if (required && !options.length) {
        node.replaceChildren(warning(device.borrowed || !device.modelProfiles
          ? "此执行端需要专属模型配置。请使用已授权的工作空间智能体，或更换执行端。"
          : "请先为该执行端启用工作空间模型配置。"))
        read = () => null
        return
      }
      read = () => {
        const value = picker ? picker.lastChild.value : "default"
        if (!value) return null
        return value==="default" ? {modelId:control ? control.lastChild.value.trim() : ""}
          : {modelProfileId:value}
      }
      function sync() {
        const value = read()
        if (control) control.hidden = control.lastChild.disabled = !value || !!value.modelProfileId
        note.textContent = !value ? "选择后才可使用 AI 辅写和保存。" : value.modelProfileId
          ? "复用工作空间中的模型和密钥。项目仅能通过获授权的智能体使用。"
          : control ? "仅填写此执行端支持的 ACP 模型 ID，留空使用默认模型。" : "模型由执行端管理。"
        if (value) cache.set(pair,value)
      }
      if (picker) picker.lastChild.onchange = sync
      if (control) control.lastChild.oninput = sync
      sync()
    }
    return {node,render,value:()=>read()}
  }
}
