# OpenCode 原生项目

这个插件只接收已授权项目内的任务。OpenCode 根据 Git 历史识别项目。Client 从 OpenCode 的会话清单读取项目 ID，在本机保存授权。每条会话有独立的工作目录和 OpenCode 数据目录。

## 接入

1. Workspace 管理员打开「团队 → 插件管理」，安装 [plugin.json](plugin.json)，勾选「原生项目」并启用。要在智能体里指定模型，还需勾选「指定模型」。
2. 设备所有者从插件配置中复制 Client 示例，在本机设置可执行文件的绝对路径。保留 `projectAdapter: "opencode"` 和 `args: ["acp", "--pure"]`。本机验证版本为 OpenCode 1.19.6。程序需支持原生续接和 `session list --format json --pure`。
3. 在「执行环境」生成配对命令，使用独立 Client 配置，附加 `--config /absolute/client.json`。插件使用隔离的环境，需要其中可用的模型。不要在公开清单中写入账号、路径或密钥。
4. 创建 Workspace 智能体，选择该运行时的 OpenCode Projects，授权给指定项目。此授权不会开放个人对话或无项目工单。
5. 项目管理员在项目内的执行环境详情点击「原生项目」，将登记命令交给设备所有者。每个项目分别登记，使用同一 Client 配置。

```sh
dubhive native-projects add --project "$PROJECT_UUID" --plugin x-opencode-project --repo "$REPO_ROOT" --name "$LABEL"
dubhive native-projects list
```

6. Client 在私有副本里创建一次不发送提示词的探测会话。同步后，管理员选择公开名称，保存绑定，再派工。

## 工作目录和续接

- 只登记可信、独立的本机 Git 仓库。使用规范绝对路径。需要完整历史和已提交的 HEAD。暂不支持关联工作树、浅克隆、交替对象目录、符号链接或子模块。Client 数据目录和源仓库应彼此独立。
- 普通工单在固定提交的独立副本中执行。源仓库的未提交改动不会带入，副本的修改不会自动写回。源 HEAD 或目录身份发生变化时，重新授权并建立新会话。Git 交付工作流仍使用自身授权的检出目录，OpenCode 项目身份也必须匹配。
- 每轮结束关闭 ACP 进程。续接前核对已保存的会话 ID、OpenCode 项目 ID 和工作目录。新建或恢复后，在发送提示词前再次核对。无法确认时停止执行。原生项目为 `global` 时拒绝登记。执行目录和账号隔离不构成操作系统沙箱。
- 使用 `dubhive native-projects remove --key "$GRANT_KEY"` 撤销本机授权。管理员可在项目中解除绑定。重新授权不会恢复旧会话的使用权。已交付内容仍供原项目成员查看。

## 本机验证

在 DubHive 根目录执行以下命令，使用已安装的 OpenCode 创建真实会话、验证冷启动续接和拒绝错误绑定，全程不发送模型提示词。

```sh
DUBHIVE_TEST_OPENCODE="$(command -v opencode)" bun test tests/opencode-native.test.js
```
