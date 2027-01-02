import { h } from "./ui.js"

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
