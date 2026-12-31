# Dubhive 独立建设与复用清单

[产品设计](README.md)　·　[架构与执行协议](architecture.md)

**当前决定**　暂停 Bamboo 拆分。Dubhive 的项目管理、工单、看板、计划、Bot 和交付可以独立实现，也可以复制已有产品中适用的逻辑。Bamboo 和 Lotus Next 保留原功能、原数据和原有使用方式。本文列出候选来源，本轮未复制产品代码。

## 1　优先复制哪些部分

下面的源码链接固定在本次阅读的版本。引入时将独立的小段逻辑、相应的测试输入与预期一同带入，改为 Dubhive 自己的数据类型。复用不要求原仓库先抽公共库。高速开发期采用 Bun 和 JavaScript，兼容的 JavaScript 函数可直接复制。Rust 和 TypeScript 逻辑按样例与断言移植，不引入原运行时依赖。

| Dubhive 需要的功能 | 已有候选 | 建议拿走什么 | 留在原产品的依赖 |
|---|---|---|---|
| 看板依赖顺序 | Lotus [deliveryOrder](https://github.com/bigduu/lotus-next/blob/7833b2538aea6607b77b32342e166b3f7a3fba39/src/lib/project-work/delivery.ts) 与[测试](https://github.com/bigduu/lotus-next/blob/7833b2538aea6607b77b32342e166b3f7a3fba39/src/lib/project-work/delivery.test.ts) | 已满足依赖、缺少前置、已取消、依赖环和分页不完整的处理。可复制独立排序函数和用例 | 原工单客户端、聊天编排、Worktree 服务。真正的派工资格由 Server 复核 |
| 到期和时区 | Lotus [workDeadline](https://github.com/bigduu/lotus-next/blob/7833b2538aea6607b77b32342e166b3f7a3fba39/src/lib/project-work/workDeadline.ts) | 时间解析与未知时间的处理，增加项目时区和最晚开始时间的测试 | 旧状态枚举和后端时钟字段。展示时间不能决定是否实际派工 |
| 验收与执行健康 | Lotus [assignmentHealth](https://github.com/bigduu/lotus-next/blob/7833b2538aea6607b77b32342e166b3f7a3fba39/src/lib/project-work/assignmentHealth.ts) 与 [ProjectDelivery](https://github.com/bigduu/lotus-next/blob/7833b2538aea6607b77b32342e166b3f7a3fba39/src/solid/project-work/ProjectDelivery.tsx) | 对照执行身份、数据过期提示、交付按版本展示的交互与测试。纯逻辑可以复制 | 原授权查询、会话跳转、特定仓库工具、整页控制器 |
| 目标与范围 | Bamboo [objective.rs](https://github.com/bigduu/Bamboo-agent/blob/8b0d15f172bb4cafa534c7502c656557653febc9/crates/infra/bamboo-tickets/src/objective.rs) | 暂停祖先、归档、循环依赖、证据属于哪一轮等约束，转成项目服务测试 | Snapshot、TicketKind、引擎内部计划和原账本结构 |
| 调度优先级 | Bamboo [scheduling.rs](https://github.com/bigduu/Bamboo-agent/blob/8b0d15f172bb4cafa534c7502c656557653febc9/crates/engine/bamboo-orchestration/src/scheduling.rs) 与 [claiming.rs](https://github.com/bigduu/Bamboo-agent/blob/8b0d15f172bb4cafa534c7502c656557653febc9/crates/infra/bamboo-tickets/src/claiming.rs) | 复制可独立的排序逻辑，保留“候选排序不能授权启动”和久候工作防饥饿的测试 | 原 Supervisor、Host 的权限模型与资源声明。多机占用记录在 Dubhive 管理 |
| 交付核查 | Bamboo [submission_verification.rs](https://github.com/bigduu/Bamboo-agent/blob/8b0d15f172bb4cafa534c7502c656557653febc9/crates/infra/bamboo-tickets/src/submission_verification.rs) 与 [accept_stop_guard.rs](https://github.com/bigduu/Bamboo-agent/blob/8b0d15f172bb4cafa534c7502c656557653febc9/crates/infra/bamboo-tickets/tests/accept_stop_guard.rs) | 复制错误版本、缺少证据、未确认结束时拒绝通过的测试场景，按交付类型调整 | 文件账本、Bamboo 的动作队列、执行权限与恢复机制 |

**建议首批只取三组**　工单依赖排序、交付版本匹配、停止与验收条件。优先拿测试场景，再判断能否直接复制函数。例如 Lotus 的 [createProjectWorkBoard](https://github.com/bigduu/lotus-next/blob/7833b2538aea6607b77b32342e166b3f7a3fba39/src/solid/project-work/createProjectWorkBoard.ts) 直接依赖旧工单协议、身份和网络状态。整套复制会让新平台在没有 Bamboo 时无法独立运行，保留交互规则更合适。

## 2　由 Dubhive 自己定义

- 项目初始化和角色权限。项目可无目标、无设备、无本地文件。每个对象都能追溯所属项目。
- Bot 的稳定身份、指引版本、多个可选执行位置和跨执行端数据确认。
- 项目知识、版本、可见范围和按次引用。项目发布的知识由 Dubhive 维护，本机记忆由相应运行时维护。
- Client 登记、绑定、停接、领取、事件补齐、未知执行核对、ACP 适配和能力协商。
- 交付版本、按标准逐项验收、跨轮对照和需要人处理的事项。

这些能力需要同时服务人、Bamboo 和不同 ACP 执行端。不要把任何一种运行时的 Session、Supervisor 或文件布局设成项目存在的条件。

## 3　功能可以并存，记录有明确归属

| 一个具体动作 | 数据落点 |
|---|---|
| 在原 Bamboo 或 Lotus 里继续管理旧工单 | 原来的业务记录保持原样。Dubhive 不轮询、不写入 |
| 在 Dubhive 建工单并交给 Bamboo | Dubhive 写工单和派工记录。Client 用现有 Bamboo ACP 入口发出独立任务，保存与实际执行的关联。无需在 Bamboo 再建同名工单 |
| 在 Dubhive 用 ACP 改派 | 新建一轮委派，重新确认资料与权限。原交付仍属于原轮次 |
| 希望复用一张旧工单 | 将来可显式复制选中的标题、要求和来源链接，生成独立草稿。旧审批、执行占用和自动派工设置不随之复制 |
| 两个产品都要访问同一仓库 | 选择独立工作区或隔离副本。不能假设外部 Bamboo 会遵守 Dubhive 的锁。共享分支的写入需另行控制 |

复制代码后，由 Dubhive 独立维护。记录来源仓库、提交、路径、采用范围和本地测试，保留适用的原始声明。不建立双向同步或强制兄弟仓库一起升级的发布依赖。不直接读取对方的活动数据库，不导入凭据、私有记忆或聊天记录。

## 4　独立性验收

1. 新机器只安装 Dubhive Server。没有 Client、Bamboo 或 Lotus，仍可管理项目、目标、人工工作与知识。
2. 只增加一台有 ACP 的 Client，能完成工单、交付与验收。某个 ACP 缺少必要能力时，明确说明原因，其余入口仍可用。
3. 经由 ACP 连接一个没有改动过的兼容 Bamboo，执行一项独立任务。Dubhive 中只有一次派工，Bamboo 仍可独立使用自身全部项目功能。
4. 停用 Dubhive。Bamboo 独立启动、原有工单、审批和内部团队照常使用，无需更改原数据。
5. 分别升级任意一方，能力不匹配时只禁用依赖该能力的操作。其他工作照常，不退回到读取私有数据库的路径。
