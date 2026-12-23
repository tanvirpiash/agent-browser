# Agent Browser

**Let any AI coding agent control your real browser, with any model and no account.**

Browser extensions like *Claude in Chrome* let an AI navigate websites, click, type and fill
forms for you, but they only work with their own app and their own login. **Agent Browser**
does the same for **any** agent CLI (OpenCode, Codex, Antigravity, Gemini CLI, aider,
Claude Code, Cursor, and others) and **any** model, including free and local ones.

It works in two ways:

- **As a shell command** (`agent-browser`). This needs **no configuration** in your agent:
  every agent that can run shell commands can use it.
- **As an MCP server** (optional). The agent gets native `browser_*` tools.

Everything runs locally on your computer. The agent works in **your normal browser profile**,
so it is already logged in where you are.

---

## How it works

```
┌──────────────────────┐   shell command / MCP    ┌──────────────┐   ws://127.0.0.1:18765   ┌────────────────────────┐
│ Agent CLI            │ ───────────────────────> │ local hub    │ <──────────────────────> │ Agent Browser extension│
│ OpenCode, Codex, ... │ <─────────────────────── │ (Bun)        │                          │ in Brave / Chrome      │
└──────────────────────┘        page text         └──────────────┘                          └────────────────────────┘
```

1. The **extension** runs in your browser. It reads pages and performs clicks, typing and
   navigation.
2. The **hub** is a small background process. The `agent-browser` command (or the MCP server)
   starts it automatically. It stops by itself after 30 minutes without use.
3. The agent reads the page as **plain text**, with a number on every clickable element. Any
   text-only model can therefore use it, and no vision model is needed:

```
URL: https://example.com/login
Title: Sign in

# Sign in
[1] textbox "Email"
[2] textbox "Password"
[3] checkbox "Remember me" (unchecked)
[4] button "Sign in"
[5] link "Forgot password?" -> /reset
```

The agent then runs `agent-browser type 1 me@mail.com` or `agent-browser click 4`, and so on.

---

## Install

