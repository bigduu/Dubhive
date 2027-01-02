# DubHive Agent 插件 SDK

使用这个 SDK 可以将提供 ACP 标准输入输出接口的 Agent 接入 DubHive。开发者发布公开的 JSON 清单，Workspace 管理员安装并启用插件。执行程序和启动参数由设备所有者在 Client 上配置。Server 和浏览器只处理数据。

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

## 安装与登记

1. Workspace 管理员打开「团队管理 → 插件管理」（`/?view=plugins`），点击「安装插件」，选择 `plugin.json` 或粘贴清单。第三方插件初始停用，默认允许模型选择，关闭 MCP 和原生项目绑定。按需调整并启用。插件策略只能缩小设备提供的能力范围。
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
