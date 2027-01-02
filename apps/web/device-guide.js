import { block, button, h, hint } from "./ui.js"
import { activeClients } from "./client-groups.js"
import { command, guideStep as step } from "./guide-kit.js"
import { clientDownload, pairRequest, registerDevice } from "./device-pairing.js"

// This entry receives the workspace editor, even over an open project.
export function workspaceGuide(scope, mcp) {
  scope.dialog({title:mcp ? "接入 MCP" : "设备接入指南",eyebrow:"工作空间 · 执行环境",
    fields:[clientDownload(scope.board),
      h("p","","在要运行任务的电脑或服务器上执行一次连接命令。DubHive 客户端会检测本机已安装的 Bamboo、Codex 等执行端。"),
      hint("连接设备不会自动授权给项目。你可以把同一台设备分别授权给多个项目。"),
      !mcp && hint("工作空间预装了 Bamboo 插件。要使用其他 Agent，请先由管理员在「插件管理」安装并启用对应插件。"),
      h("div","lib-scope",h("div","",
        h("strong","",mcp ? "登记 MCP 服务" : "附加本机能力"),
        hint("在连接命令末尾加 --config /path/to/config.json，指定本机 MCP 服务与允许的工具。地址和凭据保存在本机。"),
        !mcp && hint("如果只需登记本机 Skill，可改用 --skill ./SKILL.md。"))),
      !mcp && hint("可在项目的 Git 仓库设置中复制项目 ID 并查看多仓库配置示例。")],
    actions:[button("连接设备","plus",()=>registerDevice(scope),"primary")]})
}

export function projectGuide(ctx) {
  const devices=activeClients(ctx.board.devices)
  const online=devices.filter(d=>d.online).length
  const manage=ctx.can("manage")
  return [h("div","cli-layout",
    block("连接执行设备","让智能体在你的电脑或服务器上使用 Bamboo、Codex 等执行端。",button("设备列表 · "+online+" / "+devices.length+" 在线","device",()=>ctx.navigate("devices"),"light")),
    manage && block("已有设备？","在工作空间中将执行环境授权给本项目即可。各项目使用独立工作目录，无需重复配对。",
      button("工作空间执行环境","device",()=>ctx.navigate("runtimes"),"primary","cli-runtimes")),
    step(1,"下载客户端",hint("请核对目标设备的系统与架构。以下步骤仅为当前项目接入新设备。"),
      manage ? clientDownload(ctx.board) : hint("请联系项目管理员下载并配对设备。")),
    step(2,"在下载目录运行一条命令",hint("本机和远程连接都使用一次性配对码。命令 10 分钟内有效，连接后尝试设置登录自启，断线自动重连。"),
      manage && button("生成连接命令","terminal",()=>ctx.save(pairRequest(ctx)),"light","cli-connect"),
      h("details","",h("summary","","在同一台机器连接多个项目"),
        hint("推荐在工作空间登记一次，分别授权给各项目。如需独立登记，为另一个项目生成配对命令，在末尾加 --profile qa。每个名称独立保存登记、默认工作区、会话和自启服务。指定目录时请为各项目选择不同的工作区。"),
        command("查看 qa 设备","./dubhive --profile qa status"),
        command("核对 qa 登录自启","./dubhive --profile qa service status")),
      h("details","",h("summary","","同时登记本地 Skill"),
        hint("配对前核对文件。在连接命令末尾添加 --skill ./SKILL.md，与 --config 二选一。"),
        command("预览登记信息","./dubhive skills inspect --file ./SKILL.md"),
        command("将指引写入新的本机配置文件","./dubhive skills import --file ./SKILL.md --out ./client.json"),
        hint("使用新配置时在配对命令末尾加 --config \"$PWD/client.json\"。已登记设备不会自动更新。"))),
    step(3,"选择执行端，创建智能体",hint("设备上线后选择本机可用的执行端，按需授权 MCP 和 Skill。"),
      h("div","row",manage && button("新建智能体","bot",()=>ctx.newAgent(),"light"),
        button("查看 Skill","skill",()=>ctx.navigate("skills"),"quiet"))),
    h("h3","","常用命令"),
    command("查看最近派工与设备状态","./dubhive status"),
    command("核对后台自启","./dubhive service status"),
    command("重新发现执行端","./dubhive harnesses --refresh"),
    command("列出已登记的本地指引","./dubhive skills list"))]
}
