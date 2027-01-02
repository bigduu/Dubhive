# Dubhive · 枢巢

[简体中文](README.zh-CN.md)

Use Dubhive to manage private projects, goals and tickets in the browser. Connect clients through the Dubhive CLI, assign development, Review and QA to agents on different machines, then inspect and accept the delivery on one ticket.

## Start the project center

Use Bun 1.3.14 or later. Run these commands from the repository root. Install the locked dependencies before starting the server. The independent [management CLI and channel guide](docs/project-tools.zh-CN.md) covers ticket access, MCP, Git publication and message intake.

```sh
NO_PROXY="${NO_PROXY:-${no_proxy:-}},registry.npmmirror.com,cdn.npmmirror.com" bun install --frozen-lockfile --ignore-scripts
bun run build:cli
bun run build:manage
bun run start
```

The command exempts the two mirror hosts from the proxy for this install only. On macOS and Linux, `node scripts/install-bun.mjs` uses Node.js 24 to install a digest-checked Bun 1.3.14 into `dist/bun`. Add it with `export PATH="$PWD/dist:$PATH"`. Project dependency installation uses npmmirror and the frozen Bun lock. To override it, pass `--registry https://registry.npmjs.org` to `bun install`. The bootstrap script and Client separately prefer npmmirror for pinned npm archives, with origin fallback on network errors or missing releases. Set `DUBHIVE_NPM_MIRROR=only` to require the mirror, or `off` for the origin. Neither setting disables integrity checks.

The build produces `dist/dubhive` for the current platform and enables the browser download. Skip the build if you only need project management. The compiled CLI runs without a separate Bun installation.

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). On first launch, create the workspace owner with a password of 8 to 128 characters. One server data directory holds one space. Keep the server running.

No project is required to create a ticket, start a private conversation or write a document. Choose **新建项目** to create a private project. Add an overview, priority, and dates. You start as the project lead and can change the lead later in **概览**.

Expand a project in the sidebar to see its tickets. **全部工单** lists workspace tickets and tickets from projects you can access. Use **无项目** to view and create unfiled tickets. Search by project, ticket number, title, description, criteria, comment, assignee, agent or document title. Results follow current permissions. A comment match opens that activity directly. The **待我验收** inbox lists deliveries you can review. You can switch between light and dark themes.

Each workspace has one ticket sequence. A ticket's number and `?view=ticket&ticket=<uuid>` link stay the same when its project changes. The link checks current access before showing the ticket. In **Triage**, creating a ticket uses the selected project, or **无项目** when browsing all projects.

Use the project field in ticket details to move a backlog ticket. A project manager can move it out of a project. For **无项目**, its creator, assignee or a workspace admin can move it. The destination requires dispatch permission. Comments, attachments, dependencies, pending waits, active routing and execution history block moves. Moving retains the description, criteria, labels, priority and dates, clears the assignment and project-specific fields, and cancels pending routing. Start Triage again explicitly in the new context.

## Workspace and project boundaries

- **工作空间成员** shares a saved filter. Each member sees only their accessible rows, including unfiled tickets. Choose **共同项目成员** for a fixed set of projects where every recipient must have access to all of them. Names, search words and filter values are shared, so review them before publishing.
- In **全部工单 → 显示设置 → 工单目录**, administrators define reusable fields, labels and manual states. Each project can opt into them and choose a default manual state. Running and review states still require a real transition.
- In **新建工单**, choose the initial state and paste screenshots or attach up to four files totaling 1 MiB. A destination change requires renewed attachment confirmation. Attachments and ticket creation commit together. For requests that may need to move, confirm the destination before adding files.
- Workspace Triage may suggest a project you can dispatch into. Review the project, labels and priority before moving. Opt in to fresh analysis under the destination rules to allow dispatch. Cross-project blockers require dispatch access on both sides. Readers without access to a prerequisite see only a blocking indicator. Parent and child tickets stay in the same context.
- **智能体小队** stores a reusable workspace roster. A project run resolves each member against the project's own grants. Unfiled squads support text agents. **自动化** lists authorized rules and execution history across contexts. Workspace administrators may create unfiled schedules and webhooks. **已预约** lists one-time assignments. Repository and ticket-wait rules still use project settings.

## Workspace resources

Open **团队 · 智能体** even in an empty workspace. Pair a runtime, create Skills and agents, and choose the MCP tools registered on that runtime. The owner can authorize a resource for projects they manage. Project creation shortcuts create a workspace resource and grant it to the current project in the same transaction.

A grant does not give anyone project access. Calling an agent in a project requires project dispatch permission and membership in its invocation policy. A private agent is owner-only. The resource owner or target manager can revoke the project grant. Members can see shared agents they can invoke in the workspace directory without seeing private configuration. Toggling workspace sharing preserves explicit project grants. Changing the agent recipe or invocation policy withdraws them. A change to a Skill leaves previously approved versions pinned. A runtime grant gives no local tools. Grant each local Skill or MCP group after the runtime, or authorize a configured agent with its own scoped dependencies.

The MVP initializes the current SQLite schema directly. There is no automatic import or conversion of earlier development schemas.

