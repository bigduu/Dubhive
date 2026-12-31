# Local projects

Start with `cargo run --locked`. The browser uses a private API on loopback. The Rust server owns project state in `$DUBHIVE_HOME/platform.sqlite` and creates `projects/<uuid>/project.json` and an empty `projects/<uuid>/workspace/`. Renaming a project preserves the workspace. Files already on the machine stay where they are. The client has its own [execution journal](execution-contract.md).

## Commands

Send JSON with a fresh `operationId` for each action. Retrying the same path and payload with that ID replays the original receipt within the project. Conflicting reuse returns HTTP 409. Reload the board to see current state. The only principal is the local user.

Use `GET /api/board` for the initial project list and `GET /api/board?project=<id>` for a selected project. Create a project with `POST /api/projects` and `name`. The remaining commands are POST paths relative to `/api/projects/<id>/`.

| Path | Fields in addition to operationId |
| --- | --- |
| `rename` | `name` |
| `connections` | `connectionId` from `availableConnections`. Poll the board for the result |
| `bots` | `name`, `instructions`, connected `connectionId` |
| `knowledge` | `title`, `content`, existing `id` when editing |
| `goals` | `title` |
| `tickets` | `goalId`, `title`, optional `description`, `acceptance` |
| `tickets/<ticket>/dispatch` | Ticket `version`, `botId`, array `knowledgeIds` |
| `tickets/<ticket>/schedule` | Same fields as dispatch plus future RFC 3339 `runAt` with offset |
| `schedules/<schedule>/cancel` | No extra fields. Only pending reservations can be cancelled |
| `tickets/<ticket>/review` | Viewed ticket `version`, `decision` of `accept` or `rework`, `note` required for rework |

A ticket has at most one pending reservation. Each project allows one queued or running assignment at a time. A busy workspace returns HTTP 423 for immediate dispatch. Scheduled work waits while the project is busy or the selected connection is pending or offline. A missed date is checked on restart. Dispatch and the reservation transition commit together. Accepted tickets and prior deliveries remain available.

Bot instructions and selected knowledge are frozen at booking or immediate dispatch. Up to eight entries and 24,000 serialized bytes can be selected. Rework starts a new generation with the most recent feedback. It attaches the prior delivery if it fits within 16,000 UTF-8 bytes, even if the reviewer switches Bots. Review the disclosure before sending work to a different provider. The board shows the active workspace and sender. Human acceptance binds to a single delivered version. A stale tab cannot accept a newer result.

## Live smoke test

Use a new project and trusted execution host. Connect Bamboo, define a Bot instructed to use read-only tools and save the following as `deliveries.csv` in the displayed workspace.

```csv
batch,accepted,rework
L24,13,3
N81,11,8
P53,19,2
K60,7,4
T49,16,1
```

Add a note defining the rework rate as total rework divided by all items, rounded to two decimal places. Include a unique report label in the note. Schedule a ticket to calculate totals, identify the highest rework batch and return the label. Select that note only. Verify that dispatch waits until the chosen time and the result includes 66 accepted, 18 rework, N81 with 8, 21.43% and the label. Return it for a one-line revision, then compare both attempts and accept the second. Check the assignment IDs, run IDs and review history after a reload. A real run may consume provider credits.

## Standalone board compatibility

`npm start` keeps the earlier standalone Node board and its unscoped `/api/goals`, `/api/tickets`, `/api/tickets/<ticket>/dispatch` and `/api/tickets/<ticket>/review` endpoints. Dispatch uses `hostId` and the viewed `version`. With no host configured, data defaults to `~/.dubhive/local-demo`. Set **both** `DUBHIVE_BAMBOO_URL` and `DUBHIVE_BAMBOO_WORKSPACE` for real runs in a designated absolute directory. That board defaults to `~/.dubhive/local-bamboo`. Override the standalone storage with `DUBHIVE_DATA_DIR`. Keep the original directory and host binding together. Choose a different `DUBHIVE_PORT` when running both services.
