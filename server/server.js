#!/usr/bin/env bun
// Agent Browser: an MCP server (stdio) that lets ANY MCP-capable agent CLI (OpenCode,
// Codex, Gemini CLI, Antigravity, Claude Code, Cursor, ...) drive your real browser
// through the "Agent Browser" extension, over a localhost WebSocket.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

const PORT = Number(process.env.AGENT_BROWSER_PORT || 18765);
const log = (...a) => console.error("[agent-browser]", ...a); // stdout is reserved for MCP

// ---------------------------------------------------------------- bridge
// The first MCP server process to start becomes the HUB: it owns the port, and the
// extension connects to it. Any later process (another CLI / another session) becomes
// a PEER: it connects to the hub, which relays its calls to the extension. If the hub
// exits, a peer takes over. So any number of agent CLIs can share one browser.
const CLIENT = `${process.env.AGENT_BROWSER_NAME || "agent"}-${process.pid}`;
let role = null; // "hub" | "peer"
let ext = null; // hub: extension socket
let hubSock = null; // peer: socket to hub
let nextId = 1;
const pending = new Map(); // local calls
const routes = new Map(); // hub: forwarded id -> { peer, id }

function settle(msg) {
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  clearTimeout(p.timer);
  msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.result);
}
function failAll(reason) {
  for (const [id] of pending) settle({ id, error: reason });
}

function becomeHub() {
  const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: PORT,
    // Web pages always send an Origin header, so they are refused. Allowed: the
    // extension (chrome-extension://) and local peer processes (no Origin).
    verifyClient: ({ origin }) => !origin || origin.startsWith("chrome-extension://"),
  });
  wss.on("listening", () => {
    role = "hub";
    log(`hub listening on ws://127.0.0.1:${PORT}`);
  });
  wss.on("error", (e) => {
    if (e.code === "EADDRINUSE") return DAEMON ? process.exit(0) : becomePeer();
    log("hub error:", e.message);
  });
  wss.on("connection", (sock, req) => {
    const isExt = !!req.headers.origin;
    if (isExt) {
      if (ext) ext.close();
      ext = sock;
      log("extension connected");
    }
    sock.on("message", async (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg.type === "ping") return;
      if (isExt) {
        const r = routes.get(msg.id);
        if (r) {
          routes.delete(msg.id);
          if (r.peer.readyState === 1) r.peer.send(JSON.stringify({ ...msg, id: r.id }));
        } else settle(msg);
        return;
      }
      // a peer asks us to run something
      globalThis.__touch?.();
      try {
        await waitForExtension();
        const gid = nextId++;
        routes.set(gid, { peer: sock, id: msg.id });
        ext.send(JSON.stringify({ ...msg, id: gid }));
      } catch (e) {
        sock.send(JSON.stringify({ id: msg.id, error: e.message }));
      }
    });
    sock.on("close", () => {
      if (isExt && ext === sock) {
        ext = null;
        log("extension disconnected");
        failAll("Browser extension disconnected");
        for (const [gid, r] of routes) {
          routes.delete(gid);
          if (r.peer.readyState === 1) r.peer.send(JSON.stringify({ id: r.id, error: "Browser extension disconnected" }));
        }
      }
      if (!isExt) for (const [gid, r] of routes) if (r.peer === sock) routes.delete(gid);
    });
  });
}

function becomePeer() {
  role = null;
  const sock = new WebSocket(`ws://127.0.0.1:${PORT}`);
  sock.on("open", () => {
    role = "peer";
    hubSock = sock;
    log("connected to hub as peer");
  });
  sock.on("message", (data) => {
    try { settle(JSON.parse(data)); } catch {}
  });
  sock.on("error", () => {});
  sock.on("close", () => {
    if (hubSock === sock) {
      hubSock = null;
      failAll("Lost connection to the browser hub, retry the action");
    }
    role = null;
    // hub went away: try to take over (random delay so peers don't race)
    setTimeout(becomeHub, 200 + Math.random() * 800);
  });
}