A resource owner can grant a member permission to use a runtime, Skill or MCP capability in their own private agent. Local capabilities require a corresponding runtime grant. The member cannot edit the resource or share it onward. Revoking permission invalidates the binding.

## Workspace shortcuts

- **个人对话** opens your private history. Use your own agent or one whose owner explicitly permits personal chat and whose invocation policy includes you. Chat consent and ticket dispatch are independent. Revocation prevents resuming the old thread. Selecting an authorized project starts a separate conversation with its own native session and directory. Other members cannot read the chat. Turning a reply into a ticket shares only the fields you confirm.
- **知识库** lets you share documents with all active workspace members, keep them private or restrict them to a project. Workspace documents can be edited by their creator or a workspace administrator. Project documents follow project permissions. Confirm publication of a private draft to create a separate workspace copy of the current revision. History, comments and subsequent edits stay private. Document directories return metadata. Opening an entry loads its contents after checking access.

- **新建工单** defaults to **无项目** from the workspace and to the current project from a project page. All active workspace members except guests can see, edit, assign, submit and review workspace tickets. You can dispatch to your own agent or an agent shared with you, or select a workspace workflow. Only the initiating dispatcher can resume a workspace ticket session. Private chats never become ticket history. Switching the destination keeps text, dates, labels and priority and clears the assignee, dispatch confirmation and project-specific fields.

## Coordinate human work and agent execution

- Type a description and click **创建工单** or press ⌘ / Ctrl + Enter. An explicit title takes precedence and a title alone is also enough. For description-only tickets, the server keeps the description and derives a title locally. It takes a short single line as supplied, otherwise the first sentence of the first line or a 60-code-point prefix. Edits never regenerate titles.
- Leave the assignee blank or select a member, agent or workflow. To dispatch immediately, supply acceptance criteria, inspect the agent or workflow and confirm **创建并派工**. This skips Triage. The server validates the target revision, intake and dependencies and commits creation and dispatch in one transaction.
- While a ticket is in a planning column, change its goal, assignee, priority, deadline, dependencies and acceptance criteria. **我的工作** lists unfinished tickets assigned to you, earliest deadlines first. Date labels follow the browser's local calendar.
- Leave the assignee blank to send a ticket to **待分配 · Triage**. The inbox groups unassigned workspace work and tickets from projects where you can dispatch. Use J and K to move between tickets and Enter to open one.
- Use **指派给我** to claim work or **分配** to choose a member, agent or workflow. **留在待办** clears the inbox entry while keeping the ticket unassigned in its existing board column. Reopen it with **送回待分配** in ticket details. Removing an assignee, cancelling a dispatch or returning a delivery for changes puts unassigned work back in the inbox.
- Select an assignee from project dispatchers or administrators. Assignment grants no additional permissions. If a person loses their last dispatch grant, open tickets return to unassigned. Members with dispatch or review access can comment.
- Add acceptance criteria and wait for all prerequisite tickets to be accepted. Dependencies stay in one project and cannot form cycles. The server enforces both checks on human submission and agent dispatch. Prerequisite deliveries and comments stay in the project and are not attached to prompts.
- To work offline from agents, use **提交人工交付** on a ticket assigned to you or unassigned. Submit the result and an optional source. Review it in **待我验收**. Returning it for changes reopens editing. Earlier evidence and the requirements for each round remain available.
- For a separate reviewer, use an execution account with dispatch access and a second account with review access. An administrator can hold both roles. After a change to the goal, title, description or criteria, start a fresh dispatch so the agent receives the revised brief.

## Private project chat and agent access

Open **对话** in a project or **发起对话** on an agent. Each member can select a preferred agent per project, search conversation titles and agent names, pin, archive and restore chats. Chat requires dispatch permission and a session-capable Client on a non-Git device. Ticket jobs take priority over queued chats.

Messages, replies and tool activity are private to the initiating account in DubHive. The selected device receives the prompt and has access to configured Skills and MCP tools. Account isolation does not isolate the device filesystem. **项目巡检** includes the numbers, titles, states and due dates of up to 50 recently updated open tickets. Follow-ups require the original native session. To share a reply, choose **转为工单**, review the three public fields and confirm. Each reply can create one project ticket, subject to normal Triage settings.

Resource owners can restrict invocation to an agent's owner or selected dispatchers. Existing agents default to project dispatchers. Ownership never grants project permissions. Checks cover chat, direct assignment, every workflow step, Triage and continuation. Shared ticket history retains project visibility.

## Workspace workflows and Triage

Use **工作流** in the sidebar to manage reusable text workflows. Workspace administrators can choose a default, add human steps and route failures back to an earlier step. Owners opt agents into **允许工作空间派工** in the agent editor. Invocation restrictions still apply. Git checkouts, repository access and CI require a project.

A project follows the workspace default when every step has a current project grant and each named reviewer has review access. Project managers can choose a different default or restore inheritance. Granting a project access does not enable workspace sharing, and sharing an agent does not grant a project access.

