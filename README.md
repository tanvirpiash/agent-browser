# Agent Browser

**Let any AI coding agent control your real browser, with any model and no account.**

Browser extensions like *Claude in Chrome* let an AI navigate websites, click, type and fill
forms for you, but they only work with their own app and their own login. **Agent Browser**
does the same for **any** agent CLI (OpenCode, Codex, Antigravity, Gemini CLI, aider,
Claude Code, Cursor, and others) and **any** model, including free and local ones.

It has the same browser tools as Claude in Chrome, with the same names and inputs (`computer`,
`read_page`, `find`, `form_input`, `navigate`, `browser_batch`, ...), so prompts written for
it work here too. It also has the same safety features: the agent works in its own tab group,
asks before acting on a new site, shows a glowing border and a **Stop** button while it works,
and never sees the values of password fields.

It works in two ways:

- **As a shell command** (`agent-browser`). This needs **no configuration** in your agent:
  every agent that can run shell commands can use it.
- **As an MCP server** (optional). The agent gets native tools with the Claude in Chrome names.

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
3. The agent reads the page as **text**: an accessibility tree with an id (`ref_N`) on every
   element. Any text-only model can therefore use it, and no vision model is needed (models
   that can see images can use screenshots and coordinates too):

```
URL: https://example.com/login
Title: Sign in
Viewport: 1280x720, scroll 0,0 of 1280x900

heading "Sign in" [ref_1] level=1
form [ref_2]
 textbox "Email" [ref_3] type="email"
 textbox "Password" [ref_4] type="password"
 checkbox "Remember me" [ref_5] type="checkbox" (unchecked)
 button "Sign in" [ref_6]
link "Forgot password?" [ref_7] href="/reset"
```

The agent then runs `agent-browser type ref_3 me@mail.com` or `agent-browser click ref_6`, and
so on. A ref stays valid as long as its element is on the page.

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

