# Execution client

The Rust server starts `node src/client.mjs` from the build checkout. Keep the checkout in place. A private, bidirectional JSON-lines pipe connects them. The browser only chooses from registered connection IDs. Neither the HTTP API nor the pipe accepts executable paths, arguments, host URLs or arbitrary working directories from a project.

```text
Browser  ── loopback HTTP ──> Rust Server  <── private stdio ──>  Node Client
                              platform.sqlite                    client/client.sqlite
                                                                      ├── Bamboo HTTP
                                                                      ├── ACP stdio
                                                                      └── local fixture
```

## Connection setup

Set `DUBHIVE_BAMBOO_URL` to a loopback URL such as `http://127.0.0.1:9562`. The native adapter checks bootstrap and exact output support. Use a host with the compatible local API already available. Dubhive does not read Bamboo's database or handle provider login.

For ACP, copy [the example](connections.example.json) to a private file outside the workspace. Set `DUBHIVE_ACP_CONFIG` to its absolute path. Remove unused entries and replace placeholders with absolute paths to trusted executables. The JSON array contains `id`, `name`, `command` and optional fixed `args`. Use lowercase IDs, up to 48 characters, starting with a letter. The client runs commands without a shell and never installs packages. Restart the service after changing registrations. Use a new ID when replacing a bound endpoint or its parameters.

| Agent | Local entry point | Verification during development |
| --- | --- | --- |
| Bamboo | Native loopback API | Real dispatch, rework and acceptance |
| Bamboo ACP | `bamboo acp --permission-mode default --timeout 180` | Initialization |
| Codex | `codex-acp` from `@agentclientprotocol/codex-acp` | Real dispatch and acceptance |
| Claude Code | `claude-agent-acp` from `@agentclientprotocol/claude-agent-acp` | Initialization |
| Kimi Code | `kimi acp` | Initialization |
| Qoder | [Qoder ACP](https://docs.qoder.com/cli/acp) | Example only, untested |
| ZCode | Supply a trusted, compatible ACP v1 stdio adapter | Placeholder only, untested |

Use the agent's own login and permission settings. The client stores connection settings and task data on disk. Keep secrets out of configuration arguments, Bot instructions, notes and tickets. Local agents inherit the client environment. An agent can have its own filesystem, terminal, network and model permissions independent of ACP capabilities.

## Local protocol

- `catalog` returns the journal identity and public connection names, IDs and kinds. The platform pins the identity. An empty replacement database cannot silently take over queued work.
- `connect` verifies a project and registered connection. Project workspaces are derived from a UUID under the canonical data root. The server verifies the stored directory and project marker on startup. The client checks the canonical working directory at use time. Configured connections are checked again on restart. Removed connections turn offline and require manual reconnection.
- `sync` sends one persisted assignment and generation to its project client. The client journals the request before execution. Replaying a known ID checks the project, payload and binding. A pending response lets the server continue servicing other projects. The client reports either an execution binding, a complete result, a preflight failure or an unresolved warning. Only the server can move a matching execution to review.

## Bamboo

Each attempt gets a new root session in the project workspace with normal permissions. The client records the create key, session identity and creation time before sending a single chat turn. It verifies the activation receipt against the input message ID, ingress sequence, session creation time and run ID. A missing create response is reconciled through the create-operation lookup. An ambiguous chat response is never replayed.

Collection requires the original run, complete committed visible output, an idle terminal session with no unresolved questions or running children, and matching input evidence. Older hosts without the suspension flag also require the same final answer message ID in committed history. Only visible output from the bound run is collected. Resolve approvals in Bamboo.

## ACP

Connection checks perform [ACP v1 initialization](https://agentclientprotocol.com/protocol/v1/initialization) only. A dispatched task starts a fresh process, opens a session with the project workspace, persists the binding and sends a single [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn). Only user-visible text chunks from that session followed by `end_turn` qualify for review. Thoughts, tool events and stderr are excluded. The client offers no terminal or file capabilities and cancels permission requests. It attempts cancellation and process cleanup on shutdown.

A definite failure before the prompt, such as login rejection during session creation, records a failed attempt and releases the ticket for manual retry. Once a prompt may have reached an agent, loss of contact or an ambiguous result keeps the project occupied. Inspect the original session and local state. This version has no automatic replay or forced unlock for uncertain work.

## Recovery boundary

Stop the server before a backup and restore the complete `DUBHIVE_HOME` tree at its original location. Identity checks cannot detect a partial rollback to an older copy of the same journal. Project directories and the two databases belong together. There is no remote enrollment, multi-user authentication, automatic migration, distributed lease or general cancellation of already dispatched work.
