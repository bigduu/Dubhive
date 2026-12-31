import { badge, button, field, h, hint, icon, select, submit, tool } from "./ui.js"
import { dismiss } from "./popup.js"

const projectName = b => b.projects.find(p => p.id === b.projectId)?.name
const canPublish = ctx => ctx.can("manage") && ctx.board.user.admin
const bindings = b => {
  const devices = new Map(b.devices.filter(d => !d.revoked).map(d => [d.id, d]))
  return new Map(b.bots.filter(bot => devices.has(bot.deviceId)).map(bot => [bot.id, {
    ...bot, device: devices.get(bot.deviceId),
  }]))
}
const versions = b => [...bindings(b).values()].map(bot => [bot.id, bot.revision, bot.deviceId])
const invalid = (bots, step) => bots.get(step.botId)?.revision !== step.botRevision
const action = (element, name) => {
  element.dataset.action = name
  return element
}

// Reuse a receipt only while both the route and the entire draft are unchanged.
function writer() {
  let previous, operationId
  return (path, data, success) => {
    const key = JSON.stringify([path, data])
    if (previous !== key) operationId = crypto.randomUUID()
    previous = key
    return { path, data: { ...data, operationId }, success, reopen: workflowLibrary }
  }
}

function preview(flow, bots) {
  return h("details", "wf-preview",
    h("summary", "", icon("right"), h("span", "grow", h("strong", "", flow.name),
      h("span", { className: "wf-route", "aria-hidden": "true" },
        ...flow.steps.map(step => h("span", "", step.name, icon("right"))), "人工验收")),
    h("small", "", flow.steps.length + " 步")),
    h("ol", "", flow.steps.map(step => {
      const bot = bots?.get(step.botId)
      const who = bot ? bot.name + " v" + step.botRevision : "原智能体不可用"
      return h("li", "", h("strong", "", step.name),
        bots && h("span", "", who + (bot && invalid(bots, step) ? " · 已更新至 v" + bot.revision : "")),
        step.instructions && h("p", "prose", step.instructions))
    })))
}

