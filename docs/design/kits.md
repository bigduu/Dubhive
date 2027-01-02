# DubHive 内部 Kit

这六组模块随应用一起开发和测试。Web 直接使用浏览器 ES 模块，服务端和执行客户端使用 Bun。共享代码保留在实际消费它的层级，当前没有独立发布的 SDK。

| 目标 | 开始位置 | 现有调用方 |
| --- | --- | --- |
| 添加控件或调整交互 | [UI 基础组件](../../apps/web/ui.js)、[菜单](../../apps/web/menu-kit.js)、[引导](../../apps/web/guide-kit.js)、[主题](../../apps/web/theme.css) | 表单、Triage、视图筛选、设备与 Git 接入 |
| 添加页面或调整权限可见性 | [App 页面定义](../../apps/web/pages.js) | [导航](../../apps/web/shell.js)、[应用入口](../../apps/web/app.js) |
| 接入执行端 | [本机执行端声明](../../packages/acp/providers.js)、[公开清单](../../packages/harness-wire.js)、[ACP](../../packages/acp/index.js) | 客户端发现、配置、会话启动、服务端派工 |
| 接入外部系统 | [Integration Kit](../../packages/integration-kit.js)、[项目请求](../../packages/project-link.js) | [管理工具和 MCP](../../apps/manage/index.js)、[消息渠道](../../apps/integrations/channels.js)、[GitHub Actions](../../apps/integrations/github-actions.js) |
| 新增服务端接口 | [HTTP 入口](../../apps/server/http.js)、[命令分发](../../apps/server/commands.js)、[访问控制](../../apps/server/access.js) | 成员操作、工作空间与项目命令、设备回执 |
| 调整派工或工作流 | [任务队列](../../apps/server/assignment-queue.js)、[流程决策](../../apps/server/workflow-run.js)、[派工](../../apps/server/dispatch.js) | 预约、交接、人工审查、QA 和 CI 返工 |

主应用从 [apps/server/index.js](../../apps/server/index.js) 启动。浏览器代码在 [apps/web](../../apps/web/)，执行客户端在 [apps/cli](../../apps/cli/)。`start:demo` 使用的 `src/` 和 `web/` 属于独立演示。

## UI Kit

优先使用 [select.js](../../apps/web/select.js) 增强的表单选择框。带搜索时可用 [picker.js](../../apps/web/picker.js)。两者共用菜单定位、键盘导航和表单事件。样式使用 `--radius-menu`、`--radius-option` 和 `--shadow-menu`。项目重名提示归 [workspace-context.js](../../apps/web/workspace-context.js)，设备位置和 Git 信息归 [execution-location.js](../../apps/web/execution-location.js)。

静态接入示例可用 `guideStep`、`command` 和 `copyButton`。一次性配对命令交给 [device-pairing.js](../../apps/web/device-pairing.js) 处理，保留倒计时与连接状态。

登录页、详情编辑器和抽屉通过 [form-kit.js](../../apps/web/form-kit.js) 处理表单提交和错误提示。[dialog.js](../../apps/web/dialog.js) 统一管理弹窗的打开、取消和销毁。页面通过 `ctx.dialog` 打开编辑器，用 `watch` 声明依赖的版本和授权。每个编辑器单独创建 [receipt()](../../apps/web/command.js)，相同命令重试时复用操作编号。

## App Kit

在 [pages.js](../../apps/web/pages.js) 声明页面名称、数据需求、作用域和可见权限，在 [screens.js](../../apps/web/screens.js) 注册渲染函数。默认用页面键查找渲染函数，多个页面共用实现时通过 `screen` 指定。

```js
runtimes: resource("执行环境","device","资源"),
cli: project("设备接入","terminal"),
repositories: project("Git 仓库","git",{permission:"manage"}),
```

- `space` 用于工作空间页面。`team` 会把页面加入团队二级菜单，默认读取工作空间资源。无项目也能进入，项目 URL 里的旧上下文会被清除。个人对话和知识库用 `detail` 表示明确选择的上下文。
- `project` 默认需要项目，自动加入项目导航。工单详情与自动化使用 `scope:"optional"`。工单详情先按工单 ID 确认当前归属与访问权限。Triage 的项目筛选仅影响工作空间列表。
- `view` 声明页面所需的精简快照。`resource` 为智能体、执行环境、Skill 和 MCP 选择同一资源目录。`library`、`agent`、`hub` 声明完整快照中需要的附加数据。`render(ctx, topbar, extra)` 返回一个或多个页面节点。需要特定布局的树、已保存视图和计数仍由对应组件绘制。
- `guest`、`admin`、`permission` 同时控制菜单和直达页面。服务端独立校验当前用户、项目授权和资源访问范围。新增数据类型还需要在服务端实现对应的查询和授权。