Requirements: Linux or macOS, and a Chromium-based browser (Brave, Chrome, Edge, Vivaldi,
Opera). [Bun](https://bun.sh) is needed too; the installer installs it if it is missing.

### 1. Install the CLI

```bash
git clone https://github.com/tanvirpiash/agent-browser.git ~/agent-browser
bash ~/agent-browser/install.sh
```

The installer:
- installs Bun if needed,
- installs the dependencies,
- creates the `agent-browser` command in `~/.local/bin`.

It does **not** modify any agent CLI configuration.

> If the installer says `~/.local/bin` is not on your PATH, add
> `export PATH="$HOME/.local/bin:$PATH"` to your `~/.bashrc` or `~/.zshrc`.

### 2. Load the extension

1. Open `brave://extensions` (or `chrome://extensions`, `edge://extensions`, ...)
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and select the `~/agent-browser/extension` folder

The extension icon shows a green **ON** badge while the hub is running.

### 3. Check that it works

```bash
agent-browser open example.com
agent-browser snapshot
```

---

## Use it with your agent

Just tell the agent about the command in your prompt:

> Use the `agent-browser` shell command to control my browser (run `agent-browser help` first).
> Open github.com, search for "mcp" and tell me the top 3 repositories.

This works in OpenCode, Codex, Antigravity, Gemini CLI, aider, and any other agent that can run
shell commands.

> **Codex:** commands run in a sandbox without network access by default, so Codex will ask
> for approval before `agent-browser` can reach the local hub. Approve it.

**Tip:** to avoid repeating the instruction every time, add one line to your project's
`AGENTS.md` (or `GEMINI.md`, `CLAUDE.md`, ...):

```markdown
To browse the web or test web pages, use the `agent-browser` shell command (run `agent-browser help`).
```

### Commands

| Command | What it does |
|---|---|
| `agent-browser help` | Show all commands |
| `agent-browser tabs` | List tabs (`current: true` = the tab commands act on) |
| `agent-browser open <url>` | Open a URL in a new tab and make it current |
| `agent-browser tab <tabId>` | Switch the current tab |
| `agent-browser close [tabId]` | Close a tab |
| `agent-browser go <url\|back\|forward\|reload>` | Navigate the current tab |
| `agent-browser snapshot [--viewport] [--max N]` | Page as text with `[ref]` numbers |
| `agent-browser text [--max N]` | Plain visible text (for reading articles, results) |
| `agent-browser click <ref> [--double]` | Click an element |
| `agent-browser click-xy <x> <y>` | Click at screen coordinates |
| `agent-browser type <ref> <text> [--submit] [--append]` | Type into a field (clears it first unless `--append`) |
| `agent-browser key <key>` | Press a key: `Enter`, `Tab`, `Escape`, `ArrowDown`, `Control+a`, ... |
| `agent-browser select <ref> <option>` | Choose a dropdown option |
| `agent-browser hover <ref>` | Hover over an element |
| `agent-browser scroll [up\|down\|top\|bottom\|<ref>] [px]` | Scroll the page or to an element |
| `agent-browser wait <text> [seconds]` | Wait until some text appears |
| `agent-browser sleep <seconds>` | Wait |
| `agent-browser eval <javascript>` | Run JavaScript in the page and print the result |
| `agent-browser screenshot [file.jpg]` | Save a screenshot (for models that can see images) |

Refs change whenever the page changes, so take a new `snapshot` before acting again.

---

## Optional: use it as an MCP server

If you prefer native tools over shell commands, register the MCP server in your agent. Use the
full paths to `bun` and to `server.js` on your machine (`which bun`):

**OpenCode** (`~/.config/opencode/opencode.json`)
```json
{
  "mcp": {
    "agent-browser": {
      "type": "local",
      "command": ["bun", "/home/YOU/agent-browser/server/server.js"],
      "enabled": true
    }
  }
}
```

**Codex** (`~/.codex/config.toml`)
```toml
[mcp_servers.agent-browser]
command = "bun"
args = ["/home/YOU/agent-browser/server/server.js"]
tool_timeout_sec = 90
```

**Antigravity** (`~/.gemini/antigravity/mcp_config.json`), **Gemini CLI**
(`~/.gemini/settings.json`), **Cursor** (`~/.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "agent-browser": { "command": "bun", "args": ["/home/YOU/agent-browser/server/server.js"] }
  }
}
```

**Claude Code**
```bash
claude mcp add agent-browser -- bun /home/YOU/agent-browser/server/server.js
```

MCP tools: `browser_tabs`, `browser_new_tab`, `browser_select_tab`, `browser_close_tab`,
`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_press_key`,
`browser_select`, `browser_hover`, `browser_scroll`, `browser_get_text`, `browser_wait`,
`browser_eval`, `browser_screenshot`.

---

## Several agents at once

You can run several agents at the same time (for example OpenCode and Codex, or two sessions).
The first one starts the hub and the others connect through it. If that agent exits, another
one takes over. Each session has **its own current tab**, so they don't get in each other's way.

---

## Notes and limitations

- **Debugging bar:** clicks and key presses are sent as real input events through the browser's
  debugger API, so the browser shows *"Agent Browser started debugging this browser"*. This bar
  is expected. If you close it, the extension falls back to plain DOM events, which some sites
  ignore.
- **One browser at a time:** if the extension is enabled in two browsers at once, they take turns
  connecting. Keep it enabled in only one browser.
- **Firefox is not supported** (it lacks the debugger API used here).
- **Only the main page is read.** Content inside iframes (some embedded forms, captchas) is not
  included in snapshots.
- **Windows:** the CLI should work under WSL or Git Bash, but `install.sh` is written for
  Linux and macOS.
- **Port:** the hub uses `127.0.0.1:18765`. To change it, set `AGENT_BROWSER_PORT` and change
  `PORT` in `extension/background.js`.

## Security

- The hub listens on **127.0.0.1 only**, so other computers cannot reach it.
- Connections from **web pages are refused**. A browser always sends an `Origin` header, and
  only `chrome-extension://` origins (and local programs without an Origin) are accepted.
- Any program running on your computer can use the hub, just as it could control your browser
  in other ways.
- **The agent acts as you, in your logged-in browser.** Weaker models make mistakes. Watch what
  it does, especially on sites with payments, email or admin rights.

## Development

```
extension/          Chrome MV3 extension (background.js does all browser work)
server/server.js    hub + MCP server (stdio); `--daemon` runs the hub alone
server/cli.js       the `agent-browser` command
install.sh          installer
test/run-e2e.sh     end-to-end test with headless Chromium + the extension
```

Run the end-to-end test (needs a Chromium build that allows `--load-extension`; branded Chrome
doesn't):

```bash
CHROMIUM=$(which chromium) test/run-e2e.sh
```

## License

MIT
