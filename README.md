# Dubhive · 枢巢

[简体中文](README.zh-CN.md) · [Execution contract](docs/execution-contract.md)

Dubhive is a project coordination platform for autonomous agent teams. It will turn goals into work, dispatch assignments to authorized execution hosts and collect evidence for acceptance.

**Status** — Design stage. This repository defines the initial boundary and the proposed host contract. There is no installable service yet.

## Who owns what?

| Component | Responsibility |
| --- | --- |
| Dubhive | Project goals, tickets, dependencies, boards, scheduling across hosts, delivery review and rework |
| Execution host | Workspace access, local permissions, skills, memory, planning, agent teams, recovery and execution evidence |
| Client | Conversation, progress and local approvals, with an optional entry point for project management |

[Bamboo](https://github.com/bigduu/Bamboo-agent) is the first planned execution host. Local tasks must work when Dubhive is absent. Other hosts can implement the same contract. Each side owns its storage.

## First integration milestone

1. Dispatch one ticket to a single host and reconcile a lost acknowledgement.
2. Review the evidence, request a revision, then accept a specific delivery.
3. Add a second host and verify that a disconnection cannot authorize overlapping writes.

See the [proposed contract and acceptance scenarios](docs/execution-contract.md). Existing projects and pending approvals stay with their original hosts until an explicit migration.
