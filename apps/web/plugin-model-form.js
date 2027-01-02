import { button, choice, field, h, hint, icon, select } from "./ui.js"
import { formError, message } from "./form-kit.js"
import { sealConfiguration } from "./seal-configuration.js"

const presets = {
  bamboo:[["openai","OpenAI"],["anthropic","Anthropic"],["gemini","Google Gemini"]],
  kimi:[["moonshot","Kimi 开放平台 · 中国"]],
}
const loopback = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/

function endpointError(value,magpie) {
  if (!URL.canParse(value)) return "请填写完整的服务地址。"
  const url = new URL(value)
  if (loopback.test(value) && url.href===value) return ""
  if (magpie) return "Magpie 仅支持此 Client 上的 http://127.0.0.1:端口/v1。"
  if (!value.startsWith("https://") || url.username || url.password || /[%?#@\\\s]/.test(value)) {
    return "请使用 HTTPS，地址中不能包含账号、查询参数或片段。"
  }
  if (url.hostname==="localhost" || url.hostname.startsWith("[") || /^\d+\./.test(url.hostname)) {
    return "HTTPS 服务请填写域名。本机网关请用 http://127.0.0.1:端口/v1。"
  }
  if (value.includes("..") || value.slice(8).includes("//") || !/^[a-zA-Z0-9._~/-]*$/.test(url.pathname)) {
    return "请核对 API 根路径，移除编码字符、连续的斜线和上级目录。"
  }
  return ""
}

export function modelForm(plugin,client,label,send) {
  const {id:pluginId,revision} = plugin
  const providerField = select("服务商","provider",[
    ["custom","自定义端点"],["magpie","Magpie · 本机网关"],...(presets[pluginId] ?? []),
  ],"custom")
  const menu = providerField.querySelector("select")
  const opts = {autocomplete:"off",spellcheck:false,autocapitalize:"none",dir:"ltr"}
  const endpoint = field("服务地址","baseUrl",{...opts,id:"plugin-base-url",type:"url",maxLength:512,
    placeholder:pluginId==="claude" ? "https://api.anthropic.com" : "https://…/v1"})
  const model = field("模型 ID","model",{...opts,id:"plugin-config-model",maxLength:120,placeholder:"填写该服务支持的模型 ID"})
  const key = field("API 密钥","apiKey",{...opts,id:"plugin-api-key",type:"password",maxLength:1023,autocomplete:"new-password"})
  const [url,id,secret] = [endpoint,model,key].map(el=>el.querySelector("input"))
  const protocol = {codex:"OpenAI Responses",claude:"Anthropic Messages"}[pluginId] ?? "OpenAI Chat Completions"
  const trust = pluginId==="zcode" && choice("trustBridge","1",false,"我允许社区 ACP 桥读取此 Client 的专用模型配置和密钥。")
  const agree = trust && trust.querySelector("input")
  const help = h("p",{className:"hint",id:"plugin-endpoint-help"})
  const fail = formError()
  const save = button("保存并检测","check",submit,"primary","plugin-config-save")
  const node = h("section",{className:"plugin-model-form",role:"group","aria-label":"模型与密钥"},
    h("div","row",icon("device"),h("strong","truncate",label)),providerField,endpoint,help,
    model,key,trust,hint("配置加密发送给所选 Client。检测通过后，此设备上使用该执行端的智能体都会切换配置，旧会话无法跨配置续接。"),fail)

  function syncKey() {
    secret.setCustomValidity("")
    if (trust) {
      trust.hidden = !secret.value
      agree.checked = false
      agree.required = !trust.hidden
    }
  }
  function syncEndpoint() {
    message(fail)
    url.setCustomValidity("")
    secret.value = ""
    key.hidden = secret.disabled = menu.value==="custom" && loopback.test(url.value)
    syncKey()
  }
  menu.id = "plugin-provider"
  menu.onchange = () => {
    const magpie = menu.value==="magpie"
    endpoint.hidden = url.disabled = help.hidden = !magpie && menu.value!=="custom"
    url.value = magpie ? "http://127.0.0.1:"+(client.magpiePort ?? 3425)+"/v1" : ""
    help.textContent = magpie ? "在「"+label+"」上启动 Magpie 并开启 "+protocol+"，端口可按需修改。"
      : "填写 "+protocol+" 兼容服务的 HTTPS 根地址。本机免密服务使用 http://127.0.0.1:端口/v1。"
    id.value = ""
    id.setCustomValidity("")
    key.querySelector("span").replaceChildren(magpie ? "Magpie 网关密钥" : "API 密钥")
    if (magpie) key.querySelector("span").append(h("small","","选填"))
    secret.required = !magpie
    secret.placeholder = magpie ? "只填写网关密钥，未启用鉴权可留空" : "仅在此 Client 的专用目录中保存"
    syncEndpoint()
  }
  menu.onchange()
  url.oninput = syncEndpoint
  id.oninput = () => id.setCustomValidity("")
  secret.oninput = syncKey
  node.onkeydown = event=>{
    if (event.key==="Enter" && event.target.tagName==="INPUT" && !event.isComposing) {
      event.preventDefault()
      submit()
    }
  }
  async function submit() {
    if (save.disabled || !node.isConnected) return
    const magpie = menu.value==="magpie"
    const baseUrl = menu.value==="moonshot" ? "https://api.moonshot.cn/v1" : url.value.trim()
    const model = id.value.trim()
    url.setCustomValidity(url.disabled ? "" : endpointError(baseUrl,magpie))
    id.setCustomValidity(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(model) && !model.includes("//") ? "" : "请填写有效的模型 ID。")
    const apiKey = secret.disabled ? "" : secret.value
    secret.setCustomValidity(!apiKey || /^[!-~]{1,1023}$/.test(apiKey) ? "" : "请填写密钥，不能包含空格。")
    if (agree) agree.required = Boolean(apiKey)
    if (![url,id,secret,agree].every(input=>!input || input.reportValidity())) return
    save.disabled = true
    try {
      const operationId = crypto.randomUUID()
      const provider = menu.value==="custom" ? "openai" : menu.value
      const payload = {baseUrl,model,apiKey,...((pluginId==="bamboo" || magpie) && {provider}),
        ...(agree?.checked && apiKey && {trustBridge:true})}
      secret.value = ""
      for (const input of node.querySelectorAll("input,select")) input.disabled = true
      const sealed = await sealConfiguration(client.setupKey,{deviceId:client.id,pluginId,revision,operationId},payload)
      if (node.isConnected && save.isConnected) send({operationId,sealed})
    } catch {
      for (const input of node.querySelectorAll("input,select")) input.disabled = false
      url.disabled = endpoint.hidden
      secret.disabled = key.hidden
      save.disabled = false
      message(fail,"配置加密失败，未发送。请通过 HTTPS 或本机地址打开 DubHive，刷新 Client 后重试。")
    }
  }
  return {node,save,focus:()=>menu.focus()}
}
