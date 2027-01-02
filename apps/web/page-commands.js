import { contextRoot, scopeActions } from "./workspace-context.js"
import { api } from "./data.js"
import { message } from "./form-kit.js"
import { button } from "./ui.js"
import { sameScope, triageFilter } from "./page-state.js"

export function pageCommands(state, { dialogs, context, reset, chooseProject, openTicket, toast, page, reads }) {
  const { refresh, stopRead, schedule } = reads
  const { closeModal } = dialogs

  async function mutate(command, error, fields) {
    if (state.saving) return
    const { path, data, success, after } = command
    const scoped = path.startsWith("/") ? path : contextRoot(state.projectId) + "/" + path
    const auth = ["/logout", "/login", "/setup", "/invitations/accept", "/account/reset", "/account/revoke"].includes(path)
    stopRead()
    state.saving = true
    fields.disabled = true
    message(error)
    let result
    try {
      result = await api(scoped, data)
    } catch (cause) {
      message(error, cause.status ? cause.message : "没有收到服务回执。请核对操作结果后重试。")
      state.saving = false
      fields.disabled = false
      if (cause.status === 401 && state.board?.user) {
        reset()
        chooseProject(null)
      }
      if (state.board?.user || !state.board) await refresh()
      return
    }
    if (command.clearDraft) await command.clearDraft()
    state.saving = false
    fields.disabled = false
    closeModal()
    if (auth || path === "/projects") {
      const destination = state.tab
      reset()
      if (path === "/login") {
        // Resolve a bookmarked project under the new session's actual permissions.
        state.tab = destination
        if (state.tab === "triage") state.filters.triageScope = triageFilter(new URL(location.href).searchParams)
        chooseProject(state.projectId)
      } else {
        if (!auth) state.tab = "overview"
        chooseProject(auth ? null : result.id, !auth)
      }
    }
    if (success) toast(success)
    const origin = state.board
    // A successful write closes the dialog before the next snapshot arrives.
    // Don't let another editor capture controls from the superseded snapshot.
    page.inert = true
    try {
      after?.(result)
      await refresh(false, { full:!!command.reopen && !state.board?.view })
    } finally {
      page.inert = false
    }
    if (sameScope(state,origin) && !dialogs.current) {
      command.reopen?.(context())
      if (command.createdTicket && !dialogs.current && state.board.workIndex.some(row => row.id === result.id)) {
        toast(success, button("查看工单", null, () => {
          const row = sameScope(state,origin) && state.board.workIndex.find(row => row.id === result.id)
          if (!row) return toast("工单不存在或你没有查看权限。")
          toast("")
          openTicket(row)
        }, "toast-link"))
      }
    }
  }

  async function scopedSave(command, target) {
    if (!state.board?.user || state.saving) return false
    const previous = state.board
    stopRead()
    state.saving = true
    try {
      const data = await api(contextRoot(target) + "/" + command.path, command.data)
      state.saving = false
      if (command.success) toast(command.success)
      command.after?.(data)
    } catch (cause) {
      state.saving = false
      if ([401, 403, 404, 409].includes(cause.status)) await refresh()
      else schedule()
      toast(cause.status ? cause.message : "没有收到服务回执，请核对结果。")
      return false
    }
    await refresh(true)
    return sameScope(state,previous)
  }

  // Capture the page that produced an inline command. An explicit destination
  // (for example a Triage row) still needs a current page and live server grants.
  function forPage(board) {
    const filters = state.filters
    const current = () => filters === state.filters && sameScope(state,board)
    return {
      dialog: config => current() && dialogs.dialog(config),
      save(command, target = board.projectId) {
        if (!current()) return false
        if (target !== board.projectId) {
          const before = scopeActions(board,target)
          const now = scopeActions(state.board,target)
          if (!before || !now || before.manage !== now.manage || before.dispatch !== now.dispatch) {
            toast("目标范围的权限已变化，请重新打开。")
            return false
          }
        }
        return scopedSave(command,target)
      },
      submitCommand: (...args) => current() && mutate(...args),
      async reorder(path,data) {
        if (!current() || state.saving) throw Error("请刷新页面后重试。")
        try { await api(contextRoot(board.projectId) + "/" + path, data) }
        finally { if (current()) await refresh() }
      },
    }
  }
  return { mutate, forPage }
}
