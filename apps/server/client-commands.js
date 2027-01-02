import { pairingCommands } from './client-endpoint.js'

// A pairing receipt can be issued in the library or in a project.
export function completePairing(result, origin, addresses) {
  if (addresses.clientPort) result.clientPort = addresses.clientPort
  pairingCommands(result, origin, addresses.remote)
  return result
}

export function clientCommands({ registry, setup, registered, pool, repos, tick, recheck }) {
  return function clientCommand(action, authorization, body, event) {
    if (action === 'register') return registry.register(body, registered)
    const auth = registry.authenticate(authorization, action)
    if (action === 'setup') return setup.report(auth,body)
    if (action === 'identity') return { ok:true, deviceId:auth.device.id, projectId:auth.project }
    // A registration project is not the destination of a job receipt.
    // Only the pool may attribute a start, progress update or delivery.
    if (action !== 'poll' && action !== 'publication') return pool.route(action, auth, body, event)
    const original = pool.direct(auth)
    if (action === 'publication') {
      event.action = action
      if (body.bindingId === undefined && original) event.project = original.project
      return repos.publication(auth, original, body, event)
    }

    if (original) tick(original.project)
    event.projects = repos.refresh(auth.device.id, body.gitPool)
    const changed = registry.refresh(auth, body)
    const affected = pool.sync(auth.device,body.nativeProjects === undefined ? [] : body.nativeProjects,changed)
    event.projects = [...new Set([...event.projects,...affected])]
    for (const p of event.projects) recheck(p)
    if (changed && original) Object.assign(event, { project: original.project, action })
    const setupTask = setup.poll(auth,body)
    const result = pool.route(action, auth, body, event)
    if (body.executing || result.job) return result
    if (body.canPublish === true) {
      const publication = repos.nextPublication(auth, original, body)
      if (publication) return { ...result, publication }
    }
    const retired = body.officialSetup?.bindings?.length && setup.retired(auth.device.id)
    if (retired?.length) return {...result,retiredModels:retired}
    if (setupTask) return { ...result, setupTask }
    if (body.supportsRefresh === true && auth.device.refreshId) {
      return { ...result, refreshId: auth.device.refreshId }
    }
    return result
  }
}
