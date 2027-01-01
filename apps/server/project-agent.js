import { WORKSPACE_SCOPE } from '../../packages/resource-wire.js'
import { check } from './data.js'

// Resolve each workspace reference against the destination's current grant.
// Never reuse another project's handle, checkout, member list or credentials.
export function projectAgent(db, store, p, key, revision) {
  const source = store.get(WORKSPACE_SCOPE,'bot',key)
  check(source.workspaceShared && !source.missingBinding && source.revision === revision,
    '工作空间智能体授权或版本已变化。',409)
  const grant = db.query(`SELECT CASE WHEN direct THEN resource ELSE id END handle FROM resource_grants
    WHERE kind='bot' AND target=? AND resourceId=? AND revision=? AND revokedAt IS NULL`).get(p,key,revision)
  check(grant,'项目尚未授权所需的工作空间智能体。',409)
  return grant.handle
}
