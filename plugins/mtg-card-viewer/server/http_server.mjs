import { randomBytes } from 'node:crypto';
import { Server } from 'node:http';
import { readFileSync, statSync } from 'node:fs';

const assets = new Map([['/styles.css', 'text/css'], ['/app.js', 'application/javascript'],
  ['/decks.css', 'text/css'], ['/decks.js', 'application/javascript']]);
const asset = path => new URL('../core/public' + path, import.meta.url);
const conflict = '该链接属于另一项目，请在当前对话重新打开';
// 卡图下载的整链路上限（含排队）。首字节实测约 1.6 秒、整张约 2.5 秒，
// 链路抖动时 12 秒会把排在后面的请求全部误杀成 500。
const IMAGE_TIMEOUT = 30000;

export function preferredPort(projectId) {
  return 48000 + (parseInt(projectId.slice(0, 4), 16) % 1000 || 0);
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = error => { server.off('listening', onListen); reject(error); };
    const onListen = () => { server.off('error', onError); resolve(); };
    server.once('error', onError).once('listening', onListen).listen(port, '127.0.0.1');
  });
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024) throw Object.assign(new Error('粘贴内容过长'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw Object.assign(new Error('无效的 JSON'), { status: 400 }); }
}

class ViewerServer extends Server {
  streams = new Set();

  close(callback) {
    for (const stream of this.streams) stream.end();
    return super.close(callback);
  }
}

export async function startHttp({ projectId, api, allowedOrigins = process.env.WORKBUDDY_ALLOWED_ORIGINS || '' }) {
  const origins = new Set(allowedOrigins.split(',').map(s => s.trim()).filter(s => s && s !== 'null' && s !== '*'));
  const token = randomBytes(32).toString('hex');
  const cooldown = new Map();
  async function handle(req, res) {
    function send(status, type, body) {
      res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
      res.end(body);
    }
    const json = (status, value) => send(status, 'application/json; charset=utf-8', JSON.stringify(value));
    res.setHeader('Cache-Control', 'no-store');
    const port = server.address().port;
    if (req.headersDistinct.host?.length !== 1 || !['127.0.0.1', 'localhost', '[::1]'].some(host => req.headers.host === host + ':' + port)) {
      return json(403, { error: '非法 Host' });
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    if (url.searchParams.getAll('project').some(id => id !== projectId)) {
      if (['/', '/decks'].includes(path)) return send(409, 'text/html; charset=utf-8', '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><h1>' + conflict + '</h1></html>');
      return json(409, { error: conflict });
    }
    if (req.method === 'GET' && ['/', '/decks'].includes(path)) {
      let html = readFileSync(asset(path === '/decks' ? '/decks.html' : '/index.html'), 'utf8')
        .replace('name="viewer-token" content=""', 'name="viewer-token" content="' + token + '"')
        .replace('name="viewer-project" content=""', 'name="viewer-project" content="' + projectId + '"');
      for (const name of assets.keys()) {
        html = html.replace('"' + name + '"', '"' + name + '?v=' + statSync(asset(name)).mtimeMs + '&amp;project=' + projectId + '"');
      }
      return send(200, 'text/html; charset=utf-8', html);
    }
    if (req.method === 'GET' && path === '/favicon.ico') return send(204, 'image/x-icon');
    if (req.method === 'GET' && assets.has(path)) return send(200, assets.get(path), readFileSync(asset(path)));
    if (!path.startsWith('/api/')) return json(404, { error: '未知路径' });
    const allowed = origins.has(req.headers.origin);
    if (allowed) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Viewer-Token');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
        return send(204, 'text/plain', '');
      }
    }
    if (!(allowed || req.headers['x-viewer-token'] === token || ['none', 'same-origin'].includes(req.headers['sec-fetch-site']))) {
      return json(403, { error: '请从本项目查牌面板访问' });
    }
    if (req.method === 'GET' && path === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Content-Type-Options': 'nosniff' });
      res.flushHeaders();
      server.streams.add(res);
      // 断开的连接上 write 会抛错，且这里都在异步回调里，抛出去就是进程退出。
      const push = line => { if (!res.destroyed && !res.writableEnded) res.write(line); };
      const unsubscribe = api.onFocusChange(({ card, seq }) => {
        push('event: focus\ndata: ' + JSON.stringify({ card, seq }) + '\n\n');
      });
      const unsubscribeDeck = api.onDeckFocusChange?.(focus => {
        push('event: deck_focus\ndata: ' + JSON.stringify(focus) + '\n\n');
      });
      const heartbeat = setInterval(() => push(': ping\n\n'), 25000);
      res.once('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
        unsubscribeDeck?.();
        server.streams.delete(res);
      });
      return;
    }
    const handler = api.routes.get(req.method + ' ' + path);
    if (!handler) return json(404, { error: '未知接口' });
    const query = Object.fromEntries(url.searchParams);
    let expires;
    if (query.refresh === '1') {
      const now = Date.now();
      for (const [key, expires] of cooldown) if (expires <= now) cooldown.delete(key);
      const reference = path === '/api/rulings' ? query.id : query.name;
      if (!reference?.trim()) return json(400, { error: '缺少牌名或 ID' });
      const key = api.refreshKey(path, query);
      if (cooldown.has(key) || (path !== '/api/rulings' && cooldown.has(reference.trim().toLowerCase()))) return json(429, { error: '同一张牌请在 10 秒后再刷新' });
      expires = now + 10000;
      cooldown.set(key, expires);
      if (query.name) cooldown.set(query.name.trim().toLowerCase(), now + 10000);
    }
    const imageRequest = path === '/api/image' ? new AbortController() : null;
    let imageTimedOut = false;
    if (imageRequest) {
      const timeout = setTimeout(() => { imageTimedOut = true; imageRequest.abort(); }, IMAGE_TIMEOUT);
      res.once('close', () => { clearTimeout(timeout); imageRequest.abort(); });
    }
    let result;
    try {
      result = await handler(req.method === 'POST' ? await readBody(req) : query, imageRequest?.signal);
    } catch (error) {
      // 面板被刷新或关掉时浏览器主动断开，属正常路径，静默收场。
      if (res.destroyed || res.headersSent) return;
      if (imageTimedOut) return json(504, { error: '卡图下载超时' });
      throw error;
    }
    if (res.destroyed) return;
    // A first lookup can resolve an unknown name to a printing ID.
    if (expires && result?.card?.id) cooldown.set(result.card.id, expires);
    if (!(result instanceof Response)) return json(200, result);
    for (const [name, value] of result.headers) res.setHeader(name, value);
    return send(result.status, result.headers.get('content-type'), Buffer.from(await result.arrayBuffer()));
  }
  const server = new ViewerServer((req,res) => {
    handle(req,res).catch(error => {
      // 响应已经写出去再 writeHead 会抛 ERR_HTTP_HEADERS_SENT，而这里是在 rejection
      // 回调里抛，没有外层 catch，等于整个面板进程退出。断开的连接直接收场。
      if (res.destroyed || res.headersSent) { res.destroy?.(); return; }
      try {
        res.writeHead(error.status || 500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error.status ? error.message : '本地查牌服务读取失败' }));
      } catch { res.destroy?.(); }
    });
  });
  try { await listen(server, preferredPort(projectId)); }
  catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    await listen(server, 0);
  }
  return { server, baseUrl: 'http://127.0.0.1:' + server.address().port };
}
