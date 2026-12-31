# Local board and simulated execution

The browser talks exclusively to Dubhive on loopback. The following API is private to this build. The [host contract](execution-contract.md) remains a proposal for a future adapter.

## Commands

Send JSON with a fresh `operationId` for each user action. Retry an uncertain response with the original operation ID and fields. The service replays the original receipt. Refresh the board to learn the current state. Using the same key for another action or payload returns HTTP 409. The only principal in this demo is the local user.

| Method and path | Additional fields | Response |
| --- | --- | --- |
| GET /api/board | None | Goals, tickets, assignments and events in creation order |
| POST /api/goals | `title` | Goal |
| POST /api/tickets | `goalId`, `title`, optional `description`, `acceptance` | Ticket at version 1 |
| POST /api/tickets/{id}/dispatch | Current `version`, `hostId` set to `demo` | Queued assignment |
| POST /api/tickets/{id}/review | Viewed `version`, `decision` of `accept` or `rework`, `note` required for rework | Updated ticket |

Each ticket has at most one active assignment. Every transition advances its version. While awaiting review, that version identifies exactly one immutable delivery. The UI pins the version the reviewer saw. A conflicting decision requires reopening the ticket. There is no browser endpoint to publish execution results.

## One dispatch, two durable records

1. The board commits the assignment, generation, event, command receipt and request snapshot together in `board.sqlite`. The snapshot includes the goal, task, criteria, version and prior feedback. A queued assignment doubles as the durable dispatch queue.
2. The demo host commits its own binding in `demo-host.sqlite` before replying. Replaying a queued assignment after restart or a lost reply resolves to the same execution. Changed input under that binding conflicts.
3. Once the board records the execution ID, it only inspects that binding. A missing or mismatched observation leaves the assignment active. Other tickets continue. A completed delivery requires a matching execution, generation, revision and termination evidence.
4. The ticket moves to review. Acceptance closes it. Rework preserves the earlier delivery and returns it to the backlog. Only a new dispatch creates the next generation.

The reconciliation loop runs at startup and after dispatch. It sleeps when no queued or running assignments remain. Both components run in one process with separate SQLite files. Restore them together while stopped. An independent restore of the host file could discard bindings.

## Limits

The demo host has no workspace or real side effects. Its result only demonstrates delivery mechanics. This implementation does not grant write authority, schedule across machines, approve tools, cancel runs, stream resumable host events, import projects or establish the safety of a real host integration. Before real delegation, verify the remaining [acceptance scenarios](execution-contract.md) against the owning execution host.
