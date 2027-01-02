import { pairingCommands } from './client-endpoint.js'

// A pairing receipt can be issued in the library or in a project.
export function completePairing(result, origin, addresses) {
  if (addresses.clientPort) result.clientPort = addresses.clientPort
  pairingCommands(result, origin, addresses.remote)
  return result
}

export function clientCommands({ catalog, library, pool, repos, automations, recheck }) {
  return function clientCommand(action, authorization, body, event) {
    if (action === 'register') return catalog.register(body, library.registered)
    const auth = catalog.authenticate(authorization, action)
    const original = pool.direct(auth)
    if (action === 'poll') {
      if (original) automations.tick(original.project)
      event.projects = repos.refresh(auth.device.id, body.gitPool)
      for (const p of event.projects) recheck(p)
    }
    if (action !== 'poll' || catalog.refresh(auth, body)) {
      if (action === 'poll') pool.sync(auth.device)
      if (original) Object.assign(event, { project: original.project, action })
    }
    if (action === 'identity') return { ok: true, deviceId: auth.device.id, projectId: auth.project }
    if (action === 'publication') {
      return repos.publication(auth, original, body, event)
    }
    const result = pool.route(action, auth, body, event)
    if (action !== 'poll' || body.executing || result.job) return result
    if (body.canPublish === true) {
      const publication = repos.nextPublication(auth, original, body)
      if (publication) return { ...result, publication }
    }
    if (body.supportsRefresh === true && auth.device.refreshId) {
      return { ...result, refreshId: auth.device.refreshId }
    }
    return result
  }
}