The extension icon shows a green **ON** badge while the hub is running. Click the icon for the
settings: permission mode, allowed and blocked sites, the visual indicator, "Let agent use this
tab" and "Stop agents".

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
| `agent-browser tabs [--all]` | The agent's tabs (`current: true` = the tab commands act on); `--all`: every tab |
| `agent-browser open <url>` | Open a URL in a new tab of the agent's tab group |
| `agent-browser tab <tabId>` | Make a tab current (one of your tabs is added to the agent's group) |
| `agent-browser close [tabId]` | Close a tab |
| `agent-browser go <url\|back\|forward\|reload> [--force]` | Navigate (`--force`: leave even with unsaved changes) |
| `agent-browser snapshot [-i] [--depth N] [--ref ref_N]` | Accessibility tree with `ref_N` ids (`-i`: only controls on screen) |
| `agent-browser find <description>` | Best matching elements, e.g. `find "search box"` |
| `agent-browser text` | Plain text of the page (main content first) |
| `agent-browser screenshot [file] [--scale S]` | Save a screenshot |
| `agent-browser zoom <x0> <y0> <x1> <y1> [file]` | Magnified screenshot of a region |
| `agent-browser click <ref \| x y> [--right\|--double\|--triple] [--mod ctrl]` | Click |
| `agent-browser hover <ref \| x y>` | Hover |
| `agent-browser type [ref] <text> [--submit] [--append]` | Type (with a ref: replace that field's text) |
| `agent-browser fill <ref> <value>` / `select <ref> <option>` / `check <ref>` / `uncheck <ref>` | Set form fields directly |
| `agent-browser key <keys...> [--repeat N]` | Keys: `Enter`, `Tab`, `Escape`, `ctrl+a Delete`, `shift+Tab`, ... |
| `agent-browser scroll [up\|down\|left\|right] [ticks]` / `scroll <ref>` / `scroll top\|bottom` | Scroll |
| `agent-browser drag <x1> <y1> <x2> <y2>` | Drag with the mouse |
| `agent-browser hold <ref \| x y> <seconds>` | Press and hold |
| `agent-browser upload <ref> <file...>` | Put local files into a file input |
| `agent-browser upload-image <imageId> <ref \| x y>` | Upload or drop a screenshot |
| `agent-browser eval <javascript>` | Run JavaScript in the page (top-level `await` works) |
| `agent-browser console [--pattern RE] [--errors]` | Console messages and errors |
| `agent-browser network [--filter TEXT]` | Network requests |
| `agent-browser wait <text> [seconds]` / `sleep <seconds>` | Wait for text / wait |
| `agent-browser resize <width> <height>` | Resize the window |
| `agent-browser gif start\|stop\|clear` / `gif export [file.gif] [--download]` | Record the agent's actions as a GIF |
| `agent-browser page-tools` / `page-tool <name> [json]` | Tools the web page offers to agents (WebMCP) |
| `agent-browser plan --domain site.com --step "..."` | Ask the user to approve a plan |
| `agent-browser batch '<json>'` | Several tool calls in one go |
| `agent-browser call <tool> '<json>'` | Call any MCP tool by name (`agent-browser tools` lists them) |

Add `--tab <tabId>` to any command to act on a specific tab.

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

MCP tools (same names and inputs as Claude in Chrome):

| Tool | What it does |
|---|---|
| `tabs_context_mcp`, `tabs_create_mcp`, `tabs_close_mcp` | The agent's own tab group |
| `navigate` | Go to a URL, or back / forward / reload |
| `computer` | Mouse and keyboard: left/right/double/triple click, hover, type, key, scroll, scroll_to, drag, wait, screenshot, zoom |
| `read_page` | Accessibility tree with `ref_N` ids (filter, depth, ref_id) |
| `find` | Find elements by description (keyword search, no AI needed) |
| `form_input` | Set inputs, selects, checkboxes |
| `get_page_text` | Plain text of the page |
| `javascript_tool` | Run JavaScript in the page |
| `read_console_messages`, `read_network_requests` | Debugging |
| `file_upload`, `upload_image` | Upload local files or screenshots |
| `resize_window` | Resize the window |
| `gif_creator` | Record actions as an animated GIF (saved to a local file) |
| `browser_batch` | Several tool calls in one round trip |
| `browser_press_and_hold` | Press and hold |
| `list_page_tools`, `call_page_tool` | Tools the web page offers to agents (WebMCP) |
| `update_plan` | Ask the user to approve a plan (sites + steps) |

Screenshots and exported GIFs that MCP tools produce are saved under your temp folder
(`/tmp/agent-browser/`), and the path is returned.

---

## Several agents at once

You can run several agents at the same time (for example OpenCode and Codex, or two sessions).
The first one starts the hub and the others connect through it. If that agent exits, another
one takes over. Each MCP session gets **its own tab group** (all `agent-browser` shell commands
share one), so they don't get in each other's way. An agent can only use the tabs of its own
group; use `agent-browser tab <tabId>` or the popup's "Let agent use this tab" to give it one of yours.

---

## Permissions and safety

- **Ask before acting (default).** The first time an agent acts on a site, a small window asks
  you: *Allow for this session*, *Always allow* or *Decline*. The agent waits for your answer
  (up to 2 minutes). An agent can also show you a plan (`update_plan`: the sites and steps) to
  approve in one go. Switch to **Act without asking** in the popup for unattended agents.
- **Blocked sites.** Sites on the blocked list (popup) can never be used by an agent.
- **Visual indicator.** While an agent works in a tab, the tab has an orange glowing border, an
  animated cursor shows where it clicks, and a **Stop** button appears at the bottom. The popup's
  "Stop agents" button and the shortcut `Ctrl+Shift+.` (`Cmd+Shift+.` on Mac) also stop it. The
  agent's running action is cancelled and it is told that you stopped it.
- **Passwords.** Values of password fields (and card numbers, one-time codes) are never shown to
  the agent. Secrets in URLs (token, key, auth, ...) are shown as `REDACTED` in network logs.
- **Hide secrets in JavaScript results (on by default).** A malicious page could hide text that
  tells the agent to run `document.cookie` and send your login somewhere. So when
  `javascript_tool` / `agent-browser eval` returns something that looks like a secret (cookies,
  JWT login tokens, API keys, Bearer headers, fields named `password`, `token`, `session`, ...),
  the agent gets `[BLOCKED: ...]` instead. Ordinary values (URLs, versions, text) pass through.
  If it gets in the way (for example when you debug your own site's auth), turn it off in the popup.
- **Dialogs.** Alerts and confirms are accepted automatically (the agent is told), prompts are
  dismissed, and a "Leave site?" dialog stops a navigation unless the agent passes `force`.

---

## Notes and limitations

- **Debugging bar:** clicks and key presses are sent as real input events through the browser's
  debugger API, so the browser shows *"Agent Browser started debugging this browser"*. This bar
  is expected. If you close it, the extension falls back to plain DOM events, which some sites
  ignore.
- **One browser at a time:** if the extension is enabled in two browsers at once, they take turns
  connecting. Keep it enabled in only one browser.
- **Firefox is not supported** (it lacks the debugger API used here).
- **Iframes:** same-origin iframes are read and can be clicked. Cross-origin iframes (some
  embedded forms, captchas) are not included in snapshots; use screenshots and coordinates.
- **`find` is a keyword search,** not an AI: it ranks elements by their names, labels,
  placeholders and roles. Use words that appear on the page.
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
extension/background.js       connection to the hub, Stop, popup/prompt messages
extension/bg/tools.js         all browser tools
extension/bg/cdp.js           debugger: input events, console, network, dialogs
extension/bg/state.js         sessions + tab groups, settings, permission prompts
extension/bg/gif.js           GIF encoder
extension/content/page.js     in-page: accessibility tree, find, form input, page text
extension/content/indicator.js  glowing border, cursor, Stop button
extension/ui/                 popup and permission prompt
server/tools.js               MCP tool definitions (shared with the CLI)
server/server.js              hub + MCP server (stdio); `--daemon` runs the hub alone
server/cli.js                 the `agent-browser` command
install.sh                    installer
test/run-e2e.sh               end-to-end test with headless Chromium + the extension
```

Run the end-to-end test (needs a Chromium build that allows `--load-extension`; branded Chrome
doesn't):

```bash
CHROMIUM=$(which chromium) test/run-e2e.sh
```

## License

MIT
