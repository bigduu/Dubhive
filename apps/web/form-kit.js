import { button, h } from "./ui.js"

export function message(target, text = "") {
  target.hidden = !text
  target.textContent = text
}

export const formError = () => h("p", { className: "error", role: "alert", hidden: true })

// The page owns validation and the command. Only its mounted form can submit.
export function bindCommandForm(form, { fields, fail, onSubmit, mutate, blocked }) {
  form.onsubmit = event => {
    event.preventDefault()
    if (!onSubmit || !form.isConnected || fields.disabled || blocked?.()) return
    message(fail)
    try {
      const command = onSubmit(new FormData(form), event.submitter?.value, form)
      if (command) mutate(command, fail, fields)
    } catch (error) {
      message(fail, error.message)
    }
  }
}

export function bindDateRange(start, end) {
  function sync() {
    end.min = start.value
    start.max = end.value
  }
  start.addEventListener("input", sync)
  end.addEventListener("input", sync)
  sync()
}

export function calendar(key, label, { value, min, max }, set) {
  const input = h("input", { type: "date", name: key, "aria-label": label, value,
    min: min || "0001-01-01", max: max || "9999-12-31" })
  const apply = () => { if (input.reportValidity()) set(input.value || null) }
  input.onkeydown = event => {
    if (event.key === "Enter") { event.preventDefault(); apply() }
  }
  return h("div", "date-picker", input, h("div", "row",
    button("清除", null, () => set(null), "quiet"), button("应用", null, apply, "primary")))
}
