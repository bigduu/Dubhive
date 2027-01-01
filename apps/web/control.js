import { button, field, h, hint, icon, stamp, submit, tool, warning } from "./ui.js"

const reason = placeholder => field("原因与核对记录", "reason", { rows: 3, maxLength: 2000, placeholder })
const audit = (label, record) => record && h("div", "control-entry",
  h("strong", "", label), h("span", "", record.by), h("time", { dateTime: record.at }, stamp(record.at)),
  h("p", "prose", record.reason))

function prompt(ctx, options) {
  const { title, eyebrow, fields, placeholder, watch, action, path, data, success } = options
  const operationId = crypto.randomUUID()
  ctx.dialog({ title, eyebrow, watch, fields: [...fields, reason(placeholder)],
    actions: [submit(action, null, "confirm", options.danger ? "danger" : "primary")],
    onSubmit(values) {
      const explanation = values.get("reason").trim()
      if (!explanation) throw new Error("请写下本次操作的原因。")
      return { path, data: { ...data, operationId, reason: explanation }, success }
    },
  })
}

export function intakeControls(ctx) {
  const { board: b, can } = ctx
  const current = b.intake
  if (!current || (!can("manage") && !current.paused)) return null
  const paused = current.paused
  const title = paused ? "恢复接单" : "暂停接单"
  const project = b.projects.find(p => p.id === b.projectId)
  const open = () => {
    const fields = [
      current.at && audit(paused ? "上次暂停" : "上次恢复", current),
      hint(paused ? "原设备可以继续领取本项目尚未过期的任务。已经过期的预约需要重新安排。"
        : "新任务仍可排队。所有设备暂停领取本项目的任务，已开始的执行继续回报。预约和排队的最晚开始时间保持不变。"),
    ]
    if (!can("manage")) return ctx.dialog({ title: "本项目已暂停接单", fields, eyebrow: project.name })
    prompt(ctx, { eyebrow: project.name, title, fields, placeholder: paused ? "例如，维护已完成，恢复项目排期" : "例如，正在核对分支，暂缓新任务",
      action: "确认" + title, path: "tickets/intake", data: { revision: current.revision, paused: !paused },
      watch: b => b.intake.revision, success: "本项目已" + title })
  }
  const control = tool(can("manage") ? title : "已暂停接单", paused ? "play" : "pause", open, "intake-control")
  if (paused) {
    control.classList.add("intake-paused")
    control.append(h("span", "", "已暂停接单"))
  }
  return control
}

export function runNotes(assignment) {
  if (!assignment?.stopRequest && !assignment?.resolution && !assignment?.stoppedAt) return null
  const { stopRequest, resolution, stoppedAt, lateReceipt } = assignment
  return h("div", "control-history", audit("请求停止", stopRequest),
    stoppedAt && hint(stamp(stoppedAt) + " · 原设备确认停止"),
    audit("核对结案", resolution), lateReceipt && hint(stamp(lateReceipt.at) + " · 收到原设备迟到的回执，已留档。"))
}

export function runControls(ctx, ticket, assignment) {
  if (!assignment || !["running", "unknown"].includes(assignment.status)) return null
  const device = ctx.board.devices.find(d => d.id === assignment.deviceId)
  const needsCheck = assignment.status === "unknown" || !device?.online || !!assignment.stopRequest
  const interrupt = assignment.status === "running" && !assignment.stopRequest && ctx.can("dispatch")
  const resolve = needsCheck && ctx.can("manage")
  if (!interrupt && !resolve) return null
  function open(closing) {
    const fields = [h("div", "row", icon("device"), assignment.deviceName, device?.online ? "在线" : "离线"),
      assignment.git?.input && hint("输入提交 " + assignment.git.input),
      assignment.stopRequest && audit("请求停止", assignment.stopRequest),
      closing ? warning("结案会释放队列并将工单移回待安排。原设备的迟到回执只作记录。结案本身无法终止原进程。")
        : warning("会请求当前设备中断执行并停止后续交接。已发生的操作会保留。收到设备确认后才会释放队列。"),
      closing && h("label", "choice", h("input", { type: "checkbox", required: true, name: "confirmed" }),
        h("span", "", "已核实原进程结束，并检查了工作区与交付记录"))]
    prompt(ctx, {
      title: closing ? "核对并结束本轮" : "请求停止执行", danger: true, fields,
      eyebrow: ticket.title + " · 第 " + assignment.generation + " 轮",
      placeholder: closing ? "记录进程状态、提交和处理结果" : "说明停止运行的原因",
      action: closing ? "确认结案" : "发送停止请求",
      path: "tickets/" + ticket.id + (closing ? "/resolve" : "/interrupt"),
      data: { version: ticket.version, assignmentId: assignment.id, ...(closing && { confirmed: true }) },
      watch: b => b.tickets.find(t => t.id === ticket.id)?.version,
      success: closing ? "已结案。可以核对后重新派工。" : "已发出停止请求，等待设备确认。",
    })
  }
  return h("div", "run-controls",
    interrupt && button("请求停止执行", "stop", () => open(false), "light", "run-interrupt"),
    resolve && button("核对并结束本轮", "check", () => open(true), "light", "run-resolve"))
}