[page-state.js](../../apps/web/page-state.js) 解析当前页面和作用域，[navigation.js](../../apps/web/navigation.js) 处理跳转和历史记录。[page-frame.js](../../apps/web/page-frame.js) 和 [project-frame.js](../../apps/web/project-frame.js) 负责布局。工单看板、详情和 Triage 通过 [ticket-actions.js](../../apps/web/ticket-actions.js) 共享操作。[目标页](../../apps/web/goals.js) 独立渲染，创建工单使用公共入口。

[page-refresh.js](../../apps/web/page-refresh.js) 只采纳最新请求的结果，权限变化优先于保留编辑状态。[page-commands.js](../../apps/web/page-commands.js) 将操作绑定到打开页面时的账号和范围。跨项目写入需显式指定目标，服务端仍会在写入时校验权限。

[前端数据访问](../../apps/web/data.js) 负责登录探测、页面读取、工单定位和编辑器选项。切换账号、上下文或页面时取消旧请求。工单预览会在目标范围重新读取完整详情。精简页面通过 `/api/events?view=changes` 接收变更和撤权通知，执行面板才订阅运行进度。

### 编辑器和详情页

| 业务 | 页面和组件 | 数据与权限边界 |
| --- | --- | --- |
| 智能体 | [配置步骤](../../apps/web/agent-studio.js)、[身份与指令](../../apps/web/agent-identity.js) | [表单](../../apps/web/agent-form.js) 仅从复制来源读取文字。项目保存不提交 Workspace 共享开关。[资源授权](../../apps/web/resource-access.js) 分别筛选项目与成员，借用的能力不能再次分享。 |
| 工单 | [正文](../../apps/web/ticket.js)、[页头和侧栏](../../apps/web/ticket-frame.js) | [表单](../../apps/web/ticket-form.js) 统一创建、编辑和行内修改的字段转换。跨项目依赖按可见范围展示，修改时单独检查派工权。 |
| 项目 | [详情](../../apps/web/project-detail.js)、[嵌入的工单列表](../../apps/web/project-work.js)、[表单](../../apps/web/project-form.js) | [项目数据](../../apps/web/project-model.js) 为编辑弹窗和行内操作提供同一份版本与字段。项目卡片只提交目标项目的单字段更新。搜索和折叠状态归当前账号和项目。 |
| 工作流 | [工作流库](../../apps/web/workflows.js)、[步骤编辑器](../../apps/web/workflow-editor.js) | [步骤转换](../../apps/web/workflow-draft.js) 在提交前检查执行能力、人工处理人和返工目标。模板只保留可复用的步骤内容，启用时由目标范围绑定执行者。 |

弹窗的 `authorized(board)` 在打开、刷新和提交时校验关联资源的访问权。授权失效会关闭弹窗。数据版本冲突由 `watch` 处理，允许用户保留仍有权查看的草稿。日期区间使用 `bindDateRange`，行内日期选择器由调用方显式提供上下限。

## Agent Kit

第三方 ACP 执行端请使用[声明式插件 SDK](../../packages/agent-plugins/README.md)。管理员在工作空间安装插件清单，设备所有者可手动登记程序。管理本人 Workspace 设备的管理员也可通过「接入 Client」请求检测，在确认后按 Client 内置的固定版本安装受支持的程序。工作空间允许的能力和 Client 实际提供的能力取交集，项目内还要检查智能体授权和原生项目绑定。

内置插件覆盖 Bamboo、Codex、Claude Code、Qoder、ZCode 和 Kimi Code。`custom` 只接受 Client 所有者的显式配置。

