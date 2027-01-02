// Retries in the same editor reuse an operation ID only for an unchanged command.
export function receipt() {
  let payload, operationId
  return (path, data) => {
    const key = JSON.stringify([path, data])
    if (key !== payload) operationId = crypto.randomUUID()
    payload = key
    return { path, data: { ...data, operationId } }
  }
}