export function workflowLibrary(ctx) {
  dismiss()
  const { board: b } = ctx
  const manage = ctx.can("manage")
  const admin = canPublish(ctx)
  const bots = bindings(b)
  const settings = b.workflowSettings
  const current = b.workflows.find(f => f.id === settings.defaultId)
  const write = writer()
  const commands = new Map()
  function command(label, name, run) {
    const value = String(commands.size)
    commands.set(value, run)
    return action(submit(label, null, value, "quiet"), name)
  }
  const setDefault = defaultId => write("workflows/default", { revision: settings.revision, defaultId },
    defaultId ? "已更新项目默认工作流" : "已切回单人派工")
  const single = command("切回单人", "single", () => setDefault(null))
  single.id = "workflow-single"
  const rows = b.workflows.map(flow => {
    const inactive = flow.disabled
    const stale = flow.steps.some(step => invalid(bots, step))
    return h("article", { className: "wf-item", "data-workflow": flow.id },
      preview(flow, bots),
      h("div", "wf-tools",
        h("span", "wf-state grow", "v" + flow.revision, current === flow && badge("项目默认", "running"),
          inactive && badge("已停用"), stale && badge("需更新智能体", "amber")),
        manage && !inactive && !stale && current !== flow && command("设为默认", "default", () => setDefault(flow.id)),
        manage && action(button(inactive ? "编辑并恢复" : "编辑", null, () => editWorkflow(ctx, flow), "light"), "edit"),
        manage && !inactive && command("停用", "disable", () =>
          write("workflows", { id: flow.id, revision: flow.revision, disabled: true },
            current === flow ? "已停用并切回单人派工" : "工作流已停用")),
        admin && action(button("发布模板", null, () => editor(ctx, null, flow, true), "quiet"), "publish")))
  })
  const templates = b.workflowTemplates.map(preset =>
    h("article", { className: "wf-item", "data-template": preset.id },
      preview(preset),
      h("div", "wf-tools", h("span", "wf-state grow", preset.builtin ? "内置" : "空间共享 · v" + preset.revision),
        admin && !preset.builtin && action(button("编辑模板", null, () => editor(ctx, preset, null, true), "quiet"), "edit"),
        manage && action(button("使用模板", "copy", () => editor(ctx, null, preset, false), "light"), "use"))))
  ctx.dialog({
    expand: tool("复制工作流库链接", "copy", async () => {
      const url = new URL(location.pathname, location.origin)
      url.search = new URLSearchParams({ project: b.projectId, view: "workflows" })
      try {
        await navigator.clipboard.writeText(url.href)
        ctx.toast("已复制工作流库链接")
      } catch {
        ctx.toast("无法复制链接，请检查浏览器权限。")
      }
    }),
    drawer: true, className: "wf-library", eyebrow: projectName(b), title: "工作流库",
    fields: [
      h("div", "wf-default", icon("workflow"), h("div", "grow",
        h("small", "", "默认派工方式"), h("strong", "", current?.name ?? "单人派工")), manage && current && single),
      hint("派工前由你确认。每步成功后自动交给下一步，最终交付由人工验收。"),
      manage && !bots.size && h("div", "wf-empty row", h("span", "grow", "先为项目绑定可执行的智能体。"),
        button("配置智能体", "bot", () => ctx.navigate("bots"), "light")),
      h("section", "", h("div", "row", h("h3", "grow", "项目工作流"),
        manage && button("新建工作流", "plus", () => editWorkflow(ctx), "primary", "new-workflow")),
      rows.length ? rows : h("p", "wf-empty", manage ? "从空白开始，或使用下方模板创建工作流。" : "项目暂未配置工作流。")),
      h("section", "", h("div", "row", h("h3", "grow", "空间模板"),
        admin && button("新建模板", "plus", () => editor(ctx, null, null, true), "quiet", "new-workflow-template")),
      hint("复制后独立保存，模板更新不会修改项目工作流。"), templates),
    ],
    watch: next => [next.workflowSettings, next.workflows, next.workflowTemplates, versions(next)],
    live: workflowLibrary,
    actions: [button("完成", null, ctx.closeModal, "light")],
    onSubmit: (_, value) => manage && commands.get(value)?.(),
  })
}

export function editWorkflow(ctx, existing) {
  const template = existing && ctx.board.workflowTemplates.find(t => t.id === existing.id)
  editor(ctx, template ? null : existing, template, false)
}

