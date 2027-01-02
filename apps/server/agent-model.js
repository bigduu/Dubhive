import { check, field } from './data.js'

// A profile is a Client account reference. Only the Workspace editor can
// resolve one. Project grants inherit the agent's binding as a whole.
export function agentModel(input, harness, available) {
  const modelId = field(input.modelId,'ACP 模型 ID',120,true)
  const modelProfileId = field(input.modelProfileId,'模型配置',120,true)
  check(!/\s/.test(modelId), '模型 ID 请勿包含空白字符。')
  if (modelProfileId) {
    check(!modelId, '请选择工作空间模型配置或指定 ACP 模型 ID。')
    check(available, '请在工作空间配置智能体，再授权给项目。',403)
    check(harness.id && available(harness.id).some(profile=>profile.id===modelProfileId),
      '该模型配置未授权给当前设备和执行端，请重新选择。',403)
    return {modelProfileId}
  }
  return modelId ? {modelId} : {}
}