Open **待分配 · Triage** as a workspace administrator to configure the workspace rule. Routing starts off. Project managers can override the rule, turn it off or follow the workspace again. Missing permissions or an unavailable target leave the ticket for manual triage. Select a classifier bound to a non-Git device, describe the routing rules and allow up to 32 targets. Add a short specialty for each project dispatcher, direct text agent or bound workflow. Project rules also support Git workflows. The classifier itself cannot be a target or participate in a target workflow.

Optionally add up to 32 allowed labels (24 characters each) in **可用标签** and enable **评估优先级**. Both features start disabled. The classifier sees the label catalog. Existing ticket labels stay private and are preserved. The assistant can add labels up to the 12-label ticket limit and fill an unset priority. For example, allow “Client” and “Bug” and ask the assistant to tag client crashes with both labels, mark them high priority and select the engineering workflow. Use suggestion mode to review each decision.

- **仅建议** shows the proposed classification, destination and rationale. Dispatchers can deselect additions or adjust the suggested priority before approving. **只采用分类** saves the classification and keeps the ticket unassigned.
- **自动执行** assigns a person or queues an agent or workflow after the normal dispatch checks. If no destination fits, valid classification changes can still be saved for manual assignment. A person still reviews the final delivery.
- **关闭** leaves assignment to the team and clears the configured rules and choices.

Only new tickets without an owner trigger analysis. Existing or returned tickets can be analyzed explicitly. A single-use ACP turn receives the title, description, acceptance criteria, priority, classifier instructions, project rules, allowed labels and labeled candidates. Analysis may incur model costs. It receives no attached Skills, MCP, knowledge or earlier deliveries. The server resolves one candidate alias or hands the ticket back to a person. It rechecks access, bindings and revisions before applying a result.

Use **人工接管** in the inbox or ticket, or assign, defer, deliver or dispatch manually. A takeover invalidates late results and requests a stop from a connected, compatible Client. Use normal execution controls for already dispatched work. Changes to the ticket or routing policy invalidate pending proposals. Missing acceptance criteria, unmet prerequisites and paused intake prevent automatic execution. Confirm an eligible suggestion or request a fresh analysis after editing. Analyses expire 30 minutes after enqueue. A failed or inconclusive analysis leaves the ticket available for manual assignment.

## Project automation and ticket waits

Under **自动化**, managers can create schedule or Webhook rules using a fixed ticket template and a versioned agent or workflow. The first run uses browser local time. Intervals are fixed at 1, 24 or 168 hours, so the local hour can change across DST boundaries. After downtime, only the latest due occurrence runs. Paused intervals and deliveries are skipped. Already dispatched work is managed separately. Each rule shows its last 20 results with links to tickets.

Dispatchers can set one wait on an existing ticket. A backlog item dispatches once, while an eligible delivery continues its original session with the configured instruction. Wait for all direct children to be accepted, a new comment from a chosen member (optionally a direct reply), or a successful CI callback for the current Git revision. New children join the wait. Removal, timeout, lost authority, ticket revision changes and CI failure require human attention by default. Manual approval gates remain in force.

Select CI auto-repair (`ciMode: "repair"`) to resume the original developer on failure using the dispatcher's fixed instruction. Repaired deliveries keep the same hook and bind to the new commit after downstream checks. Up to two returns share the workflow rework budget. Success releases the manual acceptance gate without another dispatch. [Configure signed GitHub Actions callbacks](docs/github-actions.md).

POST JSON to the generated Web or Team HTTPS endpoint `/api/hooks/<rule-id>` with `Authorization: Bearer <token>`. Store the token when shown. Rotating it invalidates the previous one. Ordinary triggers take only `{"eventId":"build-275"}`. CI callbacks require `{"eventId":"build-275-final","sha":"<full commit SHA>","status":"success"}`. Send a different event ID per transition (pending, success, failure) and reuse it on retries. Duplicates return the original result with `duplicate: true`. The Client-only port does not expose hooks. One-off scheduling stays in the dispatch form.

## Control execution

Use **暂停接单** on the project board to suspend new device claims across that project. Active work can still report. Scheduled and queued jobs keep their start deadlines. Use **恢复接单** to release eligible work. The project status field is independent.

Open **待核对** to inspect an offline run, an unknown outcome or a pending stop. **请求停止执行** asks an updated Client to interrupt the current step. **停止后续交接** only stops subsequent workflow steps. Completed side effects remain. A completion arriving before cancellation is sent for human review. Upgrade and restart older Clients to support interruption.

If the Client cannot confirm, a project administrator can check the original process, checkout and Git receipts, then record the reason in **核对并结束本轮**. This releases the queue and returns the ticket to planning. Late receipts are recorded separately. Redispatch requires a new decision.

## Project workflow and board

- In **全部项目**, switch between list, board, swimlanes and timeline. Group board columns by status, priority or lead. Managers can update individual fields on a card, including its target date, or drag between columns. Project swimlanes at `/?layout=swimlane` use status columns and lead or priority rows. Move along one axis at a time.
- Choose **工单泳道** from the project board menu or visit `/?project=<id>&view=board&layout=swimlane`. Visible board columns align across collapsible rows grouped by assignee, agent, priority or goal. Column moves keep board dispatch and review checks. Confirm row changes for editable backlog tickets within the same column. Assigning a different agent requires dispatch.

