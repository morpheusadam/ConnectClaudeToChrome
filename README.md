# Connect Claude To Chrome

A local bridge that lets Claude, or any terminal-driven agent, read pages and control tabs in your everyday Chrome profile, with your existing logins intact.

## Overview

It behaves like an MCP server for any website: the agent can see the page, list clickable elements, click buttons, fill forms, take screenshots and run JavaScript on whichever tab you have open.

```
Claude (terminal)  --HTTP-->  bridge-server.mjs  --WebSocket-->  Chrome extension  -->  your tabs
        |                                                                                    |
        +----------------------------- result <----------------------------------------------+
```

Everything runs on `127.0.0.1`. Nothing is exposed to the internet, and no password leaves the machine, because you stay logged in through your own browser.

### Why a bridge rather than only an extension

A Chrome extension cannot talk to a program in your terminal on its own, so the project has three small parts that together form the bridge.

| Part | File | Role |
|------|------|------|
| Extension | `extension/` | Runs in your normal Chrome and executes actions on the active tab |
| Bridge server | `bridge-server.mjs` | Local relay: HTTP in from the agent, WebSocket out to the extension |
| CLI | `claude-bridge.mjs` | The commands the agent runs (`read`, `click`, `snapshot`, and so on) |

There is also an optional CDP mode (`browser.mjs`) that drives a Chrome started with `--remote-debugging-port=9222`, if you would rather not install an extension.

## Requirements

- [Node.js](https://nodejs.org) 18 or newer
- Google Chrome

## Install

```bash
git clone https://github.com/morpheusadam/ConnectClaudeToChrome.git
cd ConnectClaudeToChrome
npm install
```

Load the extension:

1. Open `chrome://extensions`
2. Turn on Developer mode, top right
3. Click **Load unpacked** and select the `extension/` folder
4. Pin the extension. Its badge shows ON in green once it is connected.

## Usage

Start the bridge server and leave it running for the session:

```bash
node bridge-server.mjs
```

The extension reconnects automatically. Open its popup; it should say Connected. The agent can then drive the tab you have focused.

### Commands

```bash
node claude-bridge.mjs status                     # is the extension connected?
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

A typical flow is `snapshot` to see what is on the page, then `click @<n>` or `type` into a field, then `read` to get the result.

### Site coverage

The extension holds `<all_urls>` host permissions, so `read`, `snapshot`, `click`, `type`, `screenshot` and `eval` work on any website you open rather than on a specific one.

Downloads: when a site's "Download CSV/Excel/file" button is clicked by script, the click is not a real user gesture, so Chrome's automatic-downloads protection can block repeated downloads. The extension asks Chrome to allow automatic downloads on all sites at startup, using `contentSettings`, which keeps scripted exports working. If a download is still blocked, allow it once at `chrome://settings/content/automaticDownloads` by setting the default to "Sites can automatically download multiple files" or adding the site. This is a one-time browser-level setting that the extension cannot fully override.

### CDP mode, without the extension

```bash
# Start Chrome with debugging enabled, then:
node browser.mjs tabs
node browser.mjs read
node browser.mjs snapshot
node browser.mjs click "Log in"
```

`browser.mjs` connects over the Chrome DevTools Protocol at `http://localhost:9222`.

## Security notes

- The server binds to `127.0.0.1` only, so it is not reachable from your network.
- You log in yourself, in your own browser. The tools never see your passwords.
- The extension has broad host permissions (`<all_urls>`) so it can act on any site you open. Run the bridge server only when you want the agent connected, and stop it with Ctrl-C when you are done.

## License

MIT
