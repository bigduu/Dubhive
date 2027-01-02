# DubHive Agent 插件 SDK

使用这个 SDK 可以将提供 ACP 标准输入输出接口的 Agent 接入 DubHive。开发者发布公开的 JSON 清单，Workspace 管理员安装并启用插件。启动程序和参数始终由 Client 控制。Server 和浏览器只处理数据。

需要绑定具体代码项目时，可参考 [OpenCode 原生项目接入](../../examples/opencode-project/README.md)。普通 OpenCode 插件继续支持无项目任务。

## 编写插件

以 [OpenCode 清单](../../examples/opencode/plugin.json) 为例，在仓库根目录运行以下命令。验证通过后，命令输出可直接安装的 JSON。失败时退出码为 1。

```sh
bun packages/agent-plugins/sdk.js check examples/opencode/plugin.json
```

也可以在自己的构建脚本中调用 `definePlugin`。它返回不可变的清单对象，遇到无效字段会抛出 `TypeError`。

```js
import { definePlugin } from './packages/agent-plugins/sdk.js'

const plugin = definePlugin({
  apiVersion: 1,
  id: 'x-opencode',
  name: 'OpenCode',
  version: '1.0.0',
  description: '通过本机 OpenCode ACP 执行代码分析和开发任务。'
})
console.log(JSON.stringify(plugin, null, 2))
```

| 字段 | 规则 |
| --- | --- |
| `apiVersion` | 数字 `1` |
| `id` | 以 `x-` 开头，总长 3–48 个字符。使用小写英文字母和数字，单词之间用一个短横线连接 |
| `name` | 1–100 个字符的单行公开名称 |
| `version` | 插件版本，使用三段数字，如 `1.0.0`。与 ACP 程序自身的版本分别记录 |
| `description` | 可选，1–400 个字符的单行公开说明 |

