import { button, choice, field, h, hint, select } from "./ui.js"
import { formError, message } from "./form-kit.js"
import { loopback, endpointError } from "./model-validation.js"
import { magpiePicker } from "./magpie-picker.js"
import { sealModelProfile } from "./seal-configuration.js"

export const protocols = {
  magpie:"Magpie · 本机网关", openai:"OpenAI 兼容", anthropic:"Anthropic Messages", gemini:"Google Gemini",
}
const guidance = {
  magpie:"在所选 Client 上读取本机网关的模型。网关未开启鉴权时可留空密钥。",
  openai:"Bamboo、Kimi Code 和 ZCode 使用 Chat Completions，Codex 使用 Responses。请确认服务支持所需接口。",
  anthropic:"供 Claude Code 使用。填写兼容 Messages 的服务根地址。",
  gemini:"通过 Bamboo 连接 Google Gemini 官方服务。",
}

export function modelProfileForm(ctx,clients,create) {
  const name = field("配置名称","name",{maxLength:80,autocomplete:"off",placeholder:"例如「研发 · 代码审查」"})
  const suggested = clients.find(c=>c.magpiePort)
  const protocol = select("接口","protocol",Object.entries(protocols),suggested ? "magpie" : "openai")
  const menu = protocol.querySelector("select")
  const options = clients.map(c=>[c.id,c.label])
  const gateway = select("读取模型并授权的 Client","gateway",options,(suggested ?? clients[0]).id)
  const machine = gateway.querySelector("select")
  const targets = h("fieldset","choices")
  const opts = {dir:"ltr",autocomplete:"off",spellcheck:false,autocapitalize:"none"}
  const endpoint = field("服务地址","baseUrl",{...opts,type:"url",maxLength:512})
  const key = field("API 密钥","key",{...opts,type:"password",autocomplete:"new-password",maxLength:1023})
  const identifier = field("模型 ID","model",{...opts,maxLength:120,placeholder:"输入服务支持的模型 ID"})
  const trust = choice("trustBridge","1",false,"允许 ZCode 的社区 ACP 桥读取此配置和密钥。")
  const [title,url,secret,model,consent] = [name,endpoint,key,identifier,trust].map(el=>el.querySelector("input"))
  const help = hint("")
  const catalog = h("div")
  const fail = formError()
  const node = h("section","plugin-model-form",name,protocol,gateway,targets,endpoint,help,key,
    catalog,identifier,trust,hint("密钥会在浏览器中分别加密给所选 Client。保存后，可为多个执行端启用同一配置。"),fail)
  const save = button("保存配置","check",submit,"primary","save-model-profile")
  let picker
  function resetKey() {
    url.setCustomValidity("")
    secret.value = ""
    secret.setCustomValidity("")
    consent.checked = false
    key.hidden = secret.disabled = menu.value!=="magpie" && loopback.test(url.value)
    secret.required = menu.value!=="magpie" && !secret.disabled
  }
  function configure() {
    picker?.close()
    picker = null
    const client = clients.find(c=>c.id===machine.value)
    const type = menu.value
    const magpie = type==="magpie"
    targets.hidden = magpie && clients.length===1
    targets.replaceChildren(h("legend","",magpie ? "同时授权其他 Client（相同端口、模型与网关密钥）" : "授权 Client"),
      ...clients.filter(c=>!magpie || c.id!==client.id).map(c=>choice("device",c.id,clients.length===1,c.label)))
    gateway.hidden = machine.disabled = !magpie
    endpoint.hidden = url.disabled = type==="gemini"
    url.value = magpie ? "http://127.0.0.1:"+(client.magpiePort ?? 3425)+"/v1" : ""
    url.placeholder = type==="anthropic" ? "https://api.anthropic.com" : "https://…/v1"
    help.textContent = guidance[type]
    key.querySelector("span").textContent = magpie ? "网关密钥（选填）" : "API 密钥"
    secret.placeholder = magpie ? "仅填写 Magpie 网关密钥" : "填写与此服务对应的密钥"
    trust.hidden = !["openai","magpie"].includes(type)
    resetKey()
    model.value = ""
    model.setCustomValidity("")
    message(fail)
    catalog.hidden = !magpie
    catalog.replaceChildren()
    if (magpie) {
      picker = magpiePicker(ctx,{client,url,secret,model})
      catalog.append(picker.node)
    }
  }
  url.oninput = resetKey
  targets.onchange = () => { consent.checked = false }
  secret.oninput = () => { secret.setCustomValidity(""); consent.checked = false }
  model.oninput = () => model.setCustomValidity("")
  title.oninput = () => title.setCustomValidity("")
  machine.onchange = menu.onchange = configure
  node.onkeydown = event=>{
    if (event.key==="Enter" && [title,url,secret,model].includes(event.target) && !event.isComposing) {
      event.preventDefault()
      submit()
    }
  }
  async function submit() {
    if (save.disabled || !node.isConnected) return
    const magpie = menu.value==="magpie"
    const ids = Array.from(targets.querySelectorAll("input:checked"),el=>el.value)
    if (magpie) ids.unshift(machine.value)
    if (!ids.length) return message(fail,"请至少选择一台可信的 Client。")
    if (ids.length>32) return message(fail,"每个配置最多授权 32 台 Client。")
    const baseUrl = url.value.trim(), apiKey = secret.disabled ? "" : secret.value
    const meta = {model:model.value.trim(),protocol:menu.value,trustBridge:!trust.hidden && consent.checked}
    title.setCustomValidity(title.value.trim() ? "" : "请填写配置名称。")
    url.setCustomValidity(url.disabled ? "" : endpointError(baseUrl,magpie))
    secret.setCustomValidity(/^[!-~]{0,1023}$/.test(apiKey) ? "" : "密钥不能包含空格或控制字符。")
    model.setCustomValidity(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(meta.model) && !meta.model.includes("//") ? "" : "请填写有效的模型 ID。")
    if (![title,url,secret,model].every(input=>input.reportValidity())) return
    message(fail)
    save.disabled = node.inert = true
    secret.value = ""
    try {
      const id = crypto.randomUUID()
      const recipients = await Promise.all(ids.map(async deviceId=>{
        const {modelKey} = clients.find(c=>c.id===deviceId)
        const sealed = await sealModelProfile(modelKey,{deviceId,id,...meta},{baseUrl,apiKey})
        return {deviceId,modelKey,sealed}
      }))
      if (node.isConnected) await create({action:"create",id,name:title.value.trim(),...meta,recipients})
    } catch (error) {
      message(fail,error.status ? error.message : "保存未确认，请通过 HTTPS 或本机地址打开，刷新配置列表后核对。")
    } finally {
      save.disabled = node.inert = false
    }
  }
  return {node,save,close() { picker?.close(); secret.value = "" },start:configure}
}
