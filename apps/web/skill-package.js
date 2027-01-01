import { h, hint, tool } from "./ui.js"

export function lengthOf(version) {
  return version?.length ?? [...(version?.text ?? "")].length + (version?.files ?? []).reduce((n,f)=>n+[...f.path].length+[...f.text].length,0)
}

export function packageFiles(source) {
  let files = source?.files ?? []
  const picker = h("input",{type:"file",multiple:true,accept:".md,.txt,.csv,.json,.yaml,.yml","aria-label":"添加参考文件"})
  const note = h("div",{className:"hint",role:"status"})
  const rows = h("div")
  let loading = false
  function set(next) {
    if (!Array.isArray(next)||next.length>12||next.some(f=>typeof f?.path!=="string"||typeof f.text!=="string"))
      throw new Error("请选择有效的 Skill 包，最多 12 个参考文件。")
    files = next
    rows.replaceChildren(...files.map(({path,text},i)=>h("details","skill-reference",
      h("summary","",h("code","truncate grow",path),hint([...text].length+" 字"),
        tool("移除 "+path,"cross",e=>{e.preventDefault(); set(files.filter((_,index)=>i!==index))})),
      h("pre","kb-text",text))))
  }
  set(files)
  picker.onchange=async()=>{
    const selected=[...picker.files]
    loading=true
    try {
      if(files.length+selected.length>12||selected.some(f=>f.size>49152))
        throw new Error("最多 12 个参考文件，单文件上限 48 KiB。")
      const entries=await Promise.all(selected.map(async file=>({
        path:file.name,text:new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer())
      })))
      set([...files,...entries])
      note.textContent=""
    } catch(err) { note.textContent=err.message }
    finally { picker.value="";loading=false }
  }
  return { field:h("section","skill-file",h("strong","","参考文件"),picker,rows,note,
    hint("可选，支持 Markdown、TXT、CSV、JSON、YAML。正文与文件合计最多 24,000 字，按选定版本全文交给智能体。")),
    set, value(){
      if (loading) throw new Error("正在读取参考文件，请稍候。")
      return files
    } }
}

export function downloadPack(v) {
  const body=JSON.stringify({format:"dubhive.skill.v1",name:v.name,description:v.description,text:v.text,files:v.files??[]},null,2)
  const href=URL.createObjectURL(new Blob([body],{type:"application/json"}))
  h("a",{download:"skill-v"+v.revision+".json",href}).click()
  setTimeout(()=>URL.revokeObjectURL(href),5000)
}
