#!/usr/bin/env bun
// Agent Browser: an MCP server (stdio) that lets ANY MCP-capable agent CLI (OpenCode,
// Codex, Gemini CLI, Antigravity, Claude Code, Cursor, ...) drive your real browser
// through the "Agent Browser" extension, over a localhost WebSocket.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebSocket, WebSocketServer } from "ws";
import { TOOLS, prepareInput, saveFiles } from "./tools.js";

const PORT = Number(process.env.AGENT_BROWSER_PORT || 18765);
const log = (...a) => console.error("[agent-browser]", ...a); // stdout is reserved for MCP

// ---------------------------------------------------------------- bridge
// The first process to start becomes the HUB: it owns the port, and the extension
// connects to it. Any later process (another CLI / another session) becomes a PEER:
// it connects to the hub, which relays its calls to the extension. If the hub exits,
// a peer takes over. So any number of agent CLIs can share one browser.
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
    maxPayload: 256 * 1024 * 1024,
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
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg.type === "ping" || msg.type === "hello") return;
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
  const sock = new WebSocket(`ws://127.0.0.1:${PORT}`, { maxPayload: 256 * 1024 * 1024 });
  sock.on("open", () => {
    role = "peer";
    hubSock = sock;
    log("connected to hub as peer");
  });
  sock.on("message", (data) => {
    try {
      settle(JSON.parse(data));
    } catch {}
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

// Permission prompts wait for the user, so allow plenty of time.
async function call(method, params = {}, timeout = 360000) {
  await waitForExtension();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out waiting for the browser (${params.name || method})`));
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
const server = new McpServer({ name: "agent-browser", version: "2.0.0" });

for (const [name, def] of Object.entries(TOOLS)) {
  server.registerTool(name, { description: def.description, inputSchema: def.input }, async (args) => {
    try {
      const input = prepareInput(name, args ?? {});
      const r = saveFiles(await call("tool", { name, input }));
      return { content: r.content.length ? r.content : [{ type: "text", text: "Done." }], isError: !!r.isError };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: `Error: ${e.message}` }] };
    }
  });
}

if (DAEMON) await new Promise(() => {}); // no MCP in daemon mode
await server.connect(new StdioServerTransport());
// Exit together with the agent CLI, otherwise the open sockets would keep us (and the port) alive.
const bye = () => process.exit(0);
process.stdin.on("end", bye);
process.stdin.on("close", bye);
server.server.onclose = bye;
log("MCP server ready");
