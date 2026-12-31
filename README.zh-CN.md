# Dubhive · 枢巢

[English](README.md) · [产品与架构设计](docs/design/README.md) · [执行契约草案](docs/execution-contract.md)

枢巢负责智能体团队的项目协作。首版提供独立的本地看板，可以创建目标、拆分工单、派给一台模拟主机，再根据交付记录决定验收或返工。

下一阶段采用 Bun 和 JavaScript。参见[多项目与团队隔离](docs/design/access.md)、[Bot 的 Skill 与 MCP](docs/design/bot.md) 和[独立 CLI](docs/design/client.md)。下方命令用于当前演示版。

## 启动

使用带有内置 SQLite 的 Node.js 22.13 或更高版本。运行服务无需安装额外依赖。

```sh
npm start
```

打开 [127.0.0.1:4317](http://127.0.0.1:4317/)。

1. 新建目标，在目标下创建工单，填写验收标准。
2. 打开工单并选择**派工**。约四秒后会收到模拟交付，工单进入待验收。
3. 填写意见，选择**退回返工**。确认原因后选择**重新派工**。
4. 对照两轮的执行编号、交付版本和评语，选择**验收通过**。

**仅供本机演练。** 服务监听 IPv4 回环地址，按单用户设计，未提供登录与权限管理，请勿对外转发端口。模拟主机只记录请求并生成演练回执，不会执行命令、验证验收标准、读取 Bamboo 数据或修改工作区。

默认数据目录为 `~/.dubhive/local-demo`。可通过 `DUBHIVE_PORT` 修改端口，用 `DUBHIVE_DATA_DIR` 指定目录。选择新目录即可获得空看板。使用原目录重启会继续核对未完成的派工。请成对保留看板和模拟主机的数据库。

## 职责划分

| 组件 | 负责的工作 |
| --- | --- |
| 枢巢 | 项目目标、工单、看板、派工、验收与返工 |
| 执行主机 | 工作区访问、本地授权、技能、记忆、计划、内部智能体协作、恢复和执行证据 |
| 客户端 | 对话、进度与本地审批，可按需打开项目管理入口 |

计划首先接入 [Bamboo](https://github.com/bigduu/Bamboo-agent) 作为真实执行主机。未安装枢巢时，Bamboo 仍可独立执行本机任务。已有项目和待决审批保持原状。跨主机调度、存量迁移与远程访问尚未实现。

## 验证

运行 `npm test` 检查存储、模拟主机、派工恢复与 HTTP 接口。需要验证双窗口验收和手机宽度布局时，安装开发依赖和 Chromium 后运行浏览器测试。

```sh
npm ci
npx playwright install --only-shell chromium
npm run test:browser
```

另见[本地流程与接口](docs/local-workflow.md)和[执行契约草案](docs/execution-contract.md)。
