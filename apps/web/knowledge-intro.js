import { button, h, icon, tool } from "./ui.js"

const line = (symbol,text,detail)=>h("div","row",symbol && icon(symbol),h("span","grow",text),detail)
const card = (...children)=>h("div","kb-art-card",children)
const slides = [
  ["整理团队资料","工作区文档向所有成员共享。项目文档只对该项目成员可见，私人文档仅自己可见。",
    ()=>card(line("folder","交付手册"),h("strong","","发布前检查清单"),
      line("check","核对目标版本"),line("check","执行回归测试"),line("clock","确认回滚方案"))],
  ["派工时附加知识","在项目工单中勾选该项目的文档。派工时锁定版本，后续编辑不会影响这次任务。",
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

export function knowledgeIntro(state,{create,privateCreate}) {
  const title="把团队经验写成共享文档"
  const copy="工作区文档对所有成员可见。可以直接开始写，也可以把文档限定在某个项目，或保存为仅自己可见的草稿。"
  const backdrop=h("div",{className:"kb-backdrop","aria-hidden":true},h("div","","标题"),
    Array.from({length:12},()=>h("div","",h("span"))))
  return h("section",{className:"kb-intro","aria-labelledby":"kb-intro-title"},backdrop,
    h("div","kb-pitch",h("span","row",icon("book"),"知识库"),h("h2",{id:"kb-intro-title"},title),
      h("p","",copy),h("div","row",
        button("新建文档","plus",()=>create(false),"primary","new-note"),
        button("新建文件夹","folder",()=>create(true),"light","new-folder"),
        button("新建私人文档","lock",()=>privateCreate(),"quiet","kb-private-create"))),
    guide(state))
}

export function emptyFolder(folder,writable,create) {
  return h("div","empty kb-folder-empty",h("div","glyph",icon("folder")),h("h3","","此文件夹为空"),
    h("p","hint",writable ? "在「"+folder.title+"」内添加第一份文档，或创建子文件夹。" : "管理员添加的文档会显示在这里。"),
    writable && h("div","row",button("新建文档","plus",()=>create(false),"primary"),
      button("新建子文件夹","folder",()=>create(true),"light")))
}
