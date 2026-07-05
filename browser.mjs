#!/usr/bin/env node
// ConnectClaudeToChrome — a CDP bridge that lets Claude drive any website.
// Connects to a Chrome started with --remote-debugging-port=9222 and exposes
// simple commands: tabs, goto, read, snapshot, click, type, press, screenshot, eval.
//
// Usage:  node browser.mjs <command> [args...]
//   node browser.mjs tabs
//   node browser.mjs goto https://example.com
//   node browser.mjs read
//   node browser.mjs snapshot            # interactive elements with numbered refs
//   node browser.mjs click "Log in"      # click by visible text
//   node browser.mjs click @12           # click by ref number from snapshot
//   node browser.mjs type "#email" you@x.com
//   node browser.mjs press Enter
//   node browser.mjs screenshot out.png
//   node browser.mjs eval "document.title"

import { chromium } from 'playwright-core';

const CDP = process.env.CDP_URL || 'http://localhost:9222';

function out(obj) {
  process.stdout.write(typeof obj === 'string' ? obj + '\n' : JSON.stringify(obj, null, 2) + '\n');
}
function die(msg) {
  process.stderr.write('ERROR: ' + msg + '\n');
  process.exit(1);
}

async function connect() {
  let browser;
  try {
    browser = await chromium.connectOverCDP(CDP);
  } catch (e) {
    die(`Cannot reach Chrome at ${CDP}. Start Chrome with --remote-debugging-port=9222. (${e.message})`);
  }
  const contexts = browser.contexts();
  const context = contexts[0];
  if (!context) die('No browser context found.');
  return { browser, context };
}

// Pick the active/most-recently-focused page, or the one matching a URL substring.
async function pickPage(context, match) {
  const pages = context.pages().filter(p => !p.isClosed());
  if (!pages.length) die('No open tabs.');
  if (match) {
    const found = pages.find(p => p.url().includes(match));
    if (found) return found;
  }
  // Prefer a visible (non-background) page.
  for (const p of pages) {
    try {
      const state = await p.evaluate(() => document.visibilityState).catch(() => null);
      if (state === 'visible') return p;
    } catch {}
  }
  return pages[pages.length - 1];
}

async function readable(page) {
  return await page.evaluate(() => {
    function visible(el) {
      const s = window.getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }
    const parts = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const t = n.textContent.replace(/\s+/g, ' ').trim();
      if (t && n.parentElement && visible(n.parentElement)) parts.push(t);
    }
    return parts.join('\n');
  });
}

// Build a numbered list of interactive elements and tag them for later clicking.
async function snapshot(page) {
  return await page.evaluate(() => {
    function visible(el) {
      const s = window.getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top < (window.innerHeight + 400) && r.bottom > -400;
    }
    const sel = 'a,button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[onclick],[contenteditable=true]';
    const els = Array.from(document.querySelectorAll(sel)).filter(visible);
    const list = [];
    els.forEach((el, i) => {
      el.setAttribute('data-ccc-ref', String(i));
      const tag = el.tagName.toLowerCase();
      const label = (el.getAttribute('aria-label') || el.value || el.placeholder ||
        el.innerText || el.textContent || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      const type = el.getAttribute('type');
      list.push({ ref: i, tag: type ? `${tag}[${type}]` : tag, text: label });
    });
    return list;
  });
}

async function resolveTarget(page, target) {
  if (target && target.startsWith('@')) {
    const ref = target.slice(1);
    return page.locator(`[data-ccc-ref="${ref}"]`);
  }
  // Try as a CSS selector first; if it looks like plain text, match by text.
  const looksLikeSelector = /[.#\[\]>]/.test(target) || /^[a-z]+$/i.test(target);
  if (looksLikeSelector) {
    const loc = page.locator(target);
    if (await loc.count().catch(() => 0)) return loc.first();
  }
  return page.getByText(target, { exact: false }).first();
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd) die('Usage: node browser.mjs <command> [args...]');

  const { browser, context } = await connect();
  try {
    switch (cmd) {
      case 'tabs': {
        const pages = context.pages().filter(p => !p.isClosed());
        const info = await Promise.all(pages.map(async p => ({
          url: p.url(),
          title: await p.title().catch(() => ''),
        })));
        out(info);
        break;
      }
      case 'goto': {
        const url = args[0] || die('goto needs a URL');
        const page = await pickPage(context);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        out(`OK navigated to ${page.url()}`);
        break;
      }
      case 'read': {
        const page = await pickPage(context, args[0]);
        out(await readable(page));
        break;
      }
      case 'snapshot': {
        const page = await pickPage(context, args[0]);
        const els = await snapshot(page);
        out(`URL: ${page.url()}\nTitle: ${await page.title().catch(() => '')}\n\nInteractive elements (use @ref to click):`);
        out(els.map(e => `@${e.ref}  <${e.tag}>  ${e.text}`).join('\n'));
        break;
      }
      case 'click': {
        const target = args[0] || die('click needs a target (text, selector, or @ref)');
        const page = await pickPage(context);
        const loc = await resolveTarget(page, target);
        await loc.click({ timeout: 15000 });
        await page.waitForTimeout(600);
        out(`OK clicked ${target} — now at ${page.url()}`);
        break;
      }
      case 'type': {
        const target = args[0] || die('type needs a target');
        const text = args.slice(1).join(' ');
        const page = await pickPage(context);
        const loc = await resolveTarget(page, target);
        await loc.fill(text, { timeout: 15000 });
        out(`OK typed into ${target}`);
        break;
      }
      case 'press': {
        const key = args[0] || die('press needs a key');
        const page = await pickPage(context);
        await page.keyboard.press(key);
        await page.waitForTimeout(400);
        out(`OK pressed ${key} — now at ${page.url()}`);
        break;
      }
      case 'screenshot': {
        const path = args[0] || 'screenshot.png';
        const page = await pickPage(context);
        await page.screenshot({ path, fullPage: args.includes('--full') });
        out(`OK screenshot saved to ${path}`);
        break;
      }
      case 'eval': {
        const expr = args.join(' ') || die('eval needs an expression');
        const page = await pickPage(context);
        const result = await page.evaluate(e => {
          const r = eval(e);
          return typeof r === 'object' ? JSON.parse(JSON.stringify(r)) : r;
        }, expr);
        out(result);
        break;
      }
      default:
        die(`Unknown command: ${cmd}`);
    }
  } finally {
    // Do not close the browser — it's the user's real Chrome.
    await browser.close().catch(() => {});
  }
}

main();
