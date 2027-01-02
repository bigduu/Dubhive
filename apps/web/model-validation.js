export const loopback = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/

export function endpointError(value,magpie) {
  if (!URL.canParse(value)) return "请填写完整的服务地址。"
  const url = new URL(value)
  if (loopback.test(value) && url.href===value) return ""
  if (magpie) return "Magpie 仅支持此 Client 上的 http://127.0.0.1:端口/v1。"
  if (!value.startsWith("https://") || url.username || url.password || /[%?#@\\\s]/.test(value)) {
    return "请使用 HTTPS，地址中不能包含账号、查询参数或片段。"
  }
  if (url.hostname==="localhost" || url.hostname.startsWith("[") || /^\d+\./.test(url.hostname)) {
    return "HTTPS 服务请填写域名。本机网关请用 http://127.0.0.1:端口/v1。"
  }
  if (value.includes("..") || value.slice(8).includes("//") || !/^[a-zA-Z0-9._~/-]*$/.test(url.pathname)) {
    return "请核对 API 根路径，移除编码字符、连续的斜线和上级目录。"
  }
  return ""
}
