// Service worker: keeps a WebSocket open to the local bridge server and
// executes commands against the active tab using the chrome.scripting API.

const WS_URL = 'ws://127.0.0.1:8766';
let ws = null;
let reconnectTimer = null;
let backoff = 2000;
const MAX_BACKOFF = 30000;

function setBadge(on) {
  chrome.action.setBadgeText({ text: on ? 'ON' : 'off' });
  chrome.action.setBadgeBackgroundColor({ color: on ? '#16a34a' : '#9ca3af' });
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  // Skip while offline / network I/O suspended (e.g. during sleep). This is what
  // caused the noisy ERR_NETWORK_IO_SUSPENDED errors — we back off and retry instead.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) { scheduleReconnect(); return; }
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  try { ws = new WebSocket(WS_URL); } catch { scheduleReconnect(); return; }

  ws.onopen = () => { backoff = 2000; setBadge(true); };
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

function scheduleReconnect() {
  if (reconnectTimer) return;                       // only one pending attempt
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, backoff);
  backoff = Math.min(backoff * 2, MAX_BACKOFF);     // exponential backoff
}

// Reconnect immediately when the network returns (e.g. waking from sleep).
if (typeof self !== 'undefined' && self.addEventListener) {
  self.addEventListener('online', () => { backoff = 2000; connect(); });
}

// Wake the service worker periodically and ensure the socket is up.
chrome.alarms.create('keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => connect());
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();

// Allow automatic downloads everywhere so scripted "Download CSV/Excel" clicks
// aren't blocked by Chrome's multiple-automatic-downloads protection.
function allowAutomaticDownloads() {
  for (const primaryPattern of ['https://*/*', 'http://*/*']) {
    try {
      chrome.contentSettings.automaticDownloads.set(
        { primaryPattern, setting: 'allow' },
        () => void chrome.runtime.lastError
      );
    } catch (e) { /* contentSettings may be unavailable */ }
  }
}
chrome.runtime.onInstalled.addListener(allowAutomaticDownloads);
chrome.runtime.onStartup.addListener(allowAutomaticDownloads);
allowAutomaticDownloads();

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

  if (action === 'activate') {
    const tabs = await chrome.tabs.query({});
    let t = null;
    if (p.id != null) t = tabs.find((x) => x.id === Number(p.id));
    else if (p.match) t = tabs.find((x) => (x.url || '').includes(p.match));
    if (!t) throw new Error('tab not found: ' + (p.id ?? p.match));
    await chrome.tabs.update(t.id, { active: true });
    await chrome.windows.update(t.windowId, { focused: true });
    return { ok: true, id: t.id, url: t.url, title: t.title };
  }

  if (action === 'allowDownloads') {
    const url = (p && p.url) || 'https://analytics.google.com/';
    return await new Promise((resolve) => {
      try {
        chrome.contentSettings.automaticDownloads.set(
          { primaryPattern: 'https://*/*', setting: 'allow' },
          () => {
            const setError = chrome.runtime.lastError ? chrome.runtime.lastError.message : null;
            chrome.contentSettings.automaticDownloads.get({ primaryUrl: url }, (res) => {
              resolve({ setError, current: res ? res.setting : null });
            });
          }
        );
      } catch (e) { resolve({ setError: String((e && e.message) || e), current: null }); }
    });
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
    case 'html':
      return await inject(tab.id, htmlFn);
    case 'scroll':
      return await inject(tab.id, scrollFn, [p.to]);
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
  // Full pointer+mouse sequence so Angular Material / CDK menu items activate
  // reliably (a bare .click() sometimes doesn't register on them).
  const r = el.getBoundingClientRect();
  const opts = { bubbles: true, cancelable: true, view: window,
    clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
  } catch (e) { /* PointerEvent may be unavailable */ }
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

function htmlFn() {
  return document.documentElement.outerHTML.slice(0, 800000);
}

function scrollFn(to) {
  if (to === 'bottom') window.scrollTo(0, document.body.scrollHeight);
  else if (to === 'top') window.scrollTo(0, 0);
  else window.scrollBy(0, Number(to) || 800);
  return { ok: true, y: window.scrollY, height: document.body.scrollHeight };
}