清单仅接受上述字段。请勿在名称、说明或其他公开内容中填写凭据、目录和原生项目 ID。工具能力由 Client 初始化 ACP 时探测，详情见 [Agent Kit](../../docs/design/kits.md#agent-kit)。

## 让社区插件出现在 npm 目录

参考 [package.json 示例](../../examples/npm-plugin/package.json)。将包名、插件 ID 和展示名称改为自己的标识，并按以下步骤检查。

1. 在 npm 包的 [`keywords`](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#keywords) 数组中加入完整的小写关键词 `dubhive-plugin`。可同时保留其他关键词。
2. 将上述插件清单完整放入 `package.json` 的 `dubhive` 字段。`dubhive.version` 必须等于 npm 包的 `version`。包名可带作用域，如 `@example/dubhive-review`。名称各段以小写字母或数字开头，其余字符允许小写字母、数字、点、短横线及下划线，总长不超过 214 个字符。
3. 在 DubHive 仓库根目录运行本地检查。传入自己的 `package.json` 路径即可验证待发布的包。也可在构建脚本中调用 `defineNpmPlugin(pkg)`，它仅返回校验后的插件清单。

```sh
bun packages/agent-plugins/sdk.js check-npm examples/npm-plugin/package.json
```

4. 公开发布后，目录按关键词发现包，再检查 [`latest` 指向的版本](https://docs.npmjs.com/cli/v11/commands/npm-dist-tag/)。`dubhive-plugin` 用于搜索，`latest` 用于选取版本。单独创建名为 `dubhive-plugin` 的 dist-tag 无法加入目录。新包需要等 npm 搜索索引更新后才可发现。

[Qwen Code 社区插件](../../plugins/qwen-code/README.md) 提供可用的 Client 配置和原生续接验证方法。安装真实 Qwen Code 并启动示例中的本机模型服务后，可在仓库根目录运行以下检查。它会在临时工作目录中启动两个独立的 ACP 进程，向本机模型发送两条消息，检查第二个进程能否从原生会话取回随机标记。

```sh
DUBHIVE_TEST_QWEN="$(command -v qwen)" bun test tests/qwen-plugin.test.js
```

### 来源与权限

目录仅展示未标记废弃、带有 SHA-512 完整性标识的合规版本。安装前服务端重新核对包名、版本、完整性标识和清单。如有变化，请刷新目录并重新确认。

DubHive 只读取 npm 元数据。安装时仅保存公开清单和来源记录，无须运行 `npm install`，也不会执行包内脚本。社区插件由 Workspace 管理员检查来源并启用。已启用的插件可在「接入 Client」检查设备上的程序。

**Official** 标记由 DubHive 随版本维护的内置插件和官方清单决定。社区发布者不能自填 `official` 或占用官方插件的 ID 和名称。此标记不验证本机程序、模型服务或依赖项。

## 在页面接入 Client

新配对的 Workspace 自动发现型 Client 默认开放此能力。配对时加 `--no-agent-setup` 可关闭。已有自动发现型 Client 升级后，先停止服务，在设备上运行一次 `dubhive harnesses --agent-setup`，再启动。可用 `dubhive harnesses --no-agent-setup` 撤回许可。指定单个执行端或从项目配对的 Client 不开放远程安装。

1. 在「插件管理」启用插件，选择「接入 Client」。仅 Workspace 管理员可操作本人配对的 Workspace 设备。选择在线设备后，Client 会在空闲时检测，执行中的工单保持原会话。
2. 检测到可用程序后直接创建智能体。如果未安装，只有 Client 内置了对应安装方式且插件来源匹配，页面才提供确认安装。请核对目标设备、程序版本及模型要求。检测有效期为三分钟，安装有效期为六分钟，关闭弹窗后仍会继续。
3. 创建时会预选 Client 和执行端。保存后选择「指派首张工单」。智能体默认不共享，派往项目需另行授权。项目使用权不含安装权限。

Workspace 默认安装并启用官方 Bamboo 插件。新配对的自动发现型 Workspace 设备运行 `connect` 时，若未发现可用的 Bamboo，会先尝试预装专用版本。单独运行 `setup` 仅登记设备。其余官方插件从「官方插件」按需选择。

| 插件 | 安装内容 | 本机授权 |
| --- | --- | --- |
| Bamboo | @bigduu/bamboo-agent 2027.1.1 的原生程序 | `bamboo init`，自定义端点需同时给出模型 ID |
| Codex | @openai/codex 与 @agentclientprotocol/codex-acp | `codex login` |
| Claude Code | Claude Code 与 @agentclientprotocol/claude-agent-acp | `claude auth login` |
| Qoder CLI | @qoder-ai/qodercli 和平台依赖 | `qodercli login` |
| ZCode | 从官方 4.2.4 发行包提取 CLI 0.18.4，另装[社区 ACP 桥](https://github.com/william0wang/zcode-acp) | `zcode login --no-browser` |
| Kimi Code | Kimi Code 2.12.0 独立程序 | `kimi login` |

**登录授权**　工作空间管理员只能为本人配对且已开启托管的工作空间 Client 发起授权。选择已安装的执行端，点击「开始授权」。Qoder CLI、ZCode 和 Kimi Code 在弹窗提供短时官方登录入口，Codex 和 Claude Code 由 Client 启动本机浏览器，需能使用该设备的图形桌面。每次请求最多 6 分钟。关闭弹窗可稍后查看，点击「取消授权」会中止本次请求。成功后自动检测，再选模型并创建智能体。Qoder 如已登录但无可用模型，请核对账号权限后重新检测。

授权链接仅临时保存在服务端内存，仅设备所有者可见。Client 使用独立目录完成登录并验证 ACP，授权撤销或超时后不采用本次账号。插件、Agent 和项目授权各自生效。更改账号不会将原生会话转给另一个账号。

**工作空间模型配置**　工作空间管理员通过 HTTPS 或本机回环地址打开「插件管理 → 模型配置 → 新建配置」。一个配置对应一组模型 ID、协议、端点与密钥。只有配置所有者可以管理它，项目成员通过已授权的智能体使用模型。

1. 填写名称和接口。Magpie 会让所选 Client 查询本机 `/v1/models`。可搜索完整模型 ID 或手填。启用鉴权时填写网关密钥并点「刷新模型」，无需提交上游账号或上游密钥。每次查询最多显示 64 个模型。
2. 勾选本人托管的在线 Client。浏览器为每台设备分别加密。为多台设备选择 Magpie 时，请确认各机提供相同的端口、模型路由和鉴权设置。保存后，服务器保留名称、协议、模型 ID、授权关系和每台设备的密文。私钥留在对应 Client 的专用目录。新设备无法使用此前为别的设备保存的密文。
3. 在配置详情为已安装的兼容执行端点击「启用」。插件需允许指定模型。执行端通过独立目录初始化 ACP，不提交推理请求。可直接点「新建智能体」，或在智能体编辑器选择同一配置。切换配置会生成新版本，需重新确认项目授权。旧会话不能跨账号或配置续接。
4. 移除配置前，先更换引用它的智能体绑定。可单独撤销一台设备的授权。在线 Client 下次空闲轮询时会清理对应的专用账号。离线设备的本机文件无法立即清除。

**设备默认账号**　「插件管理 → 接入 Client → 默认账号」仅控制此设备的未指定工作空间配置的智能体。Bamboo 通过 API 密钥或网关授权，当前托管版本没有单独的网页登录。

| 执行端 | 自定义端点和 Magpie 需要的接口 | 其他选项 |
| --- | --- | --- |
| Bamboo | OpenAI Chat Completions | OpenAI、Anthropic、Google Gemini 预设 |
| Kimi Code | OpenAI Chat Completions | Kimi 开放平台中国站预设 |
| Codex | OpenAI Responses | 厂商网页登录 |
| Claude Code | Anthropic Messages | 厂商网页登录 |
| ZCode | OpenAI Chat Completions | 填写密钥时需要确认允许社区桥读取专用配置 |

- **Magpie** 在所选 Client 上启动网关并开启对应接口。页面优先使用该设备公布的端口，缺省为 `http://127.0.0.1:3425/v1`，可修改端口。输入 Magpie 路由的模型 ID。网关开启鉴权时仅填写网关密钥，上游密钥留在 Magpie。
- **自定义端点** 使用 HTTPS 域名和配套的 API 密钥。免密本机服务使用 `http://127.0.0.1:端口/v1`。远程 Client 的回环地址指向执行机。
- **Qoder CLI** 的 [BYOK](https://docs.qoder.com/cli/custom-models) 由厂商账号和套餐决定，需在官方模型向导中配置。DubHive 仅支持此执行端的网页登录。

设备默认账号使用一次性加密传输，服务器只在内存中短暂转发密文。部分执行端使用仅本机用户可读写的明文配置文件。只向可信设备授权。ACP 检测成功不能保证模型可推理或有足够额度。

**手动设置**　未升级的 Client 可在执行机运行 `dubhive harnesses --login <插件 ID>`，独立配置加 `--profile` 和原配置名。完成后点「重新检测」。

托管安装支持 Linux x64、arm64 与 macOS arm64，除 Bamboo 外也支持 macOS x64。Codex、Claude Code、Qoder 和 ZCode 请准备 Node.js 24。ZCode 还需 macOS 的 unzip 或 Linux 的 tar 与 xz。ZCode 的社区桥使用 plan 模式，可读取专用 ZCode 账号配置。Official 只标记 DubHive 维护的插件，未替第三方程序背书。仅接入可信设备，程序仍有操作系统用户的权限。

另外支持自动安装 npm 社区插件 `dubhive-plugin-qwen-code@1.0.0` 对应的 [Qwen Code 0.36.1](../../plugins/qwen-code/README.md)。Client 使用固定的下载地址、包和文件校验值，在专用目录解包，不执行 npm 生命周期脚本。清单不能添加安装方式，也不能传入程序路径、参数或环境变量。手工导入相同清单不可启用自动安装。

## 手动安装与登记

1. Workspace 管理员打开「团队管理 → 插件管理」（`/?view=plugins`），从目录选择插件，或点击「安装插件」选择 `plugin.json` 或粘贴清单。新安装的插件初始停用，默认允许模型选择，关闭 MCP 和原生项目绑定。按需调整并启用。插件策略只能缩小设备提供的能力范围。
2. 设备所有者先在本机安装并核实 OpenCode。执行 `command -v opencode` 查找绝对路径，执行 `opencode acp --help` 确认支持 ACP。
3. 将下面的示例保存为本机的 `client.json`。替换程序路径，保持 `manifest` 与已安装的清单一致。仅在专用的 Client 配置中登记此插件。

```json
{
  "harness": {
    "manifest": {
      "apiVersion": 1,
      "id": "x-opencode",
      "name": "OpenCode",
      "version": "1.0.0",
      "description": "通过本机 OpenCode ACP 执行代码分析和开发任务。"
    },
    "command": "/opt/homebrew/bin/opencode",
    "args": ["acp", "--pure"]
  }
}
```

如果要同时使用自动发现的内置插件，将 `harness` 对象放入顶层 `plugins` 数组，删除 `harness` 字段。一个 Client 最多登记 32 个第三方插件。

4. 在 DubHive 生成新的设备配对码。使用页面给出的 Server 地址和连接参数，附加 `--config`。下面的命令使用独立配置并在前台运行，适合首次验证。请将变量替换为实际值，远程配对时保留页面提供的 `--pin`。

```sh
dubhive --profile opencode connect --server "$SERVER_URL" --code "$PAIR_CODE" \
  --workspace "$WORKSPACE_DIR" --config "$CLIENT_CONFIG" --foreground
```

5. 在另一终端运行 `dubhive --profile opencode status`，确认执行端就绪。新建智能体时选择对应运行时和 OpenCode，派发一张仅需阅读项目说明的工单，在工单详情核对执行结果。隔离会话需要在该环境中具备可用的模型访问权限，握手成功仅表明 ACP 已连接。

## 权限与排查

- 仅安装清单不会让 Server 在 Client 上运行程序。核对 Workspace 的启用状态以及 Client 登记的插件 ID、名称和插件版本。
- 项目使用智能体时仍需项目授权。原生项目需由执行端声明支持，再按[原生项目说明](../../docs/design/client.md#原生项目)单独授权。Workspace 会话不会继承项目绑定。
- 禁用或修改权限会让排队任务失效，并向已认领的任务请求停止。重新启用后请开启新会话。已经在第三方执行端产生的改动需要人工核对。
- 外部插件默认使用独立主目录和精简环境，仅继承路径、语言、时区等运行所需设置。请只登记可信程序。目录隔离不限制本机进程访问操作系统授予它的其他文件。
