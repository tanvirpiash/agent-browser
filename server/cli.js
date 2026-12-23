#!/usr/bin/env bun
// `agent-browser` shell command: lets any agent CLI drive the browser with no config,
// just by running shell commands. Starts a background hub automatically when needed.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

const PORT = Number(process.env.AGENT_BROWSER_PORT || 18765);
const CLIENT = process.env.AGENT_BROWSER_NAME || "cli";

const HELP = `agent-browser - control the user's real web browser (Brave/Chrome) from the shell.

Workflow: open/go to a page -> "snapshot" to read it -> act on [ref] numbers -> snapshot again.
Refs change whenever the page changes, so always take a fresh snapshot before acting.

Commands:
  agent-browser tabs                       list tabs (current:true = the tab commands act on)
  agent-browser open <url>                 open url in a new tab, make it current
  agent-browser tab <tabId>                switch current tab
  agent-browser close [tabId]              close tab (default current)
  agent-browser go <url|back|forward|reload>   navigate the current tab
  agent-browser snapshot [--viewport] [--max N]  page text with [ref] numbers for clickable things
  agent-browser text [--max N]             plain visible text of the page
  agent-browser click <ref> [--double]     click element
  agent-browser click-xy <x> <y>           click at viewport coordinates
  agent-browser type <ref> <text> [--submit] [--append]   type into a field (clears first unless --append)
  agent-browser key <key>                  press key: Enter, Tab, Escape, ArrowDown, Control+a ...
  agent-browser select <ref> <option>      choose an option in a dropdown
  agent-browser hover <ref>
  agent-browser scroll [up|down|top|bottom|<ref>] [pixels]
  agent-browser wait <text> [seconds]      wait until text appears
  agent-browser sleep <seconds>
  agent-browser eval <javascript>          run JS in the page, print the result
  agent-browser screenshot [file.jpg]      save a screenshot, print its path
`;

function parse(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--max") flags.max = Number(argv[++i]);
    else if (a.startsWith("--")) flags[a.slice(2)] = true;
    else pos.push(a);
  }
  return { cmd: pos.shift(), pos, flags };
}

function toRequest({ cmd, pos, flags }) {
  const n = (v, what) => {
    const x = Number(v);
    if (v === undefined || Number.isNaN(x)) throw new Error(`Missing/invalid ${what}. Run: agent-browser help`);
    return x;
  };
  switch (cmd) {
    case "tabs": return ["tabs", {}];
    case "open": return ["newTab", { url: pos[0] }];
    case "tab": return ["selectTab", { tabId: n(pos[0], "tabId") }];
    case "close": return ["closeTab", pos[0] ? { tabId: n(pos[0], "tabId") } : {}];
    case "go": case "navigate": return ["navigate", { url: pos[0] ?? "reload" }];
    case "snapshot": return ["snapshot", { viewportOnly: !!flags.viewport, maxChars: flags.max }];
    case "text": return ["getText", { maxChars: flags.max }];
    case "click": return ["click", { ref: n(pos[0], "ref"), double: !!flags.double }];
    case "click-xy": return ["click", { x: n(pos[0], "x"), y: n(pos[1], "y"), double: !!flags.double }];
    case "type": return ["type", { ref: n(pos[0], "ref"), text: pos.slice(1).join(" "), submit: !!flags.submit, clear: !flags.append }];
    case "key": case "press": return ["pressKey", { key: pos[0] }];
    case "select": return ["select", { ref: n(pos[0], "ref"), option: pos.slice(1).join(" ") }];
    case "hover": return ["hover", { ref: n(pos[0], "ref") }];
    case "scroll": {
      const d = pos[0] ?? "down";
      if (/^\d+$/.test(d)) return ["scroll", { ref: Number(d) }];
      return ["scroll", { direction: d, amount: pos[1] ? Number(pos[1]) : 0 }];
    }
    case "wait": return ["wait", { text: pos[0], seconds: pos[1] ? Number(pos[1]) : 10 }];
    case "sleep": return ["wait", { seconds: n(pos[0], "seconds") }];
    case "eval": return ["eval", { expression: pos.join(" ") }];
    case "screenshot": return ["screenshot", {}];
    default: return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tryConnect() {
  return new Promise((resolve) => {
    const s = new WebSocket(`ws://127.0.0.1:${PORT}`);
    s.once("open", () => resolve(s));
    s.once("error", () => resolve(null));
  });
}

async function connectHub() {
  let s = await tryConnect();
  if (s) return s;
  // no hub running: start the background daemon
  const child = spawn(process.execPath, [new URL("./server.js", import.meta.url).pathname, "--daemon"], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await sleep(150);
    if ((s = await tryConnect())) return s;
  }
  throw new Error("Could not start the agent-browser background hub.");
}

async function main() {
  const args = parse(process.argv.slice(2));
  if (!args.cmd || ["help", "-h", "--help"].includes(args.cmd)) return console.log(HELP);
  const req = toRequest(args);
  if (!req) throw new Error(`Unknown command "${args.cmd}". Run: agent-browser help`);
  const [method, params] = req;

  const sock = await connectHub();
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for the browser")), 90000);
    sock.on("message", (d) => {
      const m = JSON.parse(d);
      if (m.id !== 1) return;
      clearTimeout(timer);
      m.error ? reject(new Error(m.error)) : resolve(m.result);
    });
    sock.on("close", () => reject(new Error("Connection to the browser hub closed")));
    sock.send(JSON.stringify({ id: 1, method, params: { ...params, _client: CLIENT } }));
  });
  sock.close();

  if (method === "screenshot") {
    const file = args.pos[0] || join(tmpdir(), `agent-browser-${Date.now()}.jpg`);
    writeFileSync(file, Buffer.from(result.data, "base64"));
    return console.log(`Saved screenshot: ${file}`);
  }
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
);
