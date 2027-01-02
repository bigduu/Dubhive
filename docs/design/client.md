# 一次下载，一台设备，多个本地 Harness

[产品设计](README.md)　·　[系统架构](architecture.md)　·　[复用边界](reuse.md)

**建议将 `dubhive` 做成单独下载的 CLI。一个用 Bun 构建的 JavaScript 可执行文件包含注册命令和常驻 Client。用户在网页上给 Bot 派工，本机 Client 通过 ACP 把本轮任务交给 Agent。** 当前版本使用项目页生成的 `connect` 命令。可在同一设备上选择不同的执行端，每条工单会话有独立目录，返工可在原会话继续。实际命令、支持的适配器与限制见[接入说明](../../README.zh-CN.md#自动发现与会话隔离)。下文保留后续产品设计。

## 原生项目

执行端可以提供自己的项目空间。DubHive 的 Workspace 智能体可以复用，每个项目分别绑定，Git 仓库和工作目录仍单独授权。

1. 在已登记的设备运行 `dubhive status`。只有表示“原生项目可选”或“需要原生项目”的执行端才支持绑定。自动发现模式可以运行 `dubhive harnesses --refresh` 重新探测。
2. 项目管理员打开该项目的运行时详情，找到“原生项目”，选中插件后复制登记命令。请设备所有者在对应的 Client 配置下执行，替换原生项目 ID 和公开名称。
3. 等待 Client 同步，在同一页面选择已登记的名称，保存绑定。普通成员只能看到绑定状态。无项目工单和个人对话不会继承项目绑定。

```sh
dubhive native-projects add --project "$PROJECT_UUID" --plugin "$PLUGIN_ID" --native "$NATIVE_ID" --name "$LABEL"
dubhive native-projects list
dubhive native-projects remove --key "$GRANT_KEY"
```

同一 Client 配置下，同一个插件的同一原生项目只能授权给一个 DubHive 项目。原生 ID 存在本机，登记清单仅同步项目、插件、公开名称和随机授权编号。设备所有者可用最后一条命令撤销授权，项目管理员也可以在页面解除绑定。绑定变化后必须开启新会话。协议说明见 [Agent Kit](kits.md#agent-kit)。

## 1　从用户的角度看

假设已有一台 Dubhive Server。办公室 Mac 安装了 Bamboo、Codex 和 Claude Code。用户希望项目能用其中两种。

| 在哪里 | 用户操作 | 完成后看见什么 |
|---|---|---|
| 项目网页 | 设备与连接 → 添加设备，选择系统和处理器架构 | CLI 下载、当前 Server 地址、配对步骤、版本和校验信息 |
| 办公室 Mac | 运行一次 `dubhive setup --server https://hive.example.com` | 终端显示设备名和配对短码，浏览器打开确认页。无浏览器机器可在其他设备完成批准 |
| 授权页 | 核对 Server、所属空间、设备名和短码，确认登记 | 本空间的一台已登记设备，尚未授权任何项目使用文件 |
| 本机终端 | Client 显示找到的 Harness。用户只启用 Bamboo 和 Codex，检查各自 ACP 能力 | 网页出现两个可选入口。未启用的 Claude Code 不对项目开放 |
| 本机终端 | 选择一个允许使用的项目和工作目录，确认别名与可执行范围 | 项目中出现「办公室 Mac / 前端副本 / Bamboo」等候选位置 |
| 项目网页 | 建立或选择「前端工程师」Bot，为其选定首选位置 | 派工确认页显示确定的设备、工作区、Harness 和将发送的资料 |
| 设备与连接 | 查看设备、暂停新任务、撤销登记 | 能区分设备离线、Harness 未登录、工作区权限不足和任务执行中 |

非技术用户的日常使用集中在网页。只有安装、设备授权、目录选择、Harness 登录和本机诊断需要接触执行机。**不在每个项目重复安装 CLI，不把一台设备注册成多个 Bot。**

## 2　一个程序，两种运行方式

前台命令用于配置和诊断。完成引导后可以立即启动后台 Client，用户关闭终端后仍可接单。开机自启单独选择。前台调试与后台服务使用同一套设备身份，本机同一身份只运行一个实例。设备注册属于一个空间。接入另一空间时使用独立身份与数据目录，不能共享会话或隐式继承授权。

```sh
dubhive setup --server https://hive.example.com
dubhive status
dubhive harness list
dubhive workspace add --project desktop --name ui --path ~/work/ui
dubhive daemon start
dubhive daemon stop --drain
dubhive disconnect
```

- `setup` 是首次引导。设备自己申请短时配对，网页批准后仅在本机保存限权设备凭据。重复执行同一注册流程时显示已注册身份，避免产生同名新设备。无界面模式使用一次性确认链接或短码。命令不要求传入长期密钥。
- `status` 显示当前 Server、设备、最后心跳、可用 Harness、在途数量和不能接单的具体原因。默认隐藏私有路径、对话内容和密钥。诊断只做本机检查和协议握手，主动试跑需另行确认。
- `harness list` 展示本机发现和手工指定的候选程序。先核对程序来源和版本，由用户启用后再执行探测。支持已知入口和用户自己登记的 ACP 程序。禁止从服务端下发任意程序或启动参数。
- `workspace add` 在本机授权目录，发给 Server 的是工作区 ID、别名及可用范围。未授权项目不能选择它。纯文本任务也需要稳定的本机执行环境，可绑定专用空工作区。
- `daemon stop --drain` 先停止领新任务，已有任务完成并上报后退出。独立的停止执行请求需确认具体任务和后果。更新 CLI 也使用停接、排空、升级、重连的顺序。
- `disconnect` 撤销设备关联。先列出在途任务和未交回的证据，等待用户处理。Server 可随时撤销后续访问，失联设备上的既有执行仍需核对。

## 3　谁在做什么

| 名称 | 例子 | 职责 |
|---|---|---|
| Bot | 前端工程师 | Server 中可指派的长期身份，保存职责、指引、交付要求和可选位置 |
| Client | 办公室 Mac 的后台进程 | 主动连接 Server，核对设备授权，领取并记录委派，驱动 ACP，回传进展与结果 |
| Harness | 本机 Bamboo、Codex、Claude Code、Qoder、Kimi Code 等 | 承载 Agent 的运行环境，可通过原生 ACP 或本地适配器提供接口 |
| Agent | ACP 会话的执行方 | 使用该 Harness 的模型、工具、权限和内部协作能力完成具体任务 |
| Execution | 工单 D-041 的第 2 轮执行 | 将本次委派、实际入口、会话及输出关联起来，供恢复、核对和验收 |

Server 登记的是设备、获准的 Harness 入口与可用工作区。用户创建的是 Bot。执行发生时才把这些对象结合起来。一台设备可启用多种 Harness，同一个入口可以服务多个 Bot。每轮默认独立会话，不让两个 Bot 共享隐式聊天历史。

## 4　两段通信

```mermaid
sequenceDiagram
  participant S as Dubhive Server
  participant C as 设备上的 Client
  participant H as 本地 Harness / ACP Agent
  C->>S: 注册与能力声明，主动请求工作
  S-->>C: 返回指定位置的候选委派
  C->>C: 校验工作区、资源、能力与版本
  C->>S: 请求开始这一轮
  S-->>C: 唯一启动许可与已批准的任务快照
  C->>C: 保存派工身份及本地记录
  C->>H: initialize
  H-->>C: 协议版本和能力
  C->>C: 按项目解析 Skill 版本和受限 MCP 授权
  C->>H: session/new，传入工作目录和获准的 MCP
  H-->>C: sessionId
  C->>C: 持久绑定本轮和会话
  C->>H: session/prompt
  H-->>C: session/update
  C->>S: 进度、等待或需要处理的请求
  H-->>C: 本轮结束原因
  C->>S: 交付版本与可核对的证据
  S-->>C: 已保存回执
  S->>S: 等待验收人决定
```

**Server ↔ Client**　使用 Dubhive 自己的版本化协议，最少覆盖登记、领取、启动确认、进度、取消、结果和对账。Client 主动出站，Server 上的调度器决定任务给谁、何时可领。Client 可以因本机条件不满足而拒接，无权自行改派、改变业务目标或批准验收。Server 断开时本机暂存已获授权工作的事件，重连后按序号补交。

**Client ↔ Harness**　使用本机 ACP 标准输入输出。Client 管理子进程，按协议初始化、创建会话、发出任务、接收更新和结束原因。Agent 的登录与本机执行权限由用户在本机配置。任务快照可包含 Bot 指引、目标、验收标准、选择的知识与允许的产物引用。[Skill 与 MCP](bot.md) 由 Client 根据授权引用在本机解析。实际运行时不满足限制时拒接。默认不授予额外的文件读写或终端能力，也不上传中间推理、环境变量和完整本地历史。

## 5　执行端差异怎么处理

| 现场情况 | 产品表现 |
|---|---|
| 本机只有普通聊天 CLI | 显示需要 ACP 入口或本地适配器，不对终端界面做文本抓取 |
| 已初始化但创建会话要求登录 | 明确提示本机登录。确认未发出任务后允许重新派工 |
| Agent 要求工具许可 | 未提供可信的批准回路时取消请求，提示在原端核查。将来可转发绑定原会话与动作的决定，不自动同意 |
| 用户请求停止 | 对原会话发取消，等待终止证明。取消受理后不会立刻允许新执行抢写 |
| Server 临时断线 | 仅继续本机授权范围内的隔离操作。不得因心跳过期重发已启动任务 |
| Client 重启后找不到原进程 | 按原记录核对。能力允许时加载原会话，仍需确认原轮次与副作用。证据不足时保留待核对，禁止再次发送原任务 |
| Agent 正常结束但没有产物 | 展示已结束和缺少的交付证据。代码类任务不能仅凭一段成功说明通过验收 |

## 6　接入次序与验证标准

先用一台机器上的 Bamboo ACP 和 Codex ACP 验证同一条链。验收时要求干净的执行机只下载 CLI，在已有兼容 Harness 的前提下完成注册、授权、领取、执行、回报、返工和验收。再用第二台机器验证独立注册、设备撤销、离线排队、同一工作区互斥和迟到结果处理。

Claude Code、Kimi Code、Qoder CLI、ZCode 等按本机可用的原生 ACP 入口或适配器接入。不为每家在 Server 中建独立调度流程。每个入口单独记录发现、握手、登录、实际交付和恢复支持情况。现有原型验证过 Bamboo 原生提交与 Codex ACP 实际交付。Bamboo ACP、Claude Code 和 Kimi Code 只做过握手。Qoder 和 ZCode 尚未验证。

## 参考依据

[Multica 的 CLI 与后台服务指南](https://github.com/multica-ai/multica/blob/main/CLI_AND_DAEMON.md)提供了安装、登录、后台运行和本机执行端登记的参考。Dubhive 的前台命令只管理设备和本地接入，项目管理留在网页。上面的命令名称、注册协议与授权范围均是 Dubhive 的设计选择。

ACP 交互依据[协议初始化](https://agentclientprotocol.com/protocol/v1/initialization)、[会话建立](https://agentclientprotocol.com/protocol/v1/session-setup)和[单轮执行](https://agentclientprotocol.com/protocol/v1/prompt-turn)。未协商的可选能力按不可用处理。会话恢复、远程权限处理和持久执行回执需要分别验证。
