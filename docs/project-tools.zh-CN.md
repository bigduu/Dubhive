# DubHive 项目协作与接入

## 从一个项目开始

打开项目，在「更多项目操作」进入项目连接和运行统计。只有项目管理者能管理连接。每个调用方分别创建连接，密钥只在生成时显示一次。轮换会立即使旧密钥失效。连接创建者失去最后一条管理权限时，该连接停用，重新授予权限后也需重新创建。

| 从哪里进入 | 如何使用 | 本版边界 |
| --- | --- | --- |
| 智能体 → 对话创建 | 选择一个能聊天的智能体，描述职责，检查名称、说明与指令，手动配置设备、模型和授权后保存 | 首个智能体要手动创建。需有可调用的普通非 Git 智能体。对话不能直接授予 MCP 或 Skill |
| 智能体 → 模型与并发 | 填执行端支持的模型 ID。项目管理员可以限制同时运行的任务数 | 模型需要新版 Client 与支持 `session/set_model` 的执行端。工单、分诊和聊天共用项目额度，每个设备登记仍串行 |
| 智能体 → 小队、快捷操作 | 指派给队长，按需点名邀请成员。在工单讨论中选择智能体或小队，预览共享内容后发送 | 公开协助答复不改变主流程状态。每次选择一个对象，队长不会自动拆分派工 |
| 工作流 → 步骤 | 设置业务阶段，在两个智能体步骤之间插入指定成员，处理人提交结果后继续 | 人工处理人需要验收权。暂不支持首尾或连续人工节点。阶段视图只读，手动列仍可拖拽 |
| 项目工单 → 显示设置 → 工单属性 | 建立文本或单选属性，详情中填值，列表筛选。表格支持批量增减标签 | 支持改名和追加选项。撤销最近一次表格编辑会重验权限和版本，仅恢复字段，分诊不会重新启动 |
| 工单视图 → 共享 | 明确选择项目范围，保存并共享 | 发布者需拥有全部所选项目的管理权，查看者需能访问全部范围 |
| 知识库和 Skill | 在文件夹内管理文档，查看版本并恢复为新版。可对指定版本评论，作者可编辑并保留历史，评论不会进入智能体派工。Skill 支持从 Markdown 或导出的 JSON 包更新，预览后保存 | 一份正文和最多 12 个文本参考文件，总计最多 24,000 字。现有智能体保持原绑定版本。更新由用户选择文件触发 |
| 自动化 | 编辑模板和目标、立即运行、输入五段数字 Cron 和 IANA 时区。可给 Webhook 指定精确匹配的 eventType | 手动运行不改变排期。重试保持 eventId 与事件类型一致。模板和执行目标在页面配置，事件不能覆盖 |
| 设备 | 登记时添加 `--profile qa` 等名称。设备详情可请求空闲 Client 重新发现本机 Harness | 不同登记使用不同目录、回执和自启配置，显式工作目录要分开。不会远程执行任意命令或静默升级 |
| 运行统计 | 按智能体、设备或执行端查看最近 7、30、90 天派工，展开异常行回到工单 | 只统计工单派工。以执行端当轮返回的 usage 为准，按币种汇总，括号标示上报覆盖，缺失数据不估算 |

## 独立管理 CLI 和 MCP

执行 `npm ci --ignore-scripts`、`bun run build:manage`，或从项目连接页下载当前服务器平台的管理 CLI。它与执行任务的 `dubhive` 分开运行，不读取 Client 登记或会话。将页面提供的地址和密钥分别注入调用进程的 `DUBHIVE_LINK_URL`、`DUBHIVE_LINK_TOKEN`，使用 HTTPS 或本机回环地址。密钥请存入调用端的秘密管理工具。

使用「管理 CLI / MCP」查询连接。MCP 宿主的 command 填管理程序绝对路径，args 填 `["mcp"]`，通过宿主传入上述两个环境变量。stdio 仅提供 `list_tickets`、`get_ticket`。

```sh
./dubhive-manage list
./dubhive-manage get <工单UUID>
./dubhive-manage mcp
```

「外部建单」使用另一把密钥，仅允许向该项目投递未指派工单。事件编号用于去重，外部消息不会自动进入 Triage 或启动执行。

```sh
./dubhive-manage create <来源事件编号> "工单标题" "说明"
```

## 项目级 GitHub 回调

1. 先在项目连接里添加 GitHub，选择 Client 登记的同名仓库标识，核对仓库、工作流路径和分支前缀。同一项目的同一标识只能有一个启用的连接。
2. 按 [GitHub Actions 接入](github-actions.md) 启动签名适配器。使用项目连接生成的 `/api/links/…` 地址和密钥作为 `DUBHIVE_HOOK_URL` 和 `DUBHIVE_HOOK_TOKEN`。在 GitHub 配置独立 Webhook 签名密钥。订阅 workflow_run 和 pull_request。工作流应监听所选前缀的 push。
3. Git 工作流完成后，在工单「设置等待条件」选 CI 和项目仓库，可启用失败自动打回。使用查询连接运行 `get`，核对 ci 中的仓库、分支、完整 SHA 和交付引用。只有待检查的交付才会提供这些字段。
4. 在持有该交付引用的可信本地仓库中发布。origin 的推送 URL 须为 `https://github.com/owner/repo.git`，本机 Git 需有目标仓库写权限。下列命令会真的推送指定提交，提交和分支需与工单一致，不强推。也可以沿用现有发布流程。

```sh
./dubhive-manage publish <工单UUID> <本地仓库路径> <owner/repo> <交付分支> <完整SHA>
```

5. 新一轮修复后，重新核对并发布新的 SHA。签名适配器只将符合配置的事件传给项目。PR 只更新关联状态，CI 通过后保留人工验收。若启用单工单回调，可继续使用原来的 `/api/hooks/…` 地址。停用项目连接会将等待中的规则转为人工处理。

## 消息建单

每个渠道使用单独的「外部建单」连接，给适配器进程注入对应的 `DUBHIVE_LINK_URL` 和 `DUBHIVE_LINK_TOKEN`。两者均只处理显式 `/dubhive 工单内容`。首行作为标题，正文最多 4,000 字。请核对渠道成员是否有权向该项目投递信息。

- Slack 使用 `bun apps/integrations/channels.js slack`。配置 `SLACK_SIGNING_SECRET`、`SLACK_TEAM_ID` 和 `SLACK_CHANNEL_ID`。通过受管 HTTPS 入口将斜杠命令发送至本机 43952 端口的 `/slack`，端口可以用 `PORT` 修改。转发需保留原始正文及[签名头](https://docs.slack.dev/authentication/verifying-requests-from-slack/)。
- 飞书使用 `bun apps/integrations/channels.js feishu`。配置 `FEISHU_APP_ID`、`FEISHU_APP_SECRET` 和 `FEISHU_CHAT_ID`，在应用中启用长连接并订阅 `im.message.receive_v1`。使用[官方 Node SDK](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/server-side-sdk/nodejs-sdk/handling-events)接收指定会话中人发送的文本命令，应用需能收到此类消息。

以上渠道均需各自应用和可用配置，默认关闭。没有双向评论同步、渠道身份映射或向群聊主动推送的能力。
