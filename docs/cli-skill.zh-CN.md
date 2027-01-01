# 用 DubHive Client 登记本机 Skill

**先核对公开信息，再配对设备。** 在下载 Client 的目录中运行以下命令。预览和生成配置不需要连接服务器，也不会执行 Skill、扫描其他文件或启动模型。

```sh
./dubhive skills inspect --file ./release-check/SKILL.md
```

单个 Skill 最快的接入方式是在项目的「接入设备」页面复制首次配对命令，在命令末尾追加 `--skill ./release-check/SKILL.md`。手动使用 `setup` 也支持这个参数。不要把含配对码的完整命令发到聊天、工单或日志中。需要避免配对码进入终端历史时，使用 `--code-stdin` 代替命令行中的配对码参数。

接入后，在「智能体」中选择这台设备，勾选对应的 Skill，保存并核对派工预览。登记不会自动授权每个智能体使用该 Skill。

## 多个 Skill 或指定公开名称

每次导入都创建新文件。先选一个自己有权限写入的私有目录，避免把正文放进项目仓库。

```sh
./dubhive skills import --file ./release-check/SKILL.md \
  --id release-check --name "发布检查" --version v1 --out ./client.json

./dubhive skills import --file ./release-check/SKILL.md \
  --file ./review/SKILL.md --out ./team-client.json

./dubhive skills list --config "$PWD/client.json"
./dubhive skills inspect release-check --config "$PWD/client.json"
```

首次配对时，在 `connect` 或 `setup` 命令后追加 `--config "$PWD/client.json"`。与 `--skill` 二选一。若已有 Git、MCP 或执行端配置，先在新副本中合并 `skills` 数组，检查授权后再配对。导入命令不合并、不覆盖已有配置。

- 每个 `--file` 显式指定一份 UTF-8 编码的 `SKILL.md`。只读取该文件，指引须有正文，含文件头最多 65,536 个 UTF-16 码元。不打包脚本、附加文件或目录。
- 若有 YAML 文件头，名称取自 `name`。符合标识格式的名称也用作 ID，否则 ID 由内容摘要生成。未声明名称时用 ID 显示。默认版本为 `sha256-` 加内容摘要前 16 位。修改指引后请使用新的版本。
- 单文件可指定 `--id`、`--name`、`--version`。ID 以英文字母或数字开头，可含 `._:/-`，最多 100 个字符。名称和版本分别最多 120、80 个字符。
- 每台设备最多登记 64 项，ID 不能重复。生成的 JSON 最大 1 MiB，包含本机正文，创建时限制为仅当前用户读写。不要提交到版本库。

## 核对当前设备

```sh
./dubhive skills list
./dubhive skills inspect release-check
```

不带 `--config` 时，这两条命令只读当前 Client 的登记快照。后台服务运行中也可以查询。需要切换本机登记时，用绝对路径指定 `DUBHIVE_CLIENT_HOME`。未登记时可以直接预览源文件。登记完成后修改源文件或 JSON 不会替换已有设备的授权。更换技能版本时，在独立的 Client 数据目录登记新设备，再由项目管理员核对并改绑智能体。

注册时只上报每项 Skill 的 ID、名称和版本。`inspect` 还在本机显示 UTF-8 字节数及完整 SHA-256，供比对实际内容。首次执行选用该技能的任务时，Client 将指引交给所选执行端，可能进入模型上下文或生成的交付内容。原生续接会重新校验授权，不会重复拼接旧指引。请先检查来源与敏感内容。

## 与本机 Multica CLI 基线对照

下表比较命令行入口。网页可操作的功能不计入 CLI 支持范围。

| 命令域 | Multica | DubHive Client 当前能力与差距 |
| --- | --- | --- |
| 技能 | `skill list/get/import/search/refresh`，管理文件、标签和版本 | `skills list/inspect/import` 处理本机 Markdown 和登记快照。没有空间级发布、远程下载、在线刷新或文件树管理 |
| 智能体与团队 | `agent`、`agent skills list/set/add/remove`、`squad` | 设备登记可选资源。智能体授权与改绑在网页操作，CLI 尚无团队或智能体管理 |
| 运行环境 | `daemon`、`runtime`、`env`、`mcp` | `connect`、`daemon start`、`service`、`status`、`harnesses`。MCP 在本机配置，不提供空间管理桥接 |
| 项目和协作 | `project`、`issue`、`inbox`、`workflow`、`view`、`label`、`property`、`doc`、`chat`、`attachment` | 尚无对应的项目、工单、收件箱、筛选、文档、会话和附件 CLI |
| 工作区与自动化 | `workspace`、`repo`、`autopilot`、`quick-action` | 一个本机数据目录绑定一个项目，可指定 Git 配置。没有跨工作区管理、自动化编排命令 |
| 身份和配置 | `auth`、`login`、`setup`、`config`、`user`、`update`、`version` | 通过配对注册设备，配置保存在本机。没有成员账户登录、资料管理和升级命令 |

对照依据为 Multica 本机源码 `apps/docs/content/docs/cli.mdx` 的 Agents and skills、Command overview 与 Command reference，及 `server/cmd/multica/main.go`、`cmd_skill.go`、`cmd_agent.go`。DubHive 对应 [命令路由](../apps/cli/index.js)、[技能读写](../apps/cli/skills.js)、[登记与执行校验](../apps/cli/local.js) 和 [独立测试](../tests/cli-skills.test.js)。