1. [公共目录](../../packages/agent-plugins/catalog.js) 登记 ID、名称和表单字段。新增执行端时在 [Client 插件](../../packages/acp/providers.js) 补充启动入口、目录、允许继承的设置和必要的会话钩子。可执行文件和启动参数只由本机决定。
2. [发现逻辑](../../apps/cli/discovery.js) 在隔离环境对每个入口执行 ACP 初始化。原生续接由 `session/resume` 或 `session/load` 决定。会话 MCP 同时受插件支持和本机授权约束。
3. [公开清单](../../packages/harness-wire.js) 限定可上报字段。服务端生成模型输入框和原生项目选择框，Web 按字段作用域显示。插件的元数据无法指定任意控件、脚本和请求地址。
4. [项目授权](../../apps/server/native-projects.js) 由项目管理员管理。服务端记录项目设备授权、插件和绑定版本，派工、开始执行、续接和撤权时复核。[Client](../../apps/cli/native-projects.js) 只按项目、插件和授权编号三者一起查找本机 ID。操作步骤见[原生项目](client.md#原生项目)。

### ACP 扩展

原生项目是 DubHive 的可选扩展。插件在 `initialize` 结果的 `agentCapabilities._meta.dubhive` 中声明能力，例如 `{"nativeProject":"required","model":false}`。

| 字段 | 取值和行为 |
| --- | --- |
| `nativeProject` | 缺省为 `none`。`optional` 可不绑定，已绑定后失效则暂停使用。`required` 只在已绑定的项目内运行。 |
| `model` | 设为 `false` 会关闭模型配置。缺省允许用户尝试 `session/set_model`，执行端拒绝时停止任务。 |

Client 只在本机向 `session/new`、`session/load` 或 `session/resume` 发送 `params._meta.dubhive.projectId`。结果必须在 `_meta.dubhive.projectId` 回显相同的 ID。缺失、意外返回或不一致都会在发送提示词前终止。可参考[协议测试](../../tests/plugin-kit.test.js)和[双项目联调](../../tests/native-projects.test.js)。

## Integration Kit

查询适配器只接收 `projectReader(env)` 的 `list` 和 `get`。消息适配器验证来源和用户后，用租户范围内稳定的事件 ID 调用 `channelTicket(source, id, text)`，再交给 `projectIntake(env)`。每个渠道使用独立连接。服务端校验用途并对重复投递去重。

GitHub 适配器负责验签与工作流匹配，`hookDelivery(env)` 对临时失败重发相同载荷。请求目标与凭据在创建连接时绑定，不能由单条事件覆盖。

## Server Kit

[服务入口](../../apps/server/index.js) 负责装配依赖、启动监听端口和定时任务、关闭数据库。新增操作先按请求来源选择入口。

| 请求 | 处理位置 | 边界 |
| --- | --- | --- |
| HTTP 读取 | [http-reads.js](../../apps/server/http-reads.js) | 校验上下文和重复参数，统一映射无项目范围。账号引导只取会话。 |
| 页面读取 | [page-reads.js](../../apps/server/page-reads.js) | 只读事务内按当前授权生成页面数据。搜索入口取最近 8 张可见工单，统计与智能体详情补充相关运行的链接。 |
| 编辑器 | [ticket-compose.js](../../apps/server/ticket-compose.js) 与 [access.js](../../apps/server/access.js) | 创建工单要求目标范围派工权，候选依赖按各自范围过滤。项目负责人候选限项目管理员。 |
| 看板读取 | [board.js](../../apps/server/board.js) | 按权限生成快照。访客使用受限字段，按页面加载工作空间资源。 |
| 账号、个人资源、跨项目操作 | [commands.js](../../apps/server/commands.js) 的 `memberCommands` | 从当前请求读取用户。批量更新、撤销和移动按实际来源与目标复核授权。 |
| 单一作用域内的操作 | [workspace-context.js](../../apps/server/workspace-context.js) 和 `scopedCommands` | 支持无项目时显式列入工作空间允许的路径。项目专属设置只走项目路径。 |
| 设备注册、轮询与回执 | [client-commands.js](../../apps/server/client-commands.js) | 注册使用配对码，后续操作校验设备身份，再由 [runtime-pool.js](../../apps/server/runtime-pool.js) 解析绑定。 |

`access.commandScope(user, projectId)` 在写事务中取得当前权限和单个目标项目资料。无项目操作显式使用 `WORKSPACE_SCOPE`，项目资料为 `null`。工作空间管理员权限不赋予任何私有项目权限。具体动作仍由业务模块检查角色、资源归属和版本。

在 `commandTransaction` 中同步执行写操作。处理函数只记录受影响的范围和事件，自动化在事务中检查触发条件，提交后才发出页面通知。不要在事务内等待网络请求。

### 数据访问与权限

SQLite 连接、建表、索引、查询和行解码集中在 [storage](../../apps/server/storage)。按业务对象添加读写方法，参数明确传入作用域、用户和对象标识。业务层决定操作权限、事务范围和状态变更。数据访问层可以引用同层模块、通用函数和共享协议，不能反向加载业务服务。

- [data.js](../../apps/server/data.js) 只放校验、标识和时间等通用函数。[storage/records.js](../../apps/server/storage/records.js) 负责按范围读写、事务内通知和按范围与操作人隔离的幂等回执。读取记录前，调用方须先核实授权。
- [storage/access.js](../../apps/server/storage/access.js) 查询成员、团队和当前有效授权。[access.js](../../apps/server/access.js) 合并角色并判断权限。看板批量读取项目权限，写操作在事务中单独复核。分流候选项目使用 `dispatchProjects`，要求当前操作人拥有该项目的派工权。
- [storage/ticket.js](../../apps/server/storage/ticket.js) 维护工作空间内唯一的工单编号。普通保存只写原范围。[移动工单](../../apps/server/ticket-context.js) 核对来源和目标权限、清理原项目字段后，在一条语句中校验来源与版本并更新项目和内容。
- [storage/ticket-index.js](../../apps/server/storage/ticket-index.js)、详情中的跨项目依赖和搜索共用 `visibleTicketScopes`，首个 SQL 参数绑定当前登录用户的 ID。关联工单也要单独过滤。隐藏的前置工单可阻止交付，页面仅显示受限提示。[portfolio.js](../../apps/server/portfolio.js) 负责分组、统计和待办列表。
- [storage/runtime.js](../../apps/server/storage/runtime.js) 按授权绑定查询心跳和占用情况。[runtime-pool.js](../../apps/server/runtime-pool.js) 负责选择执行队列。跨项目复用一台设备时，项目只接收自己的绑定标识。
- [storage/chat.js](../../apps/server/storage/chat.js) 读取个人对话历史时同时绑定作用域、用户和会话。项目里的智能体别名按项目和当前派工授权解析。[storage/knowledge.js](../../apps/server/storage/knowledge.js) 根据当前用户推导私人文档范围，列表只读取元数据。
- [storage/assignment-index.js](../../apps/server/storage/assignment-index.js) 按当前授权和工单所在地读取用量。调度器的跨范围扫描只供服务端复核队列，页面查询必须使用当前用户的可见范围。
- [storage/automation.js](../../apps/server/storage/automation.js) 和 [storage/connection.js](../../apps/server/storage/connection.js) 将配置写入限制在原项目。外部回调从已验证的绑定取得作用域，业务层再次确认配置人的权限。

[智能体定义](../../apps/server/agent-definition.js) 供创建、编辑和草稿校验共用。资源解析由调用方传入，校验头像、开场建议或 MCP 工具列表无需初始化设备目录。

## 智能体、会话与运行时

[服务入口](../../apps/server/index.js) 把目录读取、配置命令和设备调用分开接线。看板通过视图函数读取当前用户可见的数据。Client 从已认证的运行时进入调度队列，不能通过请求体选择执行身份。

| 业务 | 入口 | 权限和版本 |
| --- | --- | --- |
| 智能体 | [资源库](../../apps/server/library.js)、[智能体保存](../../apps/server/agent-library.js) | 原样保存不写入。只改头像或开场建议时保留执行版本，同步公开资料。执行配置变更时更新版本并撤销受影响的旧授权。 |
| 项目授权 | [授权规则](../../apps/server/workspace-grants.js)、[项目智能体](../../apps/server/project-agent.js) | 目录与写入共用授权条件。Triage、小队和工作流分别按目标项目解析授权，不能借用其他项目的设备或仓库。 |
| 个人对话 | [会话命令](../../apps/server/chats.js)、[对话轮次](../../apps/server/chat-turns.js)、[原生会话](../../apps/server/threads.js) | 对话权限与派工权限独立。读取和重试按当前用户与上下文校验，续接需匹配原对话、授权版本和设备。AI 辅写、公开协助使用独立会话。 |
| 设备接入 | [注册](../../apps/server/runtime-registry.js)、[清单](../../apps/server/harnesses.js) | 配对时及注册时分别复核权限。发现结果只更新执行端能力，项目的工具和仓库授权单独维护。 |
| 调度 | [运行时池](../../apps/server/runtime-pool.js)、[并发限制](../../apps/server/capacity.js)、[会话回执](../../apps/server/chat-client.js) | 同一台设备在多个上下文间轮询。启动时复核隔离能力、占用和项目并发限制。已撤销的绑定只能处理必要的停止和收尾回执。 |

## 工单业务层

[服务入口](../../apps/server/index.js) 装配工单和自动化。[work.js](../../apps/server/work.js) 连接分流、派工、队列和小队，负责同步工单与派工状态。新增调用方时，只传入它用到的操作。

| 修改内容 | 从哪里开始 | 必须保持的边界 |
| --- | --- | --- |
| 工单创建、编辑和验收 | [命令](../../apps/server/ticket-commands.js)、[创建与子单](../../apps/server/ticket-intake.js) | HTTP、对话、批量编辑和自动化共用命令。先检查委托范围和当前权限，再按上下文、用户和操作编号读取回执。新操作校验工单版本。 |
| 看板与排序 | [工单读取](../../apps/server/work-snapshot.js) | 排序只读取工单和接单状态。完整视图按查看者权限隐藏会话和执行配置。 |
| Triage | [策略](../../apps/server/routing-policy.js)、[运行记录](../../apps/server/routing-runs.js)、[建议解析](../../apps/server/routing-proposal.js)、[应用建议](../../apps/server/routing.js) | Workspace 的项目建议需单独校验发起人和确认人的目标项目权限。移动工单还要校验实际目的地。 |
| 派工与续接 | [绑定](../../apps/server/dispatch-bindings.js)、[入队](../../apps/server/dispatch-enqueue.js)、[交接](../../apps/server/dispatch-handoff.js) | 交接保留原派工人和冻结的流程步骤，执行前复核授权。Workspace 原生会话只能由原派工人续接。 |
| 自动化 | [规则](../../apps/server/automation-rules.js)、[执行](../../apps/server/automation-execution.js) | 触发时按原配置人重新授权，只委托派工权限。派工被拒时回滚内部工单写入，外层事务保留待处理记录和事件回执。 |

## Workflow Kit

1. [工作流配置](../../apps/server/workflows.js) 管理默认项和发布命令。[定义](../../apps/server/workflow-definition.js) 校验步骤与条件，[绑定](../../apps/server/workflow-bindings.js) 复核目标项目的智能体、仓库和人工审核人。[派工](../../apps/server/dispatch.js) 冻结执行计划及版本。
2. [任务队列](../../apps/server/assignment-queue.js) 处理预约到期、撤权和选择任务。活跃或待核对的任务占用设备，即使重连的客户端暂时不支持原会话，也不能绕过它领取新任务。
3. [设备协议](../../apps/server/assignment-client.js) 校验领取、启动、进度与回执。完成回执通过 [work.js](../../apps/server/work.js) 交给流程或小队。原任务结束和后续派工在同一事务内完成。
4. [流程决策](../../apps/server/workflow-run.js) 的 `transition` 根据冻结计划与回执决定推进、等待人工审查、打回、停止或完成。[交接模块](../../apps/server/dispatch-handoff.js) 再次核对当前授权、目标版本和原生会话，续接只传上次交付之后的增量信息。
5. 自动打回与 [CI 修复](../../apps/server/ci-repair.js) 共用工作流返工上限，人工打回不扣自动次数。`passedFinalStep` 统一判断最后一步是否通过。工作流完成后仍须满足 CI 和人工验收条件。

## 针对性验证

```sh
bun test tests/web*.test.js
node --test e2e/select.mjs e2e/workspace-navigation.mjs e2e/ui-scope.mjs
node --test --test-concurrency=3 e2e/agent-studio.mjs e2e/library.mjs e2e/ticket-inline.mjs e2e/project-detail.mjs e2e/workflows.mjs e2e/workspace-workflows.mjs
bun test tests/agent-kit.test.js tests/discovery.test.js tests/harness-routing.test.js tests/session-isolation.test.js tests/acp-resume.test.js
bun test tests/channels.test.js tests/automations.test.js tests/wait-conditions.test.js
bun test tests/server-routing.test.js tests/access.test.js tests/stream.test.js tests/assignment-queue.test.js
bun test tests/storage-boundaries.test.js tests/access-store.test.js tests/grant-store.test.js tests/ticket-activity-store.test.js
bun test tests/ticket-store.test.js tests/ticket-index.test.js tests/ticket-context.test.js tests/library.test.js tests/routing-policy.test.js tests/workspace-hub.test.js
bun test tests/agent-library.test.js tests/chat-boundaries.test.js tests/workflow-bindings.test.js tests/runtime-pool.test.js tests/workspace-client.test.js tests/harness-routing.test.js
bun test tests/server-dependencies.test.js tests/work-commands.test.js tests/dispatch-bindings.test.js tests/automation-execution.test.js
bun test tests/workflow-run-kit.test.js tests/workflow-sessions.test.js tests/manual-review.test.js
node --test e2e/manual-review.mjs e2e/workspace-workflows.mjs e2e/workspace-dispatch.mjs
```

导航回归会逐个打开已注册页面，并单独验证只读访问、工作空间与项目切换、浏览器前进和后退。完整浏览器回归使用 `npm run test:browser`。
