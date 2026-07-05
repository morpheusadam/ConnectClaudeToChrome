// Service worker: keeps a WebSocket open to the local bridge server and
// executes commands against the active tab using the chrome.scripting API.

const WS_URL = 'ws://127.0.0.1:8766';
let ws = null;

function setBadge(on) {
  chrome.action.setBadgeText({ text: on ? 'ON' : 'off' });
  chrome.action.setBadgeBackgroundColor({ color: on ? '#16a34a' : '#9ca3af' });
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  try { ws = new WebSocket(WS_URL); } catch { scheduleReconnect(); return; }

  ws.onopen = () => setBadge(true);
  ws.onclose = () => { setBadge(false); scheduleReconnect(); };
  ws.onerror = () => { try { ws.close(); } catch {} };
  ws.onmessage = async (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'ping') return;
    if (msg.type !== 'cmd') return;
    try {
      const data = await handle(msg.action, msg.params || {});
      send({ type: 'result', id: msg.id, ok: true, data });
    } catch (e) {
      send({ type: 'result', id: msg.id, ok: false, error: String((e && e.message) || e) });
    }
  };
}

function send(obj) { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function scheduleReconnect() { setTimeout(connect, 3000); }

// Wake the service worker periodically and ensure the socket is up.
chrome.alarms.create('keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => connect());
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();

// Let the popup query connection state.
chrome.runtime.onMessage.addListener((req, _sender, reply) => {
  if (req === 'status') reply({ connected: !!(ws && ws.readyState === WebSocket.OPEN) });
  if (req === 'reconnect') { connect(); reply({ ok: true }); }
  return true;
});

// ---- command handlers ---------------------------------------------------

async function activeTab() {
  let [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('no active tab');
  return tab;
}

async function inject(tabId, func, args = [], world = 'ISOLATED') {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world, func, args });
  return res ? res.result : undefined;
}

async function handle(action, p) {
  if (action === 'tabs') {
    const tabs = await chrome.tabs.query({});
    return tabs.map((t) => ({ id: t.id, active: t.active, url: t.url, title: t.title }));
  }

  const tab = await activeTab();

  switch (action) {
    case 'goto': {
      await chrome.tabs.update(tab.id, { url: p.url });
      await waitComplete(tab.id);
      const t = await chrome.tabs.get(tab.id);
      return `OK navigated to ${t.url}`;
    }
    case 'read':
      return await inject(tab.id, readableFn);
    case 'snapshot': {
      const elements = await inject(tab.id, snapshotFn);
      return { url: tab.url, title: tab.title, elements };
    }
    case 'click':
      return await inject(tab.id, clickFn, [p.target]);
    case 'type':
      return await inject(tab.id, typeFn, [p.target, p.text]);
    case 'press':
      return await inject(tab.id, pressFn, [p.key]);
    case 'eval':
      return await inject(tab.id, evalFn, [p.expr], 'MAIN');
    case 'screenshot': {
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      return { dataUrl };
    }
    default:
      throw new Error('unknown action: ' + action);
  }
}

function waitComplete(tabId) {
  return new Promise((resolve) => {
    const t = setTimeout(() => { chrome.tabs.onUpdated.removeListener(l); resolve(); }, 20000);
    function l(id, info) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(t); chrome.tabs.onUpdated.removeListener(l); setTimeout(resolve, 400);
      }
    }
    chrome.tabs.onUpdated.addListener(l);
  });
}

// ---- injected page functions (self-contained) ---------------------------

function readableFn() {
  function vis(el) {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  const out = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = w.nextNode())) {
    const t = n.textContent.replace(/\s+/g, ' ').trim();
    if (t && n.parentElement && vis(n.parentElement)) out.push(t);
  }
  return out.join('\n').slice(0, 20000);
}

function snapshotFn() {
  function vis(el) {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  const sel = 'a,button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[onclick],[contenteditable=true]';
  const els = Array.from(document.querySelectorAll(sel)).filter(vis);
  return els.slice(0, 300).map((el, i) => {
    el.setAttribute('data-ccc-ref', String(i));
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute('type');
    const label = (el.getAttribute('aria-label') || el.value || el.placeholder ||
      el.innerText || el.textContent || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    return { ref: i, tag: type ? `${tag}[${type}]` : tag, text: label };
  });
}

function clickFn(target) {
  let el = null;
  if (target.startsWith('@')) {
    el = document.querySelector(`[data-ccc-ref="${target.slice(1)}"]`);
  } else {
    try { el = document.querySelector(target); } catch {}
    if (!el) {
      const cands = Array.from(document.querySelectorAll('a,button,[role=button],[role=link],[role=tab],[role=menuitem],input,summary,label'));
      const q = target.toLowerCase();
      el = cands.find((e) => e.offsetParent !== null &&
        (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().toLowerCase().includes(q));
    }
  }
  if (!el) return { ok: false, error: 'element not found: ' + target };
  el.scrollIntoView({ block: 'center' });
  el.click();
  return { ok: true, url: location.href };
}

function typeFn(target, text) {
  let el = target.startsWith('@') ? document.querySelector(`[data-ccc-ref="${target.slice(1)}"]`) : document.querySelector(target);
  if (!el) return { ok: false, error: 'input not found: ' + target };
  el.focus();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value');
  if (setter && setter.set) setter.set.call(el, text); else el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
}

function pressFn(key) {
  const el = document.activeElement || document.body;
  for (const type of ['keydown', 'keypress', 'keyup']) {
    el.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true }));
  }
  if (key === 'Enter' && el.form) { try { el.form.requestSubmit(); } catch {} }
  return { ok: true, url: location.href };
}

function evalFn(expr) {
  try {
    const r = eval(expr);
    return typeof r === 'object' ? JSON.parse(JSON.stringify(r)) : r;
  } catch (e) { return 'EVAL ERROR: ' + e.message; }
}
