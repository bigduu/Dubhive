import { h, icon } from "./ui.js"

export const gitLabel = device => device.git && device.git.repository + "@" + device.git.base.slice(0, 8)

// A device can be one of several execution profiles on the same machine.
function transportOf(source) {
  if (source.gitTransport) return source.gitTransport
  if (source.git) return source.git.transport ?? "local"
  return ["write", "read", "test"].includes(source.mode) ? "local" : null
}
export const gitTransportName = source => transportOf(source) === "ssh" ? "Git · SSH" : "Git · 本机"
export function executionLocation(source, previousMachine) {
  if (!source) return null
  const { machine } = source
  const transport = transportOf(source)
  if (!machine && !transport) return null
  const changed = machine && previousMachine && machine !== previousMachine
  return h("span", { className: "execution-location", "data-machine": machine, "data-git-transport": transport },
    changed && h("span", { className: "machine-switch", title: "从 " + previousMachine + " 交接到 " + machine }, icon("arrow"), "跨机"),
    machine && h("span", "machine-name", icon("device"), machine),
    transport && h("span", "git-transport", gitTransportName(source)))
}
