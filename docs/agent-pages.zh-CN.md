# 智能体的创建、复制与编辑

目录中点击名称可进入独立详情。详情主区显示工作和运行历史以及指令，侧栏显示设备、MCP 和 Skill。项目 Skill 可固定历史版本，更新后需要在智能体中明确切换。项目草稿可以预先选择项目 Skill。复制时项目 Skill 和 MCP 需要重新选择，只有同设备仍可用的本地 Skill 会被保留。

本次对照 Multica 源码 `d2793d3` 的 Web 手动创建流程。下文的参考路径相对其 `packages/views/agents/` 目录。布局还参考了同版本 `apps/docs/public/videos/demos/create-agent-dark.jpg`。[本机 Multica v0.19.2](multica-audit/本机页面核验.md) 实测至运行环境选择页。手动表单和创建成功后的行为按上述源码对照，未创建云端资源。

## 页面与交互

| 页面 | Multica 参考 | DubHive 的实际行为与边界 |
| --- | --- | --- |
| 列表与入口 | `components/agent-row-actions.tsx` 第 49–52、188–191 行 | [项目智能体](../apps/web/agent-directory.js)按当前项目展示。管理员可创建、编辑或复制，其他成员可查看。配对完成后直接使用刚登记的设备。工单和自动分配弹窗中的新建保留原有返回路径。 |
| 选择运行环境 | `create/choose-runtime-page.tsx` 第 218–330 行、`create/runtime-choice-list.tsx` 第 106–188 行 | [环境选择页](../apps/web/agent-runtime.js)按设备列出执行端，可搜索机器、工作区、执行端和仓库。显示检测状态、版本、默认项、Git 限制和 MCP 能力。没有登记设备时可连接设备或先写草稿。已登记但暂时离线的设备仍可配置，派工将等待上线。可选状态并不保证账号已经授权或额度可用。 |
| 名称与团队简介 | `create/agent-configuration-panel.tsx` 第 122–192 行、407–449 行 | [配置页](../apps/web/agent-studio.js)用名称首字作为头像。同名时提示区分。简介最多 500 字，仅供项目成员查看。工作指令单独保存并随任务发送。暂不提供上传头像、对话开场白和全局名称唯一性。 |
| 工作指令 | 同一配置面板第 192–229 行、`create/builder-workspace.tsx` 第 46–85 行 | 可从代码审查、研发、质量验证、调研模板起步，或从本项目其他智能体复制文字。点击套用后仍可改写，原有设备和授权保持不变。没有接入对话式 Agent Builder，套用模板不会调用模型。 |
| 执行与访问 | 同一配置面板第 230–405、465–508 行 | 可以直接调整设备和执行端。Git 绑定展示仓库、基准和已登记测试。凭据与执行参数留在执行设备上，模型、思考强度、服务等级和自定义参数没有独立的服务端字段。使用范围沿用项目角色，没有逐个智能体设置的调用名单。 |
| Skill 和 MCP | `components/tabs/skills-tab.tsx`、`components/tabs/mcp-config-tab.tsx` 第 97–107 行 | 按设备选择已登记的 Skill 版本和完整 MCP 工具组，各最多 16 项。切换设备或执行端时重新计算可选项，只提交当前有效选择。不支持 MCP 的执行端不提供 MCP 勾选。浏览器不能添加命令、连接密钥或扩展工具范围。服务端校验见 [catalog.js](../apps/server/catalog.js)。 |
| 复制与个人草稿 | `create/use-duplicate-draft-seed.ts` 第 8–63 行、`create/use-manual-draft-sync.ts` 第 30–92 行 | 卡片上的复制会生成新名称，带入简介和指令，保留同设备仍有效的 Skill。MCP 必须重新选择。个人草稿仅在本页签的 sessionStorage 中暂存文字，按用户、项目和源智能体区分，恢复需主动点击。保存成功后清除。未绑定的项目草稿则由服务器保存，对项目成员可见。 |
| 创建完成 | `create/agent-created-page.tsx` 第 51–154 行 | 完成页显示实际设备与执行端。普通可派工智能体可以预选到首张工单，仍须填写验收标准并勾选确认。Git 智能体进入工作流库，草稿可继续绑定。没有添加聊天、提及或小队入口。创建本身不会发起任务。 |
| 编辑与改绑 | `components/agent-properties-panel.tsx` 第 107–144 行 | 编辑沿用配置页。服务端检查版本，版本或设备能力变化后会阻止旧页面覆盖数据并保留已输入文字。原执行端不可用时必须重选。配置更新涉及工作流或自动分配时会提示重新确认绑定。 |

## 可复核的路径

- [agent-studio.mjs](../e2e/agent-studio.mjs)覆盖空项目、模板、跨项目草稿隔离、设备检索、禁用执行端、工具授权、首单确认、复制、编辑冲突、Git 分流与窄屏布局。
- [harnesses.mjs](../e2e/harnesses.mjs)覆盖配对后的预选、切换执行端、MCP 适配和原绑定失效。[project-board.mjs](../e2e/project-board.mjs)覆盖在派工界面创建后返回原工单。
- 浏览器测试使用临时项目和测试设备。测试不验证真实模型质量、第三方账号或跨机器在线可用性。