function editor(ctx, existing, source, shared) {
  if (!ctx.can("manage") || shared && !canPublish(ctx)) return
  dismiss()
  const b = ctx.board
  let latest = b
  const write = writer()
  const bots = bindings(b)
  const options = [...bots.values()].map(bot => [bot.id,
    bot.name + " v" + bot.revision + " · " + bot.device.name + (bot.device.online ? "" : "（离线）")])
  const name = field(shared ? "模板名称" : "工作流名称", "name", {
    value: (existing ?? source)?.name, maxLength: 40, placeholder: "例如：需求评估与交付",
  })
  const list = h("ol", "wf-steps")
  const count = h("small", { role: "status" })
  const approve = shared && h("input", { type: "checkbox", required: true, name: "reviewTemplate" })
  const resetReview = () => { if (approve) approve.checked = false }
  const add = button("添加步骤", "plus", () => append({}), "quiet", "add-workflow-step")
  const save = submit(shared ? existing ? "更新空间模板" : "发布空间模板" :
    existing?.disabled ? "保存并恢复" : "保存工作流", "check")
  save.id = "save-workflow"
  save.disabled = !shared && !bots.size

  function refresh(focus) {
    resetReview()
    const length = list.children.length
    count.textContent = length + " / 8"
    add.disabled = length >= 8
    Array.from(list.children).forEach((row, i) => {
      row.dataset.workflowStep = i + 1
      row.querySelector("[data-action=up]").disabled = !i
      row.querySelector("[data-action=down]").disabled = i === length - 1
      row.querySelector("[data-action=remove]").disabled = length === 1
    })
    focus?.querySelector("input")?.focus()
  }

  function append(step, initial = false) {
    const title = h("input", { name: "stepName", value: step.name, required: true, maxLength: 40,
      "aria-label": "步骤名称", placeholder: "步骤名称" })
    const row = h("li")
    const move = up => {
      const other = up ? row.previousElementSibling : row.nextElementSibling
      if (other) {
        if (up) other.before(row)
        else other.after(row)
        refresh(row)
      }
    }
    const remove = () => {
      const next = row.nextElementSibling ?? row.previousElementSibling
      if (!next) return
      row.remove()
      refresh(next)
    }
    row.append(h("div", "row", title,
      action(tool("上移步骤", "chevron", () => move(true)), "up"),
      action(tool("下移步骤", "chevron", () => move(false)), "down"),
      action(tool("移除步骤", "cross", remove), "remove")))
    if (!shared) {
      const stale = step.botId && invalid(bots, step)
      const agent = select("执行智能体", "botId", [["", "选择项目智能体"], ...options], stale ? "" : step.botId)
      row.append(agent)
      if (stale) {
        const latest = bots.get(step.botId)
        const text = latest ? latest.name + " 已从 v" + step.botRevision + " 更新至 v" + latest.revision + "，请重新确认版本。"
          : "原智能体未绑定设备或设备已撤销，请重新选择。"
        const status = h("p", "wf-alert", text)
        agent.lastChild.onchange = () => { status.hidden = !!agent.lastChild.value }
        row.append(status)
      }
    }
    row.append(h("textarea", { name: "stepInstructions", rows: 2, maxLength: 2000, value: step.instructions,
      placeholder: "填写此步的执行指引（选填）", "aria-label": "步骤指引" }))
    list.append(row)
    refresh(initial ? null : row)
  }
  for (const step of (existing ?? source)?.steps ?? [{}]) append(step, true)
  if (shared) name.oninput = list.oninput = resetReview

  ctx.dialog({
    title: shared ? existing ? "编辑空间模板" : "发布空间模板" : existing ? "编辑工作流" : "新建工作流",
    eyebrow: shared ? "整个工作空间可见" : projectName(b), className: "wf-editor", wide: true,
    fields: [
      shared && hint("只发布名称、步骤和指引。请删除项目专属信息，空间成员都能查看并复制模板。"),
      !shared && source && hint("已复制「" + source.name + "」，请为每步指定本项目的智能体。"),
      !shared && !bots.size && h("p", "wf-alert", "当前没有可用的智能体。请先在智能体设置中绑定执行设备。"),
      name, h("div", "wf-heading row", h("h3", "grow", "执行步骤"), count), list,
      h("div", "row wf-end", add, h("span", "", icon("person"), "人工验收")),
      hint("每步收到交付后自动继续。智能体可在首行单独写 DUBHIVE_REWORK，停止后续交接并交给人核对。"),
      shared && h("label", "choice", approve, "已逐步复核，确认这些内容可在整个工作空间共享。"),
    ],
    actions: [button("返回工作流库", "back", () => workflowLibrary({ ...ctx, board: latest }), "quiet wf-return"), save],
    watch: next => {
      latest = next
      return [shared ? next.user.admin : versions(next),
        existing && (shared ? next.workflowTemplates : next.workflows).find(item => item.id === existing.id)?.revision]
    },
    onSubmit: data => {
      const title = data.get("name").trim()
      if (!title) throw new Error("请填写名称。")
      if (shared && !approve.checked) throw new Error("请先复核模板内容。")
      const steps = Array.from(list.children, row => {
        const name = row.querySelector("input").value.trim()
        if (!name) throw new Error("请填写每一步的名称。")
        const instructions = row.querySelector("textarea").value.trim()
        if (shared) return { name, instructions }
        const bot = bots.get(row.querySelector("select").value)
        if (!bot) throw new Error("请为每一步选择可用的智能体。")
        return { name, instructions, botId: bot.id, botRevision: bot.revision }
      })
      const ref = existing ? { id: existing.id, revision: existing.revision } : {}
      return write(shared ? "workflows/templates" : "workflows", { ...ref, name: title, steps },
        shared ? "空间模板已发布" : "项目工作流已保存")
    },
  })
}
