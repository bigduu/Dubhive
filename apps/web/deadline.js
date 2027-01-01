// A due date is a local calendar day, not a UTC instant.
export function deadline(dueDate, status, today = new Date()) {
  if (typeof dueDate !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null

  const due = new Date(`${dueDate}T00:00:00Z`)
  if (Number.isNaN(due.getTime()) || due.toISOString().slice(0, 10) !== dueDate) return null

  const normal = { label: dueDate, tone: "normal" }
  if (status === "accepted" || status === "duplicate") return normal

  // Map both calendar days to UTC midnight to avoid DST shifts.
  const localDay = new Date(0)
  localDay.setUTCFullYear(today.getFullYear(), today.getMonth(), today.getDate())
  const days = (due - localDay) / 86_400_000

  if (days < 0) return { label: `已逾期 ${-days} 天`, tone: "late" }
  if (days === 0) return { label: "今天到期", tone: "soon" }
  if (days === 1) return { label: "明天到期", tone: "soon" }
  return normal
}
