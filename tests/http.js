import { expect } from 'bun:test'

// Preserve each browser cookie or device bearer if the server reopens on a new port.
export function connection(server, token) {
  let cookie
  async function request(path, data, status = 200) {
    const headers = { 'content-type': 'application/json' }
    if (token) headers.authorization = 'Bearer ' + token
    if (cookie) headers.cookie = cookie
    const response = await fetch(server.url + '/api/' + path, {
      method: data ? 'POST' : 'GET', headers, body: JSON.stringify(data),
    })
    const body = await response.json()
    expect(response.status, path + ' ' + (body.error ?? '')).toBe(status)
    if (status !== 200) expect(Object.keys(body)).toEqual(['error'])
    const issued = response.headers.get('set-cookie')
    if (issued) cookie = issued.split(';')[0]
    return body
  }
  return {
    request,
    board: (project, status) => request('board' + (project ? '?project=' + project.id : ''), undefined, status),
    project: (p, path, data, status) => request('projects/' + p.id + '/' + path, data, status),
    client: (action, data = {}, status) => request('client/' + action, data, status),
  }
}
