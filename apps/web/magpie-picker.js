import { picker } from "./picker.js"
import { sealCatalog } from "./seal-configuration.js"
import { button, h } from "./ui.js"

const errors = {
  auth:"请填写或核对 Magpie 网关密钥，再刷新模型。",
  offline:"无法连接网关，请确认所选 Client 上的 Magpie 已启动。",
  unsupported:"此地址未提供可用的模型列表，可手动填写模型 ID。",
  empty:"Magpie 暂无可用模型，可手动填写模型 ID。",
}

export function magpiePicker(ctx,{client,url,secret,model}) {
  const userId = ctx.board.user.id
  const deviceId = client.id
  const status = h("span",{className:"hint grow",role:"status"})
  const refresh = button("刷新模型","refresh",()=>load(true),"quiet","magpie-refresh")
  const choices = picker("Magpie 模型","",[],"",true)
  const select = choices.querySelector("select")
  select.id = "magpie-models"
  choices.hidden = true
  const node = h("div","plugin-picker",choices,h("div","row",status,refresh))
  let active, timer, mounted = false

  function clear() {
    clearTimeout(timer)
    active?.abort()
    active = null
    refresh.disabled = false
    choices.hidden = true
    select.replaceChildren()
  }
  function changed() {
    clear()
    status.textContent = "刷新模型后可搜索，也可手动填写模型 ID。"
    if (!secret.value && !url.disabled) timer = setTimeout(load,500)
  }
  function manual() {
    clear()
    status.textContent = "网关密钥已更改，请刷新模型。"
  }
  function show(models) {
    const ids = [...new Set(models.filter(id=>typeof id==="string" && id!==secret.value &&
      /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(id) && !id.includes("//")))].slice(0,64)
    if (!ids.length) return status.textContent = errors.empty
    const prompt = new Option("搜索并选择模型","")
    prompt.hidden = true
    select.replaceChildren(prompt,...ids.map(id=>new Option(id,id)))
    select.value = ids.includes(model.value) ? model.value : ""
    choices.hidden = false
    status.textContent = "已读取 "+ids.length+" 个模型，也可手动填写模型 ID。"
  }
  select.onchange = () => {
    if (!select.value || model.disabled) return
    model.value = select.value
    model.dispatchEvent(new Event("input",{bubbles:true}))
  }
  function sync() {
    if (select.value && model.value!==select.value) {
      select.value = ""
      select.dispatchEvent(new Event("change"))
    }
  }

  async function load(useKey=false) {
    clear()
    if (!node.isConnected || url.disabled || !mounted) return
    if (secret.value && !useKey) return manual()
    const baseUrl = url.value
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(baseUrl) || !URL.canParse(baseUrl) ||
        new URL(baseUrl).href!==baseUrl) return status.textContent = "请核对本机 Magpie 的地址和端口。"
    if (!/^[!-~]{0,1023}$/.test(secret.value)) return status.textContent = errors.auth
    status.textContent = "正在从所选 Client 读取模型…"
    refresh.disabled = true
    const request = active = new AbortController()
    const signal = AbortSignal.any([request.signal,AbortSignal.timeout(15000)])
    const current = () => active===request && node.isConnected && !url.disabled && url.value===baseUrl
    try {
      const operationId = crypto.randomUUID()
      const sealed = await sealCatalog(client.setupKey,{deviceId,operationId},{baseUrl,apiKey:secret.value})
      if (!current()) return
      const post = data=>ctx.api("/model-profiles",{userId,deviceId,operationId,...data},signal)
      let result = await post({action:"catalog",sealed})
      while (result.status==="pending") {
        await new Promise(resolve=>setTimeout(resolve,800))
        if (!current()) return
        signal.throwIfAborted()
        result = await post({action:"lookup"})
      }
      if (!current()) return
      if (result.status==="ready" && Array.isArray(result.models)) show(result.models)
      else status.textContent = Object.hasOwn(errors,result.error) ? errors[result.error] : errors.unsupported
    } catch {
      if (current()) status.textContent = signal.aborted ? "读取超时，请刷新模型或手动填写模型 ID。" :
        "暂时无法读取模型，请重新选择在线 Client 或手动填写模型 ID。"
    } finally {
      if (active===request) {
        refresh.disabled = false
        active = null
      }
    }
  }

  function close() {
    observer.disconnect()
    mounted = false
    clear()
    url.removeEventListener("input",changed)
    secret.removeEventListener("input",manual)
    model.removeEventListener("input",sync)
  }
  const observer = new MutationObserver(() => {
    if (mounted && !node.isConnected) return close()
    if (!mounted && node.isConnected) {
      mounted = true
      url.addEventListener("input",changed)
      secret.addEventListener("input",manual)
      model.addEventListener("input",sync)
      load()
    }
  })
  observer.observe(document.body,{childList:true,subtree:true})
  // A dialog can be abandoned before the fragment is ever mounted.
  timer = setTimeout(close,15000)
  return {node,close}
}
