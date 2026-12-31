# Dubhive · 枢巢

[简体中文](README.zh-CN.md) · [Local workflow](docs/local-workflow.md) · [Execution client](docs/execution-contract.md)

Dubhive coordinates projects on one machine. Create a workspace, connect an execution host, define a Bot and dispatch a ticket now or at a scheduled time. Review the actual delivery, request changes and compare attempts before accepting.

## Start a project

Use a recent stable Rust toolchain with Cargo, a C compiler for bundled SQLite, and Node.js 22.13+ on `PATH`. Run from a source checkout. The Rust server launches a separate Node client. Both use SQLite. The web interface is in Simplified Chinese.

```sh
cargo run --locked
```

Open [127.0.0.1:4317](http://127.0.0.1:4317/). Choose **新建项目**, then **连接**. The built-in **本地模拟执行** connection exercises the workflow without calling a model. To enable [Bamboo](https://github.com/bigduu/Bamboo-agent) and ACP, set the relevant variables before starting the server. Substitute your Bamboo port and the path to your own [local configuration](docs/connections.example.json). Either connection type can be used alone.

```sh
export DUBHIVE_BAMBOO_URL=http://127.0.0.1:9562
export DUBHIVE_ACP_CONFIG="$HOME/.dubhive/connections.json"
cargo run --locked
```

1. Create a **Bot** bound to a connected host and describe its job. Add project notes in **知识库**.
2. On **看板**, create a goal and a ticket with acceptance criteria. Put any input files in the displayed workspace.
3. Open the ticket, select a Bot and any notes to attach. Dispatch immediately or book a time. Pending bookings can be cancelled in **调度**.
4. Review the delivered text and run evidence. Choose **退回返工** with feedback for another attempt, or **验收通过** for the version you reviewed.

**Trusted single-user machine only.** The service listens on IPv4 loopback without authentication. Do not proxy it. Real agents can use local permissions, modify files, send data to model providers and incur costs. A workspace is a working directory, not OS isolation. Use only trusted agents, inputs and projects.

## Ownership and storage

| Component | Responsibilities |
| --- | --- |
| Rust server | Project data, goals, tickets, Bot definitions, knowledge snapshots, scheduling, dispatch history and acceptance |
| Local client | Trusted connections, ACP processes, Bamboo HTTP requests and durable execution bindings |
| Execution host | Planning, skills, memory, local agent teams, permissions and execution |

`DUBHIVE_PORT` defaults to `4317`. `DUBHIVE_HOME` defaults to `~/.dubhive/projects-local`. Back up the whole directory while stopped and restore it at the original path. The previous standalone board remains available via `npm start` with separate storage. No existing board, Bamboo project or approval is imported. Remote clients, multiple users and recurring schedules are outside this version.

## Verification

```sh
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked
npm test
npm run test:integration
npm ci
npx playwright install --only-shell chromium
npm run test:browser
```

The automated tests use local fixtures. For a live smoke test, follow [the sample workflow](docs/local-workflow.md#live-smoke-test).
