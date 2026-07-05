#!/usr/bin/env node
// CLI Claude uses to drive the browser through the bridge server.
//   node claude-bridge.mjs status
//   node claude-bridge.mjs tabs
//   node claude-bridge.mjs goto https://example.com
//   node claude-bridge.mjs read
//   node claude-bridge.mjs snapshot
//   node claude-bridge.mjs click "Log in"      | click @12
//   node claude-bridge.mjs type "#email" you@x.com
//   node claude-bridge.mjs press Enter
//   node claude-bridge.mjs eval "document.title"
//   node claude-bridge.mjs screenshot out.png
import fs from 'fs';

const BASE = 'http://127.0.0.1:8765';
const [action, ...args] = process.argv.slice(2);

function fail(m) { process.stderr.write('ERROR: ' + m + '\n'); process.exit(1); }
if (!action) fail('usage: node claude-bridge.mjs <command> [args...]');

async function post(act, params) {
  const r = await fetch(BASE + '/cmd', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: act, params }),
  }).catch((e) => fail(`cannot reach bridge server (${e.message}). Is bridge-server.mjs running?`));
  const j = await r.json();
  if (!j.ok) fail(j.error || 'command failed');
  return j.data;
}

const print = (x) => process.stdout.write((typeof x === 'string' ? x : JSON.stringify(x, null, 2)) + '\n');

switch (action) {
  case 'status': {
    const r = await fetch(BASE + '/status').catch((e) => fail(`server down (${e.message})`));
    print(await r.json());
    break;
  }
  case 'tabs': print(await post('tabs', {})); break;
  case 'activate': {
    const a = args[0] || fail('activate needs a tab id or url match');
    print(await post('activate', /^\d+$/.test(a) ? { id: a } : { match: a }));
    break;
  }
  case 'scroll': print(await post('scroll', { to: args[0] || 'bottom' })); break;
  case 'goto': print(await post('goto', { url: args[0] || fail('goto needs a URL') })); break;
  case 'read': print(await post('read', {})); break;
  case 'snapshot': {
    const d = await post('snapshot', {});
    print(`URL: ${d.url}\nTitle: ${d.title}\n\nInteractive elements (click with @ref):`);
    print(d.elements.map((e) => `@${e.ref}  <${e.tag}>  ${e.text}`).join('\n'));
    break;
  }
  case 'click': print(await post('click', { target: args[0] || fail('click needs a target') })); break;
  case 'type': print(await post('type', { target: args[0] || fail('type needs a target'), text: args.slice(1).join(' ') })); break;
  case 'press': print(await post('press', { key: args[0] || fail('press needs a key') })); break;
  case 'eval': print(await post('eval', { expr: args.join(' ') || fail('eval needs an expression') })); break;
  case 'screenshot': {
    const d = await post('screenshot', {});
    const path = args[0] || 'screenshot.png';
    fs.writeFileSync(path, Buffer.from(d.dataUrl.split(',')[1], 'base64'));
    print(`OK screenshot saved to ${path}`);
    break;
  }
  default: fail('unknown command: ' + action);
}
