import { button, h, hint, icon, tool } from "./ui.js"

const tabs = [["installed","已安装"],["official","官方插件"],["npm","npm 社区"]]
const officialNote = "Official 表示此适配清单由 DubHive 维护并随版本发布。请单独核实设备上的程序来源。"

export function pluginSource(item) {
  if (item.official) return item.preinstalled ? "官方预装" : "官方插件"
  return item.npm ? "npm 社区" : "手动导入"
}

function badge() {
  return h("span",{className:"plugin-official",title:officialNote},icon("verified"),"Official")
}

export function sourceDetails(item) {
  if (item.official) return h("div","plugin-trust",badge(),hint(officialNote))
  if (!item.npm) return hint("第三方清单。请核对清单提供者和本机程序的来源。")
  const {name,version,integrity} = item.npm
  return h("div","plugin-package",
    h("a",{href:"https://www.npmjs.com/package/"+name+"/v/"+version,target:"_blank",rel:"noopener noreferrer"},
      name+"@"+version,icon("expand")),
    hint("社区插件仅通过清单格式检查，未经 DubHive 官方审核。"),
    h("details","",h("summary","","npm 包完整性摘要"),h("code","",integrity)))
}

function identity(item,open) {
  const label = h("span","lib-identity",h("span","lib-icon",icon(item.preinstalled ? "cube" : "terminal")),
    h("strong",{className:"truncate",title:item.name},item.name),item.official && badge())
  return open ? button(label,null,open,"lib-open") : label
}

function installedTable(items,configure,permissions,connect) {
  const rows = items.map(item=>{
    const {id,name,enabled,version,config} = item
    const open = () => configure(item)
    const edit = tool("配置 "+name,"settings",open)
    const status = button(enabled ? "停用" : "启用",null,()=>configure(item,!enabled),"quiet")
    const selected = permissions.filter(([key])=>config[key])
    const allowed = selected.length === permissions.length ? "由执行端决定" : selected.map(([,title])=>title).join(" · ") || "基础会话"
    return h("tr",{className:"library-item","data-plugin":id,onclick:e=>{ if (!e.target.closest("button")) open() }},
      h("td","",identity(item,open)),
      h("td","",h("span","lib-origin",pluginSource(item),h("small","","v"+version))),
      h("td",{title:allowed},allowed),
      h("td","",h("span",{className:"lib-state","data-online":enabled},enabled ? "已启用" : "已停用")),
      h("td","lib-action",h("div","row",
        enabled && button("接入 Client",null,()=>connect(item),"light"),edit,status)))
  })
  return h("table",{className:"lib-table","data-resource":"plugin","aria-label":"工作空间插件"},
    h("thead","",h("tr","",["插件","来源与版本","允许的能力","状态","操作"].map(name=>h("th",{scope:"col"},name)))),
    h("tbody","",rows))
}

function discoveryList(ctx,items,review) {
  return h("ul","plugin-catalog",items.map(item=>{
    const {id,version,npm,description} = item
    const installed = ctx.board.plugins.find(p=>p.id===id)
    const same = installed && installed.version===version && installed.npm?.name===npm?.name &&
      installed.npm?.integrity===npm?.integrity
    const open = installed ? null : () => review(ctx,item)
    const label = same ? "已安装" : installed ? "标识已占用" : "安装"
    const action = button(label,installed ? null : "download",open,"light")
    action.disabled = !!installed
    return h("li",{"data-listing":npm?.name ?? id},
      h("div","grow",h("div","row",identity(item,open),h("span","plugin-version","v"+version),
        item.official && h("span","plugin-version",item.builtin ? "支持自动安装" : "手动接入")),
        npm ? h("div","plugin-meta",h("span","",npm.name),h("span","",id)) : null,
        description && hint(description)),action)
  }))
}

