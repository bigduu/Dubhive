# Dubhive · 枢巢

[English](README.md) · [本地工作流与接口](docs/local-workflow.md) · [执行客户端](docs/execution-contract.md)

枢巢在单机上管理多个项目。你可以为项目初始化工作区，连接 Bamboo 或 ACP 执行端，创建 Bot，附上知识条目，立即派工或预约执行。收到交付后，可以逐轮比较并决定验收或返工。

## 从零启动

使用近期稳定版 Rust、Cargo、C 编译器及 Node.js 22.13 或更高版本。确保在终端能找到 `node`。在源码目录启动服务，Rust Server 会自动启动独立的本机 Client。日常运行无需安装 npm 依赖。

```sh
cargo run --locked
```

打开 [127.0.0.1:4317](http://127.0.0.1:4317/)。默认提供**本地模拟执行**，可先演练流程。接入真实主机时，按需设置下列环境变量再启动。Bamboo 使用本机实际监听端口，ACP 使用本机的[配置文件](docs/connections.example.json)，只保留已经安装并信任的入口。

```sh
export DUBHIVE_BAMBOO_URL=http://127.0.0.1:9562
export DUBHIVE_ACP_CONFIG="$HOME/.dubhive/connections.json"
cargo run --locked
```

1. 点击**新建项目**，系统会创建独立工作区。将需要处理的文件放在顶部显示的目录内。
2. 在**连接**页选择执行端。连接成功后，新建 **Bot** 并填写工作指引。ACP 连接成功表示协议握手通过，登录和任务权限在执行时确认。
3. 在**知识库**中维护项目资料。回到**看板**，创建目标和工单，写明验收标准。
4. 打开工单，选择 Bot，勾选需要发送的知识。可立即派工，或指定一次执行时间。在**调度**页可以取消尚未派出的预约。
5. 核对交付正文和执行编号。填写意见并**退回返工**会保留原交付。选择**验收通过**后记录本轮验收结果。

## 边界与数据

- Rust Server 负责项目、目标、工单、知识快照、调度和验收。本机 Client 通过私有管道与 Server 通信，管理执行记录、Bamboo 原生接口和 ACP 进程。
- [Bamboo](https://github.com/bigduu/Bamboo-agent) 自主管理技能、记忆、规划、内部团队和授权。枢巢不接管本机审批，也不要求 Bamboo 安装枢巢。
- 仅供可信单用户本机使用。服务只监听 IPv4 回环地址，无登录功能，请勿对外转发。工作目录不能限制执行端本身的权限。真实执行可能写入文件、调用外部模型、产生费用。请先确认执行端和资料可信。
- `DUBHIVE_PORT` 默认为 `4317`，`DUBHIVE_HOME` 默认为 `~/.dubhive/projects-local`。停机后完整备份，按原路径整套恢复。每个项目同时最多有一项在途执行。当前支持单次预约，尚未开放跨机器客户端或多人访问。
- 使用 `npm start` 仍可运行独立看板。旧看板、Bamboo 存量项目及审批不会被自动迁移。

自动化测试命令见[验证步骤](README.md#verification)，实际派工可参考[本机样例](docs/local-workflow.md#live-smoke-test)。
