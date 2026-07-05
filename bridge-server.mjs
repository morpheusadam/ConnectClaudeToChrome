#!/usr/bin/env node
// Bridge server: relays commands between Claude (HTTP) and the Chrome extension (WebSocket).
//   HTTP  127.0.0.1:8765  <- Claude posts commands here
//   WS    127.0.0.1:8766  <- the extension connects here
import http from 'http';
import { WebSocketServer } from 'ws';

const HTTP_PORT = 8765;
const WS_PORT = 8766;

let ext = null;               // the single extension socket
const pending = new Map();    // id -> { resolve }
let nextId = 0;

const wss = new WebSocketServer({ host: '127.0.0.1', port: WS_PORT });
wss.on('connection', (ws) => {
  ext = ws;
  log('extension connected');
  ws.on('message', (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    if (msg.type === 'result' && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      p.resolve(msg);
    }
  });
  ws.on('close', () => { if (ext === ws) ext = null; log('extension disconnected'); });
  ws.on('error', () => {});
});

// Keepalive ping keeps the MV3 service worker (and socket) alive.
setInterval(() => {
  if (ext && ext.readyState === 1) { try { ext.send(JSON.stringify({ type: 'ping' })); } catch {} }
}, 15000);

const server = http.createServer((req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

  if (req.method === 'GET' && req.url === '/status') {
    return json(200, { connected: !!(ext && ext.readyState === 1) });
  }
  if (req.method === 'POST' && req.url === '/cmd') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (!ext || ext.readyState !== 1) return json(503, { ok: false, error: 'extension not connected' });
      let cmd; try { cmd = JSON.parse(body || '{}'); } catch { return json(400, { ok: false, error: 'bad json' }); }
      const id = ++nextId;
      const timer = setTimeout(() => {
        if (pending.has(id)) { pending.delete(id); json(504, { ok: false, error: 'timeout' }); }
      }, 30000);
      pending.set(id, { resolve: (msg) => { clearTimeout(timer); json(200, msg); } });
      try {
        ext.send(JSON.stringify({ type: 'cmd', id, action: cmd.action, params: cmd.params || {} }));
      } catch (e) {
        clearTimeout(timer); pending.delete(id); json(500, { ok: false, error: String(e.message || e) });
      }
    });
    return;
  }
  json(404, { error: 'not found' });
});

server.listen(HTTP_PORT, '127.0.0.1', () => {
  log(`HTTP on http://127.0.0.1:${HTTP_PORT}  |  WS on ws://127.0.0.1:${WS_PORT}`);
  log('waiting for the Chrome extension to connect…');
});

function log(m) { process.stdout.write(`[bridge] ${m}\n`); }