async function waitForExtension(ms = 35000) {
  const end = Date.now() + ms;
  for (;;) {
    if (role === "hub" && ext?.readyState === 1) return;
    if (role === "peer" && hubSock?.readyState === 1) return;
    if (Date.now() > end)
      throw new Error(
        "Browser extension is not connected. Make sure the browser is open and the 'Agent Browser' extension is enabled (click its icon -> Reconnect)."
      );
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function call(method, params = {}, timeout = 60000) {
  await waitForExtension();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out waiting for browser (${method})`));
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    const msg = JSON.stringify({ id, method, params: { ...params, _client: CLIENT } });
    (role === "hub" ? ext : hubSock).send(msg);
  });
}

const DAEMON = process.argv.includes("--daemon");
if (DAEMON) {
  // Background hub for the `agent-browser` shell command. Exits after 30 min unused.
  let last = Date.now();
  const touch = () => (last = Date.now());
  setInterval(() => Date.now() - last > 30 * 60e3 && process.exit(0), 60e3);
  globalThis.__touch = touch;
}
becomeHub();

// ---------------------------------------------------------------- MCP tools
const server = new McpServer({ name: "agent-browser", version: "1.0.0" });

const text = (t) => ({ content: [{ type: "text", text: typeof t === "string" ? t : JSON.stringify(t, null, 2) }] });

function tool(name, description, shape, handler) {
  server.registerTool(name, { description, inputSchema: shape }, async (args) => {
    try {
      return await handler(args ?? {});
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: `Error: ${e.message}` }] };
    }
  });
}

const simple = (method) => async (args) => text(await call(method, args));

tool(
  "browser_tabs",
  "List open browser tabs. The tab marked current:true is the one all other browser_* tools act on (each agent session has its own current tab).",
  {},
  simple("tabs")
);
tool(
  "browser_new_tab",
  "Open a new tab (optionally at a URL) and make it the current tab.",
  { url: z.string().optional().describe("URL to open") },
  simple("newTab")
);
tool(
  "browser_select_tab",
  "Make a tab the current tab (and bring it to front).",
  { tabId: z.number().describe("Tab id from browser_tabs") },
  simple("selectTab")
);
tool("browser_close_tab", "Close a tab.", { tabId: z.number().optional().describe("Defaults to the current tab") }, simple("closeTab"));
tool(
  "browser_navigate",
  "Go to a URL in the current tab, or use 'back', 'forward', 'reload'. Waits for the page to load.",
  { url: z.string().describe("Full URL, or 'back' | 'forward' | 'reload'") },
  simple("navigate")
);
tool(
  "browser_snapshot",
  "Read the current page as text. Interactive elements are listed as [ref] role \"name\". " +
    "Use the ref numbers with browser_click / browser_type / browser_select. ALWAYS take a new snapshot after the page changes; old refs become invalid.",
  {
    viewportOnly: z.boolean().optional().describe("Only include what is visible on screen (smaller output)"),
    maxChars: z.number().optional().describe("Max characters to return (default 25000)"),
  },
  simple("snapshot")
);
tool(
  "browser_click",
  "Click an element by its ref from browser_snapshot (or at x,y viewport coordinates).",
  {
    ref: z.number().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    double: z.boolean().optional().describe("Double click"),
  },
  simple("click")
);
tool(
  "browser_type",
  "Type text into an input/textarea/editable element by ref. Clears it first unless clear=false. Set submit=true to press Enter afterwards.",
  {
    ref: z.number(),
    text: z.string(),
    clear: z.boolean().optional(),
    submit: z.boolean().optional(),
  },
  simple("type")
);
tool(
  "browser_press_key",
  "Press a key on the focused element, e.g. Enter, Tab, Escape, Backspace, ArrowDown, PageDown, or a combo like Control+a.",
  { key: z.string() },
  simple("pressKey")
);
tool(
  "browser_select",
  "Choose an option in a <select> dropdown by its visible text or value.",
  { ref: z.number(), option: z.string() },
  simple("select")
);
tool("browser_hover", "Move the mouse over an element by ref.", { ref: z.number() }, simple("hover"));
tool(
  "browser_scroll",
  "Scroll the page (direction up/down/top/bottom) or scroll an element into view (ref).",
  {
    direction: z.enum(["up", "down", "top", "bottom"]).optional(),
    ref: z.number().optional(),
    amount: z.number().optional().describe("Pixels, default ~80% of the screen"),
  },
  simple("scroll")
);
tool(
  "browser_get_text",
  "Get the plain visible text of the page (no refs). Good for reading articles/results.",
  { maxChars: z.number().optional() },
  simple("getText")
);
tool(
  "browser_wait",
  "Wait for some text to appear on the page, or just wait a number of seconds.",
  { text: z.string().optional(), seconds: z.number().optional().describe("Max wait / plain wait, default 10") },
  async (args) => text(await call("wait", args, ((args.seconds ?? 10) + 5) * 1000))
);
tool(
  "browser_eval",
  "Run a JavaScript expression in the page and return its (JSON) result. Use for things the other tools cannot do.",
  { expression: z.string() },
  simple("eval")
);
tool(
  "browser_screenshot",
  "Take a screenshot of the visible part of the current tab. Only useful if your model can see images.",
  {},
  async () => {
    const r = await call("screenshot");
    return { content: [{ type: "image", data: r.data, mimeType: r.mimeType }] };
  }
);

if (DAEMON) await new Promise(() => {}); // no MCP in daemon mode
await server.connect(new StdioServerTransport());
// Exit together with the agent CLI, otherwise the open sockets would keep us (and the port) alive.
const bye = () => process.exit(0);
process.stdin.on("end", bye);
process.stdin.on("close", bye);
server.server.onclose = bye;
log("MCP server ready");
