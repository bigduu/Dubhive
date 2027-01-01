# DubHive 的代码结构与扩展入口

当前可以复用 Web 组件、ACP 会话和项目连接。它们随 DubHive 一起开发，尚未发布供第三方独立安装的 SDK。新增页面内组件、接入已有协议的渠道比较直接。新增整页、跨作用域功能或原生执行端时，仍需同时检查多个模块。

## 从哪里开始

| 需求 | 现有代码 | 边界 |
| --- | --- | --- |
| 表单、弹层、列表、选择器 | [ui.js](../../apps/web/ui.js)、[popup.js](../../apps/web/popup.js)、[select.js](../../apps/web/select.js)、[theme.css](../../apps/web/theme.css) | 组件负责展示和输入。调用方提供数据与动作，服务端复核权限。 |
| 接入步骤、命令示例、复制反馈 | [guide-kit.js](../../apps/web/guide-kit.js)、[Git 接入](../../apps/web/repository-guide.js)、[设备接入](../../apps/web/device-guide.js) | 静态内容用通用组件。会过期的配对命令由 [device-pairing.js](../../apps/web/device-pairing.js) 管理，保留倒计时与连接状态。 |
| 探测执行端、发起与续接会话 | [packages/acp](../../packages/acp/index.js) 中的 `probeAcp`、`runAcp`、`acpConversation` | [会话目录](../../packages/acp/session-home.js) 和启动参数归客户端，服务端只接收执行所需的状态与标识。 |
| 项目查询和外部建单 | [project-link.js](../../packages/project-link.js)、[管理工具](../../apps/manage/index.js)、[渠道](../../apps/integrations/channels.js) | 共用请求和错误处理。按连接用途分别授权，管理工具的 MCP 只提供查询。 |
| 执行端标识、工作空间范围 | [harness-wire.js](../../packages/harness-wire.js)、[resource-wire.js](../../packages/resource-wire.js) | 仅共享协议常量。工作空间登记、无项目执行和项目授权各有自己的语义。 |

主应用从 [apps/server/index.js](../../apps/server/index.js) 启动，浏览器代码在 [apps/web](../../apps/web/)，执行客户端在 [apps/cli](../../apps/cli/)。`start:demo` 使用的 `src/` 和 `web/` 属于独立演示。

## 三种常见改动

- **添加资源页**。先决定资源归属以及项目能使用哪些操作。检查 [app.js](../../apps/web/app.js) 的路由、加载与渲染，再检查 [shell.js](../../apps/web/shell.js) 的导航。从项目跳到工作空间时清除项目上下文，参考 [library-actions.js](../../apps/web/library-actions.js)。在服务端检查资源所有权与目标项目权限。验证无项目进入、项目间切换、后退、撤权和只读访问。
- **新增内置执行端**。在共享标识表登记 ID，在 [discovery.js](../../apps/cli/discovery.js) 明确可启动程序，在 [local.js](../../apps/cli/local.js) 检查显式配置。核对会话目录、登录状态和原生续接。新 ID 本身不提供启动能力。`custom` 只接受显式配置。跑 discovery、harness-routing、session-isolation 和 acp-resume 测试。
- **新增消息渠道**。复用项目连接请求，单独处理渠道的身份校验、事件去重和回复格式。使用独立连接验证跨项目拒绝、撤销、轮换和重复投递。跑 channels、automations 测试。

## 接下来优先整理的边界

1. 把页面标识、作用域、导航分组、加载和渲染入口放在同一份页面定义中。从设备接入和执行环境两页开始，验证深链接和前进后退。服务端继续单独鉴权。
2. 逐步把 Web 基础组件中的 Git、设备和项目展示逻辑移回业务模块。只对已有多个调用方的交互提炼组件。
3. 按功能拆开服务端的 HTTP 分发，保留统一的上下文解析与事务边界。等有独立消费方和版本需求时，再确定对外 SDK 的兼容范围。