export function pluginBrowser(ctx,bar,{install,review,configure,permissions,workspaceModels,connect}) {
  const {filters,board} = ctx
  const npm = filters.pluginNpm ??= {items:[],next:0}
  const search = h("input",{type:"search",id:"library-search",name:"pluginSearch",value:filters.pluginSearch || "",
    placeholder:"搜索插件","aria-label":"搜索插件"})
  const count = h("span",{className:"lib-count","aria-live":"polite"})
  bar.append(h("label","lib-search",icon("search"),search),count,h("span","grow"),
    button("模型配置","cube",()=>workspaceModels(ctx),"quiet","workspace-models"),
    button("安装插件","plus",()=>install(ctx),"primary","library-create"))
  const choices = tabs.map(([tab,label])=>button(label,null,()=>{
    filters.pluginTab = tab
    render()
  },"quiet"))
  const nav = h("div",{className:"segmented",role:"group","aria-label":"发现插件"},choices)
  const content = h("div","plugin-results")
  const note = h("p","hint")
  const reload = tool("刷新 npm 目录","refresh",()=>fetchPage(0))

  // Keep a page request local to this view, including during background redraws.
  let watched
  async function load(offset) {
    const result = await ctx.api("/plugins/npm?offset="+offset)
    const index = new Map(offset===0 ? [] : npm.items.map(p=>[p.npm.name,p]))
    for (const item of result.plugins) index.set(item.npm.name,item)
    npm.items = [...index.values()]
    npm.next = result.nextOffset
    npm.retry = result.partial ? offset : null
  }
  function fetchPage(offset) {
    npm.error = false
    npm.retry = null
    npm.pending = load(offset).catch(()=>{ npm.error=true; npm.retry=offset })
      .finally(()=>{ npm.pending=null })
    render()
  }
  function render() {
    const tab = filters.pluginTab ?? "installed"
    const community = tab === "npm"
    const installed = tab === "installed"
    reload.hidden = !community
    reload.disabled = !!npm.pending
    choices.forEach((el,i)=>el.setAttribute("aria-pressed",tabs[i][0]===tab))
    note.textContent = installed ? "已预装 Bamboo 插件。在「官方插件」添加其他 Agent，再选择 Client 接入。" :
      community ? "仅展示带 dubhive-plugin 关键词且清单合规的包。社区插件未经官方审核。" : officialNote
    if (community && !npm.pending && npm.next===0 && npm.retry==null) return fetchPage(0)
    const items = installed ? board.plugins : community ? npm.items : board.officialPlugins
    const query = search.value.trim().toLowerCase()
    const matches = items.filter(p=>[p.name,p.id,p.description,p.npm?.name].join(" ").toLowerCase().includes(query))
    count.textContent = matches.length
    content.replaceChildren()
    if (matches.length) {
      const edit = (item,enabled)=>configure(ctx,item,enabled)
      content.append(installed ? installedTable(matches,edit,permissions,connect) : discoveryList(ctx,matches,review))
    } else if (!community || (!npm.pending && npm.retry==null)) {
      content.append(h("div","lib-empty",icon(query ? "search" : "cube"),
        hint(query ? "没有匹配的插件" : npm.next!=null ? "本页暂无符合条件的插件" : "暂无符合条件的社区插件"),
        !query && hint("发布插件时，请在 package.json 中添加 dubhive-plugin 关键词，并在 dubhive 字段填写插件清单。"),
        query && button("清除搜索",null,()=>{ search.value=""; search.oninput() })))
    }
    if (!community) return
    if (npm.pending) {
      content.append(h("div",{className:"plugin-more",role:"status"},"正在读取 npm 目录…"))
      if (watched !== npm.pending) {
        watched = npm.pending
        watched.then(()=>{ if(content.isConnected && filters.pluginTab==="npm") render() })
      }
    } else if (npm.retry!=null) {
      content.append(h("div",{className:"plugin-more",role:"status"},
        npm.error ? "暂时无法读取 npm 目录" : "部分包信息未能加载",button("重试","refresh",()=>fetchPage(npm.retry))))
    }
    if (!npm.pending && !npm.error && npm.next!=null) {
      content.append(h("div","plugin-more",button("加载更多","down",()=>fetchPage(npm.next))))
    }
  }
  search.oninput = () => { filters.pluginSearch = search.value; render() }
  render()
  return h("section","library",h("div","plugin-nav",nav,note,reload),content)
}
