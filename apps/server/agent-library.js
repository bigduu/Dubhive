import { modelProfiles } from './storage/model-profiles.js'
import { projectPins } from './storage/grant.js'
import { isDeepStrictEqual } from 'node:util'
import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check, current } from './data.js'
import { defineBot } from './agent-definition.js'
import { resolveProjectSkills, validatePins } from './project-skills.js'

// Compare server-validated values only. The member list denotes a set.
function recipe({avatar,starters,revision,updatedAt,workspaceShared,allowChat,chatRevision,sharingRevision,access,...config}) {
  return {...config,access:{...access,memberIds:[...access.memberIds].sort()}}
}

const profile = ({avatar,starters}) => ({avatar,starters})
const sameRecipe = (a,b) => isDeepStrictEqual(recipe(a),recipe(b))
const sameProfile = (a,b) => isDeepStrictEqual(profile(a),profile(b))

// Workspace consent lives on the owner's definition. A project handle
// carries its own execution binding and only the public profile fields.
export function agentLibrary(db, store, { allowed, eligible, byResource, revokeAll, recheck }) {
  const { resources } = store
  function updateProfiles(links,bot) {
    for (const link of links) {
      const existing = store.get(link.target,'bot',link.direct ? link.resource : link.id)
      store.put(link.target,'bot',{...existing,...profile(bot),...(link.direct && {sharingRevision:bot.sharingRevision})})
    }
  }

  function saveWorkspace(user,prior,data,event) {
    // A sharing change does not invalidate recipe pins, but it must still
    // serialize with concurrent edits (including an off/on round trip).
    const sharingRevision=prior?.sharingRevision ?? 0
    if (prior) current(sharingRevision,data.sharingRevision ?? 0)
    const {device,receipts,skill}=resources.use.bind(user.id,data)
    const members={allowed:eligible, models:harnessId=>device && resources.read(device.id)?.owner===user.id
      ? modelProfiles(db).available(user.id,device.id,harnessId) : []}
    const bot=defineBot(members,{user},prior,data,device,pins=>validatePins(pins,pin=>{
      const doc=skill(pin)
      const version=doc.versions.find(v=>v.revision===pin.revision)
      check(version,'找不到指定的 Skill 版本。',409)
      return {id:doc.id,...version}
    }))
    bot.ownerId=user.id
    bot.workspaceShared=data.workspaceShared===undefined ? prior?.workspaceShared ?? false : data.workspaceShared
    check(typeof bot.workspaceShared==='boolean','请选择是否允许工作空间成员使用。')
    bot.allowChat=data.allowChat===undefined ? prior?.allowChat ?? false : data.allowChat
    check(typeof bot.allowChat==='boolean','请选择是否允许个人对话。')
    if (receipts.length) {
      check(!bot.workspaceShared && !bot.allowChat,'使用他人授权资源的智能体仅限本人调用。',403)
      bot.access={mode:'private',memberIds:[]}
      bot.useReceipts=receipts.sort()
    }
    if (bot.workspaceShared || bot.allowChat) {
      const plugin = device?.harnesses?.find(h => h.id === bot.harnessId)
      check(plugin?.capabilities?.nativeProject !== 'required','此插件需要绑定项目，无法用于工作空间派工或对话。',409)
      check(bot.access.mode!=='private','仅自己可用的智能体不能共享到工作空间。')
      check(device?.sharedProjects,'请先绑定支持隔离工作目录的 Client。',409)
    }
    const chatChanged=prior && bot.allowChat !== (prior.allowChat ?? false)
    bot.chatRevision=(prior?.chatRevision ?? 0)+(chatChanged ? 1 : 0)
    const profileChanged=prior && !sameProfile(bot,prior)
    const changed=profileChanged || chatChanged || (prior && bot.workspaceShared !== (prior.workspaceShared ?? false))
    bot.sharingRevision=sharingRevision+(changed ? 1 : 0)
    if (prior) {
      const links=byResource(bot.id)
      if (sameRecipe(prior,bot)) {
        if (!changed) return prior
        bot.revision=prior.revision
        if (profileChanged) updateProfiles(links,bot)
        // Project aliases have independent invocation policies. Re-check
        // inherited workflows immediately without invalidating those aliases.
        event.projects=links.map(link=>link.target)
      } else event.projects=revokeAll(links)
    }
    resources.save('bot',user.id,bot)
    if (bot.workspaceShared || prior?.workspaceShared || bot.allowChat || prior?.allowChat) event.project=WORKSPACE_SCOPE
    if (prior) {
      recheck(WORKSPACE_SCOPE)
      if (bot.revision===prior.revision) for (const p of event.projects) recheck(p)
    }
    return bot
  }

  // Compare the validated project definition before writing either record.
  // Only a changed recipe invalidates existing execution bindings.
  function saveProject(scope, source, data, event) {
    const { projectId:p, user } = scope
    const prior = data.id == null ? null : store.get(p,'bot',data.id)
    check(!prior?.shared,'共享智能体只能在工作空间编辑。',403)
    if (prior) current(prior.sharingRevision ?? 0,data.sharingRevision ?? 0)
    const device = data.deviceId == null ? null : store.get(p,'device',data.deviceId)
    let saved = defineBot({allowed},scope,prior,data,device,pins=>resolveProjectSkills(db,p,pins))
    const pins = projectPins(db,p)
    check(saved.projectSkills.every(pin=>pins.get(pin.id)!=='bot'),'该 Skill 仅供已授权智能体使用。',403)
    const unchanged = prior && sameRecipe(prior,saved)
    if (unchanged && sameProfile(prior,saved)) return prior
    const aliases=prior ? byResource(saved.id).filter(g=>!g.direct) : []
    if (unchanged) {
      const changes={...profile(saved),sharingRevision:(source.sharingRevision ?? 0)+1}
      resources.save('bot',user.id,{...source,...changes})
      updateProfiles(aliases,saved)
      event.projects=aliases.map(link=>link.target)
      saved=store.put(p,'bot',{...prior,...changes})
    } else {
      store.put(p,'bot',saved)
      resources.attach(user.id,p,'bot',saved,saved.deviceId)
      recheck(WORKSPACE_SCOPE)
      event.projects=revokeAll(aliases)
    }
    if (source?.workspaceShared || source?.allowChat) event.projects.push(WORKSPACE_SCOPE)
    return saved
  }

  return { saveWorkspace, saveProject }
}
