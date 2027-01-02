# Qwen Code for DubHive

Community plugin manifest for [Qwen Code](https://github.com/QwenLM/qwen-code).
This package contains the DubHive descriptor and an example for a device owner.
It does not bundle Qwen Code, install a model or execute scripts.

## Connect from the Workspace

On a macOS or Linux Client, prepare Node.js 24 and an OpenAI-compatible
model named `qwen-native` on `http://127.0.0.1:45987/v1`. Set the model context to at least 32K tokens.
At 16K, Qwen Code can limit the first response to a single token. Use a Workspace
Client paired with automatic discovery. For an older pairing, upgrade and
stop the Client, run `dubhive harnesses --agent-setup` once, then restart it.

As a Workspace administrator, install `dubhive-plugin-qwen-code@1.0.0` from
the npm directory and enable it. Select **Connect Client** on the plugin,
choose your own online Client and let it check for Qwen Code. If missing,
confirm installation of `@qwen-code/qwen-code@0.36.1`. The Client verifies
the fixed release, probes ACP and reports availability. Choose **Create agent**,
save and assign the first ticket. Grant access separately for project work.

This path uses a private install directory or a verified matching installation.
It leaves the default harness and personal login untouched. To disable page
setup, stop the Client and run `dubhive harnesses --no-agent-setup` before
restarting. For a different model endpoint, use the manual setup below.

## Manual setup

1. In DubHive, a Workspace administrator opens **Plugins → npm community**, selects
   `dubhive-plugin-qwen-code`, reviews the source and installs it. Enable the plugin
   with basic sessions only. Model selection, MCP and native project binding can stay off.
2. Install the upstream CLI on the Client machine. The example targets
   `@qwen-code/qwen-code@0.36.1` with Node.js 24. Verify `qwen --version`.
3. Copy [client.example.json](./client.example.json) to a private configuration file.
   Replace the command with the absolute path to the installed Qwen Code executable.
   The sample assumes a local, unauthenticated OpenAI-compatible server listening
   on loopback on port 45987 with model alias `qwen-native`. Adjust these values
   for your local service. The string `unused` is a placeholder for a local service
   that requires no key. Never put real credentials in the manifest or arguments.
4. Create a Workspace Client pairing code. Use the connection command shown by
   DubHive, adding `--config /absolute/path/to/client.json`. Choose an independent
   workspace directory and keep the configuration and executable outside it.
5. Create an agent using this Client and Qwen Code. Leave the model field blank
   when the device supplies the model. Grant the agent to the intended project
   before dispatching a project ticket.

The sample enables ACP, safe mode and chat recording in the session's isolated
home. It disables telemetry and uses the default approval policy. Directory
isolation does not sandbox the process. Only connect trusted programs and
workspaces.

## Verify native continuation

Dispatch a task with a unique label, wait for the receipt, restart the same
Client and continue the ticket without repeating the label. Verify the original
session ID and the `loaded` turn in the Client journal. Keep the Client data
directory, workspace and grants intact. This adapter uses Qwen Code's own ACP
session store and does not claim native project binding.
