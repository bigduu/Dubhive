// Prefixes select the queue only. Each handler still checks the scoped device and claim.
const chat = 'chat-'
const routing = 'route-'
export const chatJobId = key => chat + key
export const routingJobId = key => routing + key
export const isChat = key => typeof key === 'string' && key.startsWith(chat)
export const isRouting = key => typeof key === 'string' && key.startsWith(routing)
export const jobKind = key => isChat(key) ? 'chat-turn' : isRouting(key) ? 'routing' : 'assignment'