- Open **项目属性 → 工作流** on the overview or **… → 工作流** in the project header. Each row explains who handles a stage. In ticket properties, click the workflow name to see the current stage. Click a column in the overview progress section to filter tickets. Switch between board and list in **工单看板**.
- Project administrators can rename, hide, and reorder columns under **工作流 → 自定义列**. They can also add and remove manual columns for that project. Removal uses **待办** when visible, then the first visible manual column. With every manual column hidden, tickets remain accessible in **待办** through the list. Built-in columns cannot be deleted. The list includes hidden columns.
- **待规划** is the backlog. **待办** is the default for new tickets. Dispatchers can sort in a column and move tickets between these columns, **已阻塞**, and custom columns. Use the move handle for keyboard access. A drop on **待执行** or **进行中** requires agent selection and confirmation. Only the device can start execution.
- Drag scheduled or queued tickets back to a manual column to confirm cancellation. Reviewers can drag a delivery from **待验收** to **已验收** to confirm acceptance, or back to a manual column to request rework with a reason.
- Set **进入时交给** on a custom column to the project lead, a member, an agent or a workflow. Moving from another manual column previews the assignment or dispatch for confirmation. Cancelling and sorting within a column never dispatch. New tickets can override the preselection. Rebind after agent or workflow revisions change.
- Click a ticket to open its permanent page. Shift-click previews it on the right. Cmd/Ctrl-click opens a new tab. During execution, the project event stream updates elapsed time, tool activity, and partial response text. The page continues polling during a disconnect.

### Run a sequence of agents

1. Open **… → 工作流 → 工作流库** or use the board menu. Project administrators can start from a blank workflow or copy a Git delivery, text delivery, content, or community template. Order one to eight steps, choose a bound project agent for each, and add instructions. An agent can serve more than one step.
2. Optionally choose a default. On the ticket, check the agents, devices, Skills, MCP connections, and attachments before dispatching or scheduling. The default only preselects the form. Dispatchers can still explicitly select one agent.
3. In the delivery preset, development hands off to Review, then QA, then a human reviewer. Expand earlier steps on the ticket to read the evidence. Each agent receives the selected project context and all prior text deliveries from this run. Git steps also share the exact commit and check results.
4. Set the failure route to a human or a specific earlier step. The exact first line `DUBHIVE_REWORK` requests a return. A nonzero test exit always fails the step. Git steps can return only to an earlier writer. The run shares a budget of one to five automatic returns, default two. Existing workflows without a failure target still pause for a human.
5. Editing the definition does not change the steps or input snapshot of an authorized run. Disabling the workflow clears its default selection, cancels unstarted work, and stops future handoffs. Reconfirm agent bindings after agent revisions change.
6. A space administrator who also manages the project may review and publish generic workspace templates. Other projects can see the names and instructions. Remove private information before publishing. Bindings are excluded. Copies are independent of template updates.

Link to the library with `/?project=<project-id>&view=workflows`. Dispatch takes either `workflowId` and `workflowRevision`, or `botId` and `botRevision`. Recording a delivery and enqueuing the next step share one SQLite transaction. Replaying the same receipt never enqueues another copy.

Automatic returns preserve the latest write and include earlier reviews and test output. Expand any attempt on the ticket. **停止后续交接**, lost permissions, changed bindings, exhausted returns or more than 128 KiB of serialized upstream evidence stop automatic routing for inspection. Failed or incomplete Git workflows require rework. A new dispatch after human rework starts at the pinned base with the return note.

### Human checkpoints, notifications and files

- In the workflow library, set the development step to **成功时 → 人工审查通过后交接**. Follow it with QA and route failures back to development. Review the submitted revision on the ticket and approve the handoff or return it with feedback. After a failed check, the developer resumes the original session and submits the fix for another review. The last step still requires human acceptance.
- Reply to a ticket comment or use @ to select a member. Filter unread notifications, snooze or archive them. Open an event to jump to the corresponding ticket, comment or file. Notifications start when the feature is enabled.
- Under **交付物与附件**, preview, download or link to each attempt's delivery and QA report. Uploading the same filename creates a version. Each ticket accepts 64 uploads of up to 1 MiB each in UTF-8 text (txt, md, log, csv, json, patch, diff), PNG or JPEG. Uploaded files stay available to project members and are excluded from agent prompts.

### Git handoff and QA

