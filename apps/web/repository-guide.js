import { button, h, hint, icon, tool } from "./ui.js"

export async function copyRepositoryText(ctx,text,control) {
  try {
    await navigator.clipboard.writeText(text)
    if (control?.isConnected) {
      control.replaceChildren(icon("check"))
      setTimeout(()=>control.replaceChildren(icon("copy")),1800)
    } else ctx.toast("已复制")
  } catch {
    if (control?.isConnected) {
      const range=document.createRange()
      range.selectNodeContents(control.previousElementSibling)
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(range)
      control.title="请手动复制选中的内容"
    } else ctx.toast("请手动复制")
  }
}

export function repositoryGuide(ctx) {
  const projectId=ctx.board.projectId
  const config={repositories:[{projectId,workspace:"/absolute/path/to/repo",
    git:{repository:"source",remote:"origin",branch:"main",transport:"ssh"}}]}
  const sample=JSON.stringify(config,null,2)
  const copy=(title,text,id)=>tool(title,"copy",event=>copyRepositoryText(ctx,text,event.currentTarget),id)
  const command="dubhive repositories sync --config /absolute/path/to/repositories.json"
  const step=(index,title,...children)=>h("section","repo-step",h("h3","",h("span","",index),title),children)
  ctx.dialog({title:"接入 Git 仓库",eyebrow:ctx.board.projects.find(p=>p.id===projectId)?.name,
    className:"repo-guide",wide:true,
    fields:[
      step(1,"授权工作空间执行环境或智能体",
        hint("在资源详情中把执行环境或智能体授权给本项目。仓库需要在执行机器上另行批准。"),
        h("div","repo-code",h("code","",projectId),copy("复制项目 ID",projectId,"guide-project-id"))),
      step(2,"在执行机器上编辑仓库列表",
        hint("将示例保存为 repositories.json，替换仓库根目录、标识、分支和远端。示例使用已配置的 SSH 远端。"),
        h("div","repo-code",h("pre","",sample),copy("复制配置示例",sample,"repo-copy-example")),
        hint("在 repositories 数组中增加条目可批准多个仓库。跨项目使用时，每个项目分别填写一条，使用各自的项目 ID 和独立工作目录。"),
        h("details","repo-help",h("summary","","本地传输、QA 和自动发布"),
          hint("本机裸仓库使用 transport 为 local。可将 branch 换成 base 并填写 40 位基准提交。"),
          hint("如需 QA，在 git 内增加 check，指定本机测试名称、命令绝对路径和参数。"),
          h("pre","",JSON.stringify({check:{name:"测试",command:"/absolute/path/to/bun",args:["test"]}},null,2)),
          hint("自动发布需在 git 内配置 publish，并在项目连接中设置 GitHub Actions，在工单的 CI 等待中启用。"),
          h("pre","",JSON.stringify({publish:{repo:"owner/repo",remote:"github",transport:"ssh",prefix:"dubhive-ci/"}},null,2)))),
      step(3,"同步后回到这里绑定执行环境",
        hint("同步会替换该 Client 的完整仓库列表。先运行 dubhive repositories 核对已有批准，保留仍在使用的条目。"),
        h("div","repo-code",h("code","",command),copy("复制同步命令",command,"repo-copy-sync")),
        hint("Client 空闲时会上报变更，无需重新配对。仓库目录、密钥和测试命令保留在本机。"))],
    actions:[button("工作空间执行环境","device",()=>ctx.navigate("runtimes"),"light"),
      button("完成","check",ctx.closeModal,"primary")]})
}
