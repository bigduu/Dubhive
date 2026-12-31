# Dubhive · 枢巢

[简体中文](README.zh-CN.md) · [Product design · 中文](docs/design/README.md) · [Execution contract](docs/execution-contract.md)

Dubhive is a project coordination platform for autonomous agent teams. The first local board lets you define goals, dispatch tickets to one simulated host, compare deliveries and record a review.

The [Bun and JavaScript design](docs/design/development.md) covers the next server and standalone CLI. The commands below run the existing demo.

## Run the local board

Use Node.js 22.13 or later with built-in SQLite. There are no runtime packages to install.

```sh
npm start
```

Open [127.0.0.1:4317](http://127.0.0.1:4317/). The UI is in Simplified Chinese. Create a goal and a ticket with acceptance criteria. Open the ticket and choose **派工**. The host returns a simulated result after about four seconds. Enter a reason and choose **退回返工**, then **重新派工**. Compare both versions and choose **验收通过** to finish.

**Local demo only.** This single-user service listens on IPv4 loopback without authentication. Keep it private to a trusted machine. The demo host records requests and simulates completion. It cannot run commands, verify acceptance criteria, read Bamboo data or modify a workspace.

Set `DUBHIVE_PORT` to change the port and `DUBHIVE_DATA_DIR` to change the data directory (default `~/.dubhive/local-demo`). Use a fresh directory for an empty board. Restart with the same directory to reconcile pending work. Keep the board and host databases together.

## Ownership

| Component | Responsibility |
| --- | --- |
| Dubhive | Goals, tickets, the board, dispatch, acceptance and rework |
| Execution host | Workspace access, permissions, skills, memory, planning, local agent teams, recovery and execution evidence |
| Client | Conversation, progress and local approvals, with an optional entry point for project management |

[Bamboo](https://github.com/bigduu/Bamboo-agent) is the first planned real host. It must be able to work independently. Existing projects and approvals stay on their original hosts. Multi-host scheduling, live migration and remote access remain future work.

## Verification

Run `npm test` for the store, host, reconciliation and HTTP tests. To exercise the full workflow with two browser tabs and a mobile viewport, install the development dependencies and Chromium.

```sh
npm ci
npx playwright install --only-shell chromium
npm run test:browser
```

See [the local workflow](docs/local-workflow.md) and [the proposed host contract](docs/execution-contract.md).
