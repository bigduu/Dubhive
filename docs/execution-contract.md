# Execution contract proposal

This document describes the first interoperability milestone. Field names are illustrative. No transport or stable API has been chosen.

## Identities and ownership

Dubhive owns tickets and assignments. Each assignment names a host, a principal, an assignment ID, a generation and an immutable request. A ticket may have several assignments. Rework creates a new assignment and retains the prior result.

The host maps an accepted assignment to a single logical execution. That execution may span several runs. An execution created locally can exist without an assignment. The host resolves workspace references under its own access policy and limits delegated permissions to the intersection of the request and local grants.

## Operations

| Operation | Request and expected behavior |
| --- | --- |
| Submit | Include goal, constraints, input revision, authorized workspace reference and acceptance criteria. Persist the binding before acknowledging. Replaying the same principal and assignment ID with the same request returns the original execution. A changed request conflicts. |
| Inspect | Look up by original assignment or execution ID. Return generation, state, current run, wait reason and last event sequence. Represent missing information explicitly. |
| Subscribe | Resume after a per-execution sequence. Ignore duplicate events. Fetch a snapshot on gaps before applying more events. |
| Decide | Bind the actor, operation ID, request ID, version and action digest to the current generation. Reject stale or changed requests. Track the decision receipt separately from the outcome of the action. |
| Cancel | Bind an operation ID to an execution and expected generation. Return a receipt, then report stopping until actual termination is confirmed. |
| Collect | Check access at read time. Return a versioned result with artifact references, checks, usage, outstanding actions and evidence of termination. |

## Acceptance scenarios

- **Lost reply.** The host starts execution E1 for A1 and the response is lost. Repeating A1 returns E1 even after restart. Changing the input revision on A1 returns a conflict.
- **Approval pending.** A host waiting for a local decision remains occupied. A stale decision after a revision is rejected. A decision receipt alone cannot close the ticket.
- **Rework.** E1 finishes but verification fails. Retain E1, create A2 and review the exact result of E2. Only a recorded acceptance on that revision closes the ticket.
- **Disconnection.** A host disappears while writing. Keep the resource reserved until shutdown and side effects are reconciled or the resource itself can enforce revocation. A timeout or a newer database generation alone cannot transfer write access.
- **Standalone use.** With no platform configured, the host can run a task, choose skills, consult memory and coordinate local agents without a ticket or a network call to Dubhive.

No prototype should open a host's live database or copy local credentials, skill contents or conversation history into the platform.
