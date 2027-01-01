// A bot-only grant is a separate execution binding, even on the same Client.
// Group for display only. Always dispatch and resolve tools by the exact ID.
export const clientKey = device => device.clientGroup ?? device.id

export function activeClients(devices) {
  const clients = new Map()
  for (const device of devices) {
    if (device.revoked) continue
    const key = clientKey(device)
    if (!clients.has(key) || !device.botOnly) clients.set(key,device)
  }
  return [...clients.values()]
}
