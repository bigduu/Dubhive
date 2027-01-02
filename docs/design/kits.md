# DubHive 内部 Kit

这四组模块随应用一起开发和测试。Web 直接使用浏览器 ES 模块，服务端和执行客户端使用 Bun。共享代码保留在实际消费它的层级，当前没有独立发布的 SDK。

| 目标 | 开始位置 | 现有调用方 |
| --- | --- | --- |
| 添加控件或调整交互 | [UI 基础组件](../../apps/web/ui.js)、[菜单](../../apps/web/menu-kit.js)、[引导](../../apps/web/guide-kit.js)、[主题](../../apps/web/theme.css) | 表单、Triage、视图筛选、设备与 Git 接入 |
| 添加页面或调整权限可见性 | [App 页面定义](../../apps/web/pages.js) | [导航](../../apps/web/shell.js)、[应用入口](../../apps/web/app.js) |
| 接入执行端 | [本机执行端声明](../../packages/acp/providers.js)、[公开清单](../../packages/harness-wire.js)、[ACP](../../packages/acp/index.js) | 客户端发现、配置、会话启动、服务端派工 |
| 接入外部系统 | [Integration Kit](../../packages/integration-kit.js)、[项目请求](../../packages/project-link.js) | [管理工具和 MCP](../../apps/manage/index.js)、[消息渠道](../../apps/integrations/channels.js)、[GitHub Actions](../../apps/integrations/github-actions.js) |

主应用从 [apps/server/index.js](../../apps/server/index.js) 启动。浏览器代码在 [apps/web](../../apps/web/)，执行客户端在 [apps/cli](../../apps/cli/)。`start:demo` 使用的 `src/` 和 `web/` 属于独立演示。

## UI Kit

优先使用 [select.js](../../apps/web/select.js) 增强的表单选择框。带搜索时可用 [triage-picker.js](../../apps/web/triage-picker.js)。两者共用菜单定位、键盘导航和表单事件。样式使用 `--radius-menu`、`--radius-option` 和 `--shadow-menu`。项目重名提示归 [workspace-context.js](../../apps/web/workspace-context.js)，设备位置和 Git 信息归 [execution-location.js](../../apps/web/execution-location.js)。

静态接入示例可用 `guideStep`、`command` 和 `copyButton`。一次性配对命令交给 [device-pairing.js](../../apps/web/device-pairing.js) 处理，保留倒计时与连接状态。

## App Kit

在 `pages.js` 注册页面。以下三项来自现有实现。

```js
runtimes: team("执行环境","device",libraryPage,"资源"),
cli: project("设备接入","terminal",projectGuide),
repositories: project("Git 仓库","git",repositoryList,{permission:"manage"}),
```

- `space` 用于工作空间页面。`team` 会把页面加入团队二级菜单，默认读取工作空间资源。无项目也能进入，项目 URL 里的旧上下文会被清除。个人对话和知识库用 `detail` 表示明确选择的上下文。
- `project` 默认需要项目，自动加入项目导航。工单详情与自动化使用 `scope:"optional"`。工单详情先按工单 ID 确认当前归属与访问权限。Triage 的项目筛选仅影响工作空间列表。
- `library`、`agent`、`hub` 决定请求哪些数据。`render(ctx, topbar, extra)` 返回一个或多个页面节点。需要特定布局的树、已保存视图和计数仍由对应组件绘制。
- `guest`、`admin`、`permission` 同时控制菜单和直达页面。服务端独立校验当前用户、项目授权和资源访问范围。新增数据类型还需要在服务端实现对应的查询和授权。

## Agent Kit

1. 在 `harness-wire.js` 登记公开 ID。在 `providers.js` 声明本机 ACP 入口、参数、MCP 能力、独立目录和可继承的环境。`custom` 只接受显式配置。
2. [发现逻辑](../../apps/cli/discovery.js) 负责探测。[session-home.js](../../packages/acp/session-home.js) 负责为执行会话准备独立环境。新增执行端时核对临时探测、并发会话和重启后的原生续接。
3. `publicHarness` 仅发送公开字段，`isHarnessEntry` 检查清单结构，服务端复核显示字段和权限。`readyHarness` 查找指定执行端，不可用时拒绝派工。启动路径、登录信息和会话目录留在设备上。

## Integration Kit

查询适配器只接收 `projectReader(env)` 的 `list` 和 `get`。消息适配器验证来源和用户后，用租户范围内稳定的事件 ID 调用 `channelTicket(source, id, text)`，再交给 `projectIntake(env)`。每个渠道使用独立连接。服务端校验用途并对重复投递去重。

GitHub 适配器负责验签与工作流匹配，`hookDelivery(env)` 对临时失败重发相同载荷。请求目标与凭据在创建连接时绑定，不能由单条事件覆盖。

## 针对性验证

```sh
node --test e2e/select.mjs e2e/workspace-navigation.mjs
bun test tests/agent-kit.test.js tests/discovery.test.js tests/harness-routing.test.js tests/session-isolation.test.js tests/acp-resume.test.js
bun test tests/channels.test.js tests/automations.test.js tests/wait-conditions.test.js
```

导航回归会逐个打开已注册页面，并单独验证只读访问、工作空间与项目切换、浏览器前进和后退。完整浏览器回归使用 `npm run test:browser`。
