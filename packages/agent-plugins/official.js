import { agentPlugins } from './catalog.js'
import openCode from '../../examples/opencode/plugin.json' with {type:'json'}
import openCodeProject from '../../examples/opencode-project/plugin.json' with {type:'json'}

// Trust comes from the shipped catalog, never from npm, a Client or a saved flag.
export const officialExtensions = Object.freeze([openCode,openCodeProject].map(Object.freeze))
const names = [...agentPlugins,...officialExtensions].map(p => p.name.toLowerCase()).concat('qoder')

export function officialExtension(item) {
  return officialExtensions.find(p => p.id === item.id && p.apiVersion === item.apiVersion &&
    p.name === item.name && p.version === item.version && p.description === item.description)
}

export function communityPlugin(item) {
  return !officialExtensions.some(p => p.id === item.id) &&
    !names.includes(item.name.normalize('NFKC').replace(/\p{Cf}/gu,'').trim().toLowerCase())
}