A single Workspace runtime can serve multiple projects. Grant the runtime or agent to each project and open **Git 仓库** in that project. Copy the project ID from its setup guide. On the Client, combine the local approvals into a single [repositories configuration](README.zh-CN.md#git-交接和实测). Each entry has a project UUID, an absolute workspace path, and the Git configuration shown below. Each repository needs an approved local bare or SSH handoff remote.

Run `dubhive repositories` to inspect approvals and `dubhive repositories sync --config /absolute/path/repositories.json` to replace the entire list. Keep every active approval in the file. An empty array withdraws all shared repositories. Project managers choose the branch, pinned base and runtime bindings from the matching approvals. A project-local binding selects one repository at a time. Changing an approval invalidates its mapping and requires the affected workflows to be saved again. Existing native threads never move to another checkout. Test programs and remotes stay local to the Client. Use trusted repositories and separate OS accounts for workloads that require a filesystem sandbox.

Legacy single-repository registration remains available for a direct project connection.

1. Prepare a trusted shared Git repository. Each client needs its own working clone, pairing code and `DUBHIVE_CLIENT_HOME`. Use the clone root as the workspace. Only regular files are supported. Symlinks and submodules are excluded. This QA example runs on the host of the bare repository. See [Dispatch across machines](#dispatch-across-machines) for remote clients.
2. Pass `--config /absolute/path/qa.json` when running `connect`. Replace the base below with the full 40-character output of `git rev-parse HEAD` and set the actual executable path. Use the same repository alias and base for each client. Only the test client needs `check`.

```json
{
  "machine": "Mac mini",
  "git": {
    "transport": "local",
    "repository": "dubhive",
    "remote": "origin",
    "base": "<git rev-parse HEAD>",
    "check": {
      "name": "bun test tests/columns.test.js",
      "command": "/opt/homebrew/bin/bun",
      "args": ["test", "tests/columns.test.js"]
    }
  }
}
```

3. Copy **Git 研发交付** in the workflow library. Bind agents to write, read-only review and test steps. Git clients serve only Git workflows. Each step runs in a fresh temporary checkout. The developer edits files and the client publishes a commit on a new `refs/heads/dubhive/<runId>/<assignmentId>` branch. Subsequent clients verify the exact commit. Original working copies and the main branch remain untouched.
4. The QA client runs the locally configured executable directly without a shell. A ten-minute timeout yields exit code 124. The ticket records the check name, duration, exit code and up to 8,000 trailing characters of output. An agent cannot override a failing exit. Review and test checkouts must stay clean, including ignored files. Write caches and build artifacts elsewhere.
5. For ACP agents without interactive file permissions, optionally set `"files": ["apps/server/columns.js", "tests/columns.test.js"]` inside `git`. The client supplies up to 16 existing UTF-8 files totaling 128 KiB as model context. Writers return exact text replacements. Keep sensitive files out of this list.

Use trusted projects and hosts. Test code runs with the local account's permissions. Temporary checkouts do not provide OS isolation. Test logs and agent output are visible to project members and subsequent agents. Inspect the delivery branch and integrate it separately after approval.

### Dispatch across machines

**Connect clients.** Workers initiate outbound HTTPS connections to the device API. The team Web and device listeners are configured independently. At deployment, replace this hostname with a DNS name or IPv4 address reachable by workers. Set the bind address to the server's corresponding private IPv4 address.

```sh
DUBHIVE_CLIENT_URL=https://build.example.net:43923 DUBHIVE_CLIENT_BIND=10.0.0.8 bun run start
```

The server uses OpenSSL on first start to generate a certificate in `$DUBHIVE_HOME/client-tls`. Protect this directory in backups. The pairing page includes the certificate fingerprint in the command. The CLI checks it before sending the one-time code. When changing the certificate or address, verify the new fingerprint with the administrator and update the client binding. Limit the device listener to trusted networks.

**On the worker.** Under **执行设备 → 注册设备**, download a CLI for the worker OS and architecture, choose **生成连接命令 → 其他机器 · HTTPS**, and run the copied line in the download directory. Close the terminal after the client comes online. No SSH forwarding or separate daemon command is required. Choose **服务器本机** for a local worker.

**Existing devices.** Keep the original `DUBHIVE_CLIENT_HOME`. Stop the old daemon when idle. Run `./dubhive service install` if the endpoint stays the same. To switch to the same server's HTTPS listener, append the trusted `--server` and `--pin` values from the pairing page to `service install`. The client checks the original device and project IDs before saving the new endpoint. An already running service picks up a staged CLI update at its next process start.

**Share the code.** Git access is independent of device registration. Point each clone's `origin` to the **same repository**, with matching `git.repository` and `git.base` across clients. Within each clone use one identical literal URL for fetch and push.

- On the repository host, use `"transport": "local"` (the default) with an absolute bare repository path or a hostless `file:///` URL.
- Elsewhere, set `"transport": "ssh"` inside `git` and use `ssh://user@host:2222/absolute/repo.git` or `git@host:owner/repo.git`. Verify the host key and set up noninteractive access on that machine first. The client uses `/usr/bin/ssh` and supports a local SSH agent with forwarding disabled. Developers need permission to create delivery branches. Review and QA need read access. Registration omits remote URLs and keys.

Top-level `machine` is an optional public label. Clients on the same host can share a label. Authorization uses the project and registered device. Bind an agent to each device and select those agents in the workflow. Tickets show machine handoffs, input and output commits, and QA results for each attempt.

If the SSH publication remains unconfirmed after retries, the run pauses for inspection. For a new commit the developer client tries to save a delta at `$DUBHIVE_CLIENT_HOME/recovery-<assignmentId>/delivery.bundle`. Check the remote branch first. In a clone containing the input commit, run `git bundle verify <file>`, then `git fetch <file> HEAD` and inspect `git show FETCH_HEAD`. Recovery never redispatches a task or merges the change.

## Enable the team website

Initialize the space locally first. To let members sign in from other computers, supply an HTTPS URL with a matching certificate trusted by their browsers. Substitute your hostname, separate port, private IPv4 address and PEM file paths. Workers continue to use the separate Client API.

```sh
DUBHIVE_TEAM_URL=https://team.example.org:4319 \
DUBHIVE_TEAM_BIND=192.168.1.10 \
DUBHIVE_TEAM_CERT=/srv/dubhive/team-chain.pem \
DUBHIVE_TEAM_KEY=/srv/dubhive/team-key.pem \
bun run start
```

In **成员与团队 → 邀请成员**, choose an optional team or a project you manage and a role. Share the one-time invitation link or code privately. It expires after 24 hours and can be revoked before use. Team and direct permissions combine.

In **成员与团队**, open a member's management menu to add their existing account to a team or a project. Only the current workspace owner can change administrator roles or transfer ownership. Transfer preserves one owner, keeps the former owner as an administrator, and requires the recipient to sign in again. Project grants and private chats stay with their original accounts.

Choose **访客 · 项目只读** when inviting or creating a project-only guest. A guest needs a direct project grant, cannot join teams and can view and follow tickets only in explicitly granted projects. Workspace tickets, shared resources, runtime configuration, native sessions and live tool output stay private. Guests cannot dispatch or review.

An administrator can sign a member out everywhere, disable or enable accounts and issue a single-use password reset link. Issuing it immediately invalidates the old password and sessions. The link expires in 30 minutes. Members can change their password from their avatar menu.

## Give people access

The space administrator manages accounts and teams in **成员与团队**. Space administration grants no automatic access to private projects. Each project creator becomes its first project administrator.

In **项目权限**, grant roles to people or teams. A person's direct and team permissions combine within each project. Removing one grant leaves other grants in effect.

| Project role | Access |
| --- | --- |
| Viewer · 只读成员 | Read project content and delivery history. |
| Dispatcher · 派工人 | View the project, plan work, comment, submit human deliveries, dispatch agents, cancel queued work and request stops. |
| Reviewer · 验收人 | View the project, comment, accept deliveries, and return them for rework. |
| Project administrator · 项目管理员 | Dispatch and review work. Manage project settings, permissions, devices, agents, and knowledge. Only individuals can hold this role. |

The project lead is a planning field and grants no permissions. Marking a project as paused does not stop its queue.

## Connect a local agent

Only connect trusted projects and workspaces. A job can modify files, use tools, and incur model charges under your local account. The workspace sets the working directory. It does not confine the agent's access.

1. Bamboo is the preinstalled official Workspace plugin. A new auto-discovery Workspace Client provisions a private Bamboo release on connect if needed. Pass `--no-agent-setup` to opt out. Install other official plugins from **插件管理 → 官方插件**, enable each and choose **接入 Client**. For managed Codex, Claude Code, Qoder CLI, ZCode and Kimi Code, choose **开始授权**. Finish sign-in in the official browser page. Codex and Claude Code open the browser on the Client machine. The Client checks availability automatically. For Bamboo, Codex, Claude Code, ZCode and Kimi Code, open **插件管理 → 模型配置** to save a reusable Workspace profile for your authorized Clients. Magpie routes can be searched by model ID. Enable a profile on a compatible managed launcher and select it in as many agent definitions as needed. **接入 Client → 默认账号** only controls the launcher default. See [Client setup](packages/agent-plugins/README.md#在页面接入-client) for protocol and account limits. Project access still requires a separate grant. To limit a registration to one launcher, specify `--bamboo` or a [local harness](#local-configuration).
2. In **执行设备 → 注册设备**, download the CLI and select **生成连接命令**. Run the entire copied line in the worker's download directory. Keep the single-use code private. It expires after 10 minutes. To read the code from standard input, replace `--code=…` with `--code-stdin`.
3. `connect` creates `$DUBHIVE_CLIENT_HOME/workspace`. For Git or an existing workspace, append `--workspace` with its authorized absolute path. Override the default hostname with `--name`. The CLI installs a stable copy in the device directory and confirms two successive heartbeats before reporting readiness.
4. A macOS LaunchAgent or Linux systemd user service normally starts at login after reboot. The OS restarts a crashed service. macOS may ask for local network access. Keep the client directory under the user's home so it is available at login. To run temporarily without installing a service, append `--foreground`.

| Command | Purpose |
| --- | --- |
| `./dubhive status` | Check the project, harness, heartbeat and receipts |
| `./dubhive service status` | Inspect autostart and process state |
| `./dubhive service uninstall` | Stop and remove the service, retaining the registration and receipts |
| `./dubhive service install` | Install and start the service for an existing registration |
| `./dubhive daemon start` | Run a registered client in the foreground |

If service installation fails, the registration remains available. Check `$DUBHIVE_CLIENT_HOME/autostart/service.log` on macOS or the user journal for the unit shown by `service status` on Linux. The earlier `setup` command remains available for registration alone.

Open **智能体 → 新建智能体** from the workspace, with or without a project. Select a runtime and Harness, or choose **稍后绑定，先填写配置**. You can connect a new Client here and return to the same form. Each device runs one assignment at a time. Add up to three conversation starters. Clicking one fills an empty chat composer and leaves sending to the user.

**私人草稿** automatically saves your name, avatar, description, instructions and conversation starters on the server. Reopen the same entry point and choose **继续编辑**. Drafts are private to the account and scope. Creating, copying and editing have separate drafts. A concurrent change creates a separate copy. Review the runtime, model, Skills, MCP and access settings when resuming. The draft grants no access and cannot receive work.

Saving the agent explicitly creates a workspace resource, even if its runtime is still unbound. A project manager creating it from a project also grants it to that project. Agent owners can select colleagues by exact username without sharing a project. Project grants remain independent.

When a provider depends on your login shell and fails to authenticate in the background, append `--login-shell` to `connect`, or run `./dubhive service install --login-shell` for an existing device. Use this only if you trust your shell startup scripts. The service definition stores fixed startup arguments without embedding shell credentials. Repeat the option on reinstall.

### Harness discovery and session isolation

Open **执行设备** to see the inventory. In the agent editor, select a device and then its harness. Several agents can share a client. The client runs one assignment at a time. Confirm MCP connections when switching harnesses. Queued work stays bound to its original selection. An unavailable target never falls back to another account.

| Harness | Local entry point |
| --- | --- |
| Bamboo | Discovery probes `bamboo acp --isolated`. Ticket conversations require a build supporting `--session-dir`. The client supplies the directory. |
| Codex | `codex-acp` from `@agentclientprotocol/codex-acp` |
| Claude Code | `claude-agent-acp` from `@agentclientprotocol/claude-agent-acp`, or `claude-code-acp` |
| Qoder CLI | `qodercli --acp` or `qoder --acp` |
| ZCode | `zcode-acp`. A desktop installation alone does not supply this adapter. |
| Kimi Code | `kimi acp` |

Discovery checks the local installation directories, eligible `PATH` entries, `~/.local/share/dubhive/bin` and `~/.local/share/dubhive/adapters/node_modules/.bin`. Discovery performs an ACP handshake. Managed installations and explicit verification can open a disposable session to check authorization and model options without sending a prompt. Jobs still require authorization and quota. After installing an adapter or logging in, run `./dubhive harnesses --refresh` using the same client home. The daemon rescans when idle and updates the project. Check `./dubhive status` for the registered inventory. If an adapter defers authentication to session creation, `./dubhive harnesses --verify kimi` requests one temporary Kimi session without a prompt. Substitute any listed ID.

To connect several projects from one machine, generate a separate pairing command for each and append a name such as `--profile qa`. Each name uses `$DUBHIVE_CLIENT_HOME/profiles/<name>` for its registration, default workspace, session records and login service. Omitting the flag preserves the original directory. Check with `./dubhive --profile qa status` and `./dubhive --profile qa service status`. Use separate directories when specifying workspaces. Harness logins and filesystem permissions remain shared under the same OS account.

Project managers can request rediscovery from the device detail page. Updated clients with discovery enabled perform a local ACP handshake when idle and report the inventory on the next poll. Offline requests wait for reconnection. The request accepts no commands, paths or verification options. Use `--verify` locally for a temporary login check.

To expand a single Bamboo registration, wait for all work to finish. Run `./dubhive service uninstall`, then `./dubhive harnesses --enable` and `./dubhive service install` with the new CLI and the original client home. This retains the device, project and receipts. Only enable discovery if you trust this project with the additional local harnesses.

Each probe uses a disposable home. A new ticket thread gets a private directory under `<client home>/sessions/<local UUID>/` on its registered device. Codex stores its rollouts and indexes here, Claude Code can persist project history here, and Bamboo writes native checkpoints here using `acp --isolated --session-dir`. Bamboo reads provider settings from its existing installation. Keep the client journal and session directories together. They can contain sensitive task data and survive client shutdown and acceptance. They are never shipped as part of Git synchronization.

Some adapters reuse local login or settings files via links and may update them during credential refresh. The client removes those links and scratch files on normal shutdown. A hard kill can leave temporary files. History isolation does not restrict file access, enforce third-party storage behavior or control provider retention.

### Local configuration

To configure local resources, add `--config` with the absolute path of a JSON file to the initial `connect` command. The file can be up to 1 MiB. The resource fields below and the separate Git configuration are optional.

| Field | Value |
| --- | --- |
| `harness` | An ACP v1 program using standard input and output. Specify `name`, an absolute executable path in `command`, and optional `args` as an array of strings. Use either `harness` or `--bamboo`. For a trusted custom launcher, set `id` to `codex`, `claude`, `kimi`, `qoder`, `zcode`, `bamboo` or `custom` to select the local settings it can reuse. |
| `skills` | An array of objects with `id`, `name`, `version`, and `text`. The CLI adds selected Skill text to the prompt locally. |
| `mcp` | An array of objects with `id`, `name`, `tools`, `command`, and optional `args`. Use an absolute executable path. Set `tools` to an array of all tool names authorized for this connection. |

Select registered resources when editing an agent. Bamboo ACP does not accept per-session MCP connections. A compatible custom agent receives each selected MCP server in full. Enforce tool restrictions on that server. The CLI cancels interactive ACP permission requests.

Registration sends device and agent labels, the workspace folder name, and resource metadata to Dubhive. Executable paths, arguments, and Skill text stay in the local configuration. The agent can include sensitive content in its response. Project members can read live previews and delivery text.

## Dispatch and review a ticket

1. In **工单看板**, create a ticket with a title and acceptance criteria. Optionally create a goal in **目标** first and select it when creating the ticket.
2. Open the ticket and select a workflow or one agent. Check the device and workspace. Attach the project overview or entries from **知识库** only if needed. Dispatch captures the selected versions.
3. Choose **确认派工** to queue the job now, or **指定时间派工** to schedule it once in your browser's time zone. You can cancel before execution starts. If the device misses the one-hour start window, the ticket returns to **待办**.
4. Open the delivery in **待我验收** or the ticket. Check the text against the acceptance criteria. Choose **验收通过**, or enter a reason and choose **退回返工**. A dispatcher can continue the conversation or start a separate assignment with the latest rework note.

### Continue a conversation

Open **会话** on a ticket. Select a conversation to see the task, follow-ups, visible deliveries, Review feedback and QA evidence. Keep secrets out of these messages. They are visible to project members. Two steps using the same agent have separate conversations.

- Configure Review and QA to return failures to development. The worker continues the last developer turn for that step in this run, checks out the latest delivery and runs downstream checks again. Automatic returns still count against the original budget.
- While a delivery awaits acceptance or after a reviewer requests changes, a dispatcher can choose **继续会话**, add a message and select **发送并继续**. The workflow returns to the configured step or the latest writer. Accepted tickets, active attempts and changed bindings are read-only. Use a fresh dispatch to change the agent, resources or workflow.
- The client keeps up to four idle ACP processes for 30 minutes each. This limit applies to processes only. After eviction, peer exit or a client restart, the original client opens the same isolated profile and uses `session/resume` or `session/load` with the original ID. Only the new instruction, feedback and current work inputs are sent. Dubhive never recreates a missing session by prompting with prior turns.
- A harness without native restore can only continue while its original process is alive. A missing local record, changed authorization, mismatched identity or failed restore stops continuation. Older history-only threads remain readable. Dispatch a new task if you want to start over.
- Git uses the same checkout path across processes. A leftover checkout after a crash is preserved under `recovery-*/checkout` in the private session directory. The client clears its contents after each delivery and verifies a fresh checkout of the assigned commit before continuing. The original working copy and default branch remain untouched.

## Local data and recovery

By default the browser UI listens on loopback. Opt into the team Web and device HTTPS listeners separately.

| Setting | Default | Purpose |
| --- | --- | --- |
| `DUBHIVE_PORT` | `4317` | Project center port |
| `DUBHIVE_TEAM_URL` | Disabled | Team website HTTPS origin |
| `DUBHIVE_TEAM_BIND` | `0.0.0.0` | IPv4 address for the team site |
| `DUBHIVE_TEAM_CERT`, `DUBHIVE_TEAM_KEY` | Unset | Team certificate chain and private key PEM paths |
| `DUBHIVE_CLIENT_URL` | Disabled | Advertised HTTPS origin for remote workers |
| `DUBHIVE_CLIENT_BIND` | `0.0.0.0` | IPv4 bind address when HTTPS is enabled |
| `DUBHIVE_CLIENT_PORT` | Disabled | Optional device-only loopback port, distinct from the project center port |
| `DUBHIVE_HOME` | `~/.dubhive/server` | Space data in `space.sqlite` |
| `DUBHIVE_CLIENT_HOME` | `~/.dubhive/client` | Device registration, credentials, and receipts in `client.sqlite` |

Protect both data directories. Each client directory holds one registration. Use a separate absolute directory for another project or configuration. Set the same directory for `connect`, `service`, `status`, and `daemon start`. Only one daemon per OS user can hold a given workspace at a time.

After a disconnect, the client retries with jitter and up to 30 seconds between attempts. Authorization failures slow retries to 45–60 seconds. The client resends unacknowledged receipts before polling for new work. If you see **待核对**, inspect the ticket receipts, checkout and delivered changes. An interrupted turn may have no valid native checkpoint. Dubhive does not automatically repeat a bound run. Revoking access can prevent pending work from starting, but cannot guarantee that a running agent stops.

## Run tests

Run `bun test` for the Bun platform or `npm test` for both the Bun and older Node.js suites. Use Node.js 24.x for both the combined suite and browser tests to match CI.

Run the browser tests with Playwright, Chromium, and the compiled CLI.

```sh
npm ci
bun run build:cli
npx playwright install --only-shell chromium
npm run test:browser
```

The platform browser test uses a scripted ACP agent. It checks registration, dispatch, delivery, and review without a live model.

## Earlier versions and proposals

`npm run start:demo` runs the [older Node.js board](docs/local-workflow.md) with simulated execution, separate storage, and no login. Both servers default to the same port. The Bun platform does not import that board's data. The [product design](docs/design/README.md) and [execution contract](docs/execution-contract.md) describe proposals beyond this release.
