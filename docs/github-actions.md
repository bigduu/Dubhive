# GitHub Actions 回调

适配器把 GitHub 仓库的 `workflow_run` 完成事件转给一条 DubHive CI 等待规则。GitHub 发送带签名的 JSON，适配器在本机校验后，用独立的 DubHive 密钥投递结果。GitHub Actions 作业无需接触 DubHive 密钥。

## 配置

1. 确认仓库有一个在受信任分支上通过 `push` 运行的测试工作流。限制该分支前缀下的写入权限，保护工作流定义。使用独立的 Webhook 密钥。
2. 在工单详情为已交付的 Git 提交配置 CI 等待。若希望失败后续接开发会话、通过后由人验收，选择自动修复模式。保存并复制回调地址与一次性显示的密钥。
3. 为适配器进程配置下表环境变量，密钥通过本机密钥管理工具提供。运行 `bun apps/integrations/github-actions.js`，只将适配器的 `POST /github` 通过 HTTPS 反向代理发布给 GitHub。代理需保留原始请求体和签名头。DubHive Web 和 Client 端口可以保持私有。
4. 在 GitHub 仓库的 **Settings → Webhooks → Add webhook** 中填写公开的 `https://<主机>/github`，选择 `application/json`，Secret 使用 `GITHUB_WEBHOOK_SECRET`，启用 TLS 验证，选择 **Workflow runs**。保存后确认 ping 返回 HTTP 200。
5. 向指定分支推送交付的完整提交。若工作流已完成，可在 GitHub 的 Webhook 交付记录中重新投递对应事件，或在 Actions 中重跑。每次修复都需要将新交付的提交推送到匹配分支。Client 必须先向 DubHive 报告这次开发交付。若 CI 先于人工审查或本地 QA 完成，DubHive 会暂存该提交的结果，仅在后续步骤全部通过且开发交付和 SHA 仍然一致时使用。适配器只负责接收结果，Git 推送由发布方执行。

| 环境变量 | 示例或约束 |
| --- | --- |
| `GITHUB_REPOSITORY` | `owner/repo` |
| `GITHUB_WORKFLOW_PATH` | `.github/workflows/verify.yml`，精确匹配 |
| `GITHUB_BRANCH_PREFIX` | `dubhive-ci/`，以斜杠结尾 |
| `GITHUB_WEBHOOK_SECRET` | GitHub 请求签名密钥，至少 32 个字符，建议使用 32 字节随机值的十六进制编码 |
| `DUBHIVE_HOOK_URL` | `http://127.0.0.1:43921/api/hooks/<规则 UUID>` 或团队 HTTPS 回调地址 |
| `DUBHIVE_HOOK_TOKEN` | DubHive 规则密钥，43 个字符，独立于 GitHub 请求签名密钥 |
| `PORT` | 默认 `43951`，仅监听 `127.0.0.1` |

## 核对运行结果

- 只有仓库与提交来源均匹配、分支前缀及工作流路径相符的 `push` 作业可以触发。PR、来自其他仓库的运行、进行中和取消的运行均会忽略。适配器仅转发运行标识、完整 SHA、成功或失败状态和按仓库名及运行编号构造的链接。
- HTTP 200 表示 ping 成功或 DubHive 已响应成功。HTTP 204 表示已忽略。HTTP 401 表示签名校验失败。HTTP 502 表示 DubHive 未接收成功，在适配器日志核对下游状态。409 常见于工单已换版、SHA 不匹配或规则已结束。
- 网络故障、408、429 和 5xx 最多尝试三次。修复转发故障后可在 GitHub 重新投递。每次运行尝试使用 `github:<run_id>:<run_attempt>` 去重。同一次尝试的重投沿用编号。
- 更新任一密钥后同步更新对应端并重启适配器。临时验证结束后，移除 GitHub Webhook 并停用其公开入口。长期部署应由进程管理器维持适配器并为每条独立规则配置对应的入口和密钥。
