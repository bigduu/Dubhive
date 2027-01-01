import { button, h, icon, tool } from "./ui.js"

const line = (symbol,text,detail)=>h("div","row",symbol && icon(symbol),h("span","grow",text),detail)
const card = (...children)=>h("div","kb-art-card",children)
const slides = [
  ["整理项目资料","按文件夹整理规范和清单，直接搜索所有可见项目的标题和正文。",
    ()=>card(line("folder","交付手册"),h("strong","","发布前检查清单"),
      line("check","核对目标版本"),line("check","执行回归测试"),line("clock","确认回滚方案"))],
  ["派工时附加知识","为智能体勾选项目文档。工单保留派工时的版本，不受后续修改影响。",
    ()=>[card(line("tasks","准备发布说明"),line("doc","发布前检查清单","v2")),
      icon("down"),card(line("bot","开发智能体","已附加 1 份知识"))]],
  ["查看版本历史","对照历史内容，按版本讨论变更。恢复文档时会生成新版本，保留已有记录。",
    ()=>card(line("history","版本历史"),line("doc","v3 · 当前版本","今天"),
      line("chat","v2 · 讨论记录","昨天"),line("doc","v1 · 初稿","上周"))]
]

// The examples are static illustrations. Only explicit button or keyboard
// navigation changes the page, so a board poll never advances the guide.
function guide(state) {
  const cards=slides.map(([title,description,art])=>h("div","kb-slide",
    h("div",{className:"kb-art","aria-hidden":true},art()),
    h("div","kb-caption",h("h3","",title),h("p","",description))))
  const track=h("div",{className:"kb-track","aria-live":"polite","aria-atomic":true},cards)
  const dots = slides.map(([label],i)=>{
    const dot = button("",null,()=>show(i),"kb-dot")
    dot.setAttribute("aria-label",label)
    dot.title=label
    return dot
  })
  const prev=tool("上一页","arrow",()=>show(state.slide-1))
  const next=tool("下一页","arrow",()=>show(state.slide+1))
  function show(index) {
    state.slide=Math.max(0,Math.min(index,slides.length-1))
    track.style.transform="translateX(calc(-"+state.slide+" * (100% + 22px)))"
    cards.forEach((card,i)=>{
      card.inert=i!==state.slide
      card.setAttribute("aria-hidden",String(i!==state.slide))
      card.classList.toggle("kb-next",i===state.slide+1)
    })
    prev.disabled=state.slide===0
    next.disabled=state.slide===slides.length-1
    dots.forEach((dot,i)=>dot.setAttribute("aria-current",String(i===state.slide)))
  }
  show(state.slide??0)
  const panel=h("div",{className:"kb-guide",role:"group","aria-label":"知识库使用示例"},
    track,h("div","row kb-pages",dots,h("span","grow"),prev,next))
  panel.onkeydown=event=>{
    if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return
    event.preventDefault()
    show(({ArrowLeft:state.slide-1,ArrowRight:state.slide+1,Home:0,End:slides.length-1})[event.key])
    dots[state.slide].focus()
  }
  return panel
}

export function knowledgeIntro(state,{hasProjects,writable,create,newProject,privateCreate}) {
  const title=!hasProjects ? "暂无可见文档" : writable ? "把团队经验写成共享文档" : "还没有共享文档"
  const copy=!hasProjects ? privateCreate ? "先记下自己的想法。新建或加入项目后，还可以在这里查阅团队资料。" :
    "新建项目或加入已有项目后，就能在这里查阅共享资料。" :
    writable ? "写下团队约定、技术方案和交付经验。项目成员可以查阅，派工时也可以把资料交给智能体。" :
    privateCreate ? "项目管理员共享的资料会显示在这里。你也可以创建一份仅自己可见的文档。" :
    "你可以在这里查阅有权访问的项目资料。需要添加文档时，请联系项目管理员。"
  const backdrop=h("div",{className:"kb-backdrop","aria-hidden":true},h("div","","标题"),
    Array.from({length:12},()=>h("div","",h("span"))))
  return h("section",{className:"kb-intro","aria-labelledby":"kb-intro-title"},backdrop,
    h("div","kb-pitch",h("span","row",icon("book"),"知识库"),h("h2",{id:"kb-intro-title"},title),
      h("p","",copy),h("div","row",
        writable && button("新建文档","plus",()=>create(false),"primary","new-note"),
        writable && button("新建文件夹","folder",()=>create(true),"light","new-folder"),
        !writable && privateCreate && button("新建私人文档","lock",()=>privateCreate(),"primary","kb-private-create"),
        !hasProjects && button("新建项目","plus",newProject,privateCreate?"light":"primary"))),
    guide(state))
}

export function emptyFolder(folder,writable,create) {
  return h("div","empty kb-folder-empty",h("div","glyph",icon("folder")),h("h3","","此文件夹为空"),
    h("p","hint",writable ? "在「"+folder.title+"」内添加第一份文档，或创建子文件夹。" : "管理员添加的文档会显示在这里。"),
    writable && h("div","row",button("新建文档","plus",()=>create(false),"primary"),
      button("新建子文件夹","folder",()=>create(true),"light")))
}
