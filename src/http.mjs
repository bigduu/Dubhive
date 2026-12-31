import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/platform.js', ['platform.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
]);
const maxBody = 64 * 1024;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readCommand(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    fail(415, '请使用 JSON 提交');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBody) fail(413, '请求内容过长');
    chunks.push(chunk);
  }
  let data;
  try {
    const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    data = JSON.parse(body);
  } catch {
    fail(400, '请求内容不是有效的 JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, '请提交 JSON 对象');
  return data;
}

function command(path, data, store, dispatcher) {
  function fields(...names) {
    if (Object.keys(data).some(key => key !== 'operationId' && !names.includes(key))) {
      fail(400, '请求含有未知字段');
    }
  }
  if (path === '/api/goals') {
    fields('title');
    return store.createGoal(data);
  }
  if (path === '/api/tickets') {
    fields('goalId', 'title', 'description', 'acceptance');
    return store.createTicket(data);
  }
  const match = /^\/api\/tickets\/([a-zA-Z0-9-]+)\/(dispatch|review)$/.exec(path);
  if (!match) fail(404, '没有这个操作');
  const [, ticketId, action] = match;
  if (action === 'dispatch') {
    fields('version', 'hostId');
    const receipt = store.dispatch({ ...data, ticketId });
    dispatcher.wake();
    return receipt;
  }
  fields('version', 'decision', 'note');
  return store.review({ ...data, ticketId });
}

export function createHttpServer(store, dispatcher) {
  return createServer({ requestTimeout: 15000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      // A local-only tool. Do not accept requests via arbitrary hostnames or other sites.
      const { host, origin } = req.headers;
      const port = req.socket.localPort;
      if ((host !== '127.0.0.1:' + port && host !== 'localhost:' + port) ||
          (origin !== undefined && origin !== 'http://' + host)) {
        fail(403, '只接受本机同源请求');
      }
      const path = req.url.split('?')[0];
      if (req.method === 'GET') {
        if (path === '/api/board') {
          const board = store.board();
          const { id, workspace } = store.host;
          board.host = { id, workspace };
          for (const assignment of board.assignments) {
            const warning = dispatcher.warnings.get(assignment.id);
            if (warning) assignment.warning = warning;
          }
          return json(res, 200, board);
        }
        if (path === '/favicon.ico') return res.writeHead(204).end();
        const asset = assets.get(path);
        if (!asset) fail(404, '没有这个页面');
        const [file, mime] = asset;
        const bytes = readFileSync(new URL('../web/' + file, import.meta.url));
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
        return res.end(bytes);
      }
      if (req.method !== 'POST') fail(405, '不支持此请求方法');
      const data = await readCommand(req);
      return json(res, 200, command(path, data, store, dispatcher));
    } catch (error) {
      req.resume();
      if (error.status >= 400 && error.status < 500) {
        return json(res, error.status, { error: error.message });
      }
      console.error(error);
      return json(res, 500, { error: '暂时无法完成请求，请核对看板后重试' });
    }
  });
}
