# Connect Claude To Chrome

Give **Claude** (or any terminal-driven agent) the ability to **read pages and control
tabs in your everyday Chrome** — with all your existing logins intact.

It works like an MCP server for *any* website: Claude can see the page, list the
clickable elements, click buttons, fill forms, take screenshots, and run JS —
on whatever tab you have open.

```
Claude (terminal)  --HTTP-->  bridge-server.mjs  --WebSocket-->  Chrome extension  -->  your tabs
        ▲                                                                                    │
        └───────────────────────────── result ◄─────────────────────────────────────────────┘
```

Everything runs on `127.0.0.1` only. Nothing is exposed to the internet, and no
password ever leaves your machine — you stay logged in through your own browser.

---

## Why a bridge (and not just an extension)?

A Chrome extension can't talk to a program in your terminal on its own. So this
project has three small parts that together form the bridge:

| Part | File | Role |
|------|------|------|
| **Extension** | `extension/` | Runs in your normal Chrome, executes actions on the active tab |
| **Bridge server** | `bridge-server.mjs` | Local relay: HTTP in from Claude, WebSocket out to the extension |
| **CLI** | `claude-bridge.mjs` | The commands Claude runs (`read`, `click`, `snapshot`, …) |

There's also an optional **CDP mode** (`browser.mjs`) that drives a Chrome started
with `--remote-debugging-port=9222`, if you'd rather not install an extension.

---

## Requirements

- [Node.js](https://nodejs.org) 18 or newer
- Google Chrome

## Setup (one time)

```bash
git clone https://github.com/morpheusadam/ConnectClaudeToChrome.git
cd ConnectClaudeToChrome
npm install
```

**Load the extension:**

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top-right)
3. Click **Load unpacked** and select the `extension/` folder
4. Pin the extension. Its badge shows **ON** (green) once it's connected.

## Run it (every session)

Start the bridge server and leave it running:

```bash
node bridge-server.mjs
```

The extension reconnects automatically. Open its popup — it should say **Connected**.
That's it. Claude can now drive the tab you have focused.

## Commands

```bash
node claude-bridge.mjs status                    # is the extension connected?
node claude-bridge.mjs tabs                       # list all open tabs
node claude-bridge.mjs goto https://example.com   # navigate the active tab
node claude-bridge.mjs read                       # extract readable text
node claude-bridge.mjs snapshot                   # numbered list of clickable elements
node claude-bridge.mjs click "Log in"             # click by visible text
node claude-bridge.mjs click @12                  # click by ref from snapshot
node claude-bridge.mjs type "#email" you@x.com    # fill an input
node claude-bridge.mjs press Enter                # send a key
node claude-bridge.mjs eval "document.title"      # run JS in the page
node claude-bridge.mjs screenshot out.png         # capture the visible tab
```

A typical flow: `snapshot` to see what's on the page → `click @<n>` or
`type` into a field → `read` to get the result.

## Works on any site

The extension holds `<all_urls>` host permissions, so `read` / `snapshot` /
`click` / `type` / `screenshot` / `eval` work on **any** website you open — not
just a specific one.

**Downloads:** when Claude scripts a site's "Download CSV/Excel/file" button, the
click isn't a real user gesture, so Chrome's *automatic-downloads* protection can
block repeated downloads. The extension asks Chrome to allow automatic downloads
on all sites at startup (`contentSettings`), which keeps scripted exports flowing.
If a download is ever still blocked, allow it once at
`chrome://settings/content/automaticDownloads` (set the default to *Sites can
automatically download multiple files*, or add the site) — this is a one-time,
browser-level setting the extension cannot fully override on its own.

## Security notes

- The server binds to `127.0.0.1` only — it is not reachable from your network.
- You log in yourself, in your own browser. The tools never see your passwords.
- The extension has broad host permissions (`<all_urls>`) so it can act on any
  site you open. Only run the bridge server when you want Claude connected;
  stop it (Ctrl-C) when you're done.

## Optional: CDP mode (no extension)

```bash
# Start Chrome with debugging enabled, then:
node browser.mjs tabs
node browser.mjs read
node browser.mjs snapshot
node browser.mjs click "Log in"
```

`browser.mjs` connects over the Chrome DevTools Protocol at `http://localhost:9222`.

---

## License

MIT
