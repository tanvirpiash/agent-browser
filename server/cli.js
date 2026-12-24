#!/usr/bin/env bun
// `agent-browser` shell command: lets any agent CLI drive the browser with no config,
// just by running shell commands. Starts a background hub automatically when needed.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { WebSocket } from "ws";
import { TOOLS, outDir, prepareInput, saveFiles } from "./tools.js";

const PORT = Number(process.env.AGENT_BROWSER_PORT || 18765);
const CLIENT = process.env.AGENT_BROWSER_NAME || "cli";

const HELP = `agent-browser - control the user's real web browser (Brave/Chrome) from the shell.

The agent works in its own tab group. Workflow: open a page -> "snapshot" (or "find") to
read it -> act on the [ref_N] ids -> read again. A ref stays valid while its element exists.

Tabs
  tabs [--all]                       this agent's tabs (--all: every browser tab)
  open <url>                         open url in a new tab of the agent's group
  tab <tabId>                        make a tab current (a user's tab is added to the group)
  close [tabId]                      close a tab (default: current)
  go <url|back|forward|reload> [--force]   navigate (--force: leave even with unsaved changes)

Read
  snapshot [-i] [--depth N] [--ref ref_N] [--max N]
                                     page as an accessibility tree with [ref_N] ids
                                     (-i: only interactive elements on screen)
  find <description>                 best matching elements, e.g. find "search box"
  text [--max N]                     the page's plain text (main content first)
  screenshot [file] [--scale S]      save a screenshot (prints path and imageId)
  zoom <x0> <y0> <x1> <y1> [file]    screenshot of a region, magnified
  console [--pattern RE] [--errors] [--clear] [--limit N]   console messages
  network [--filter TEXT] [--clear] [--limit N]             network requests

Act  (<target> = a ref like ref_12, or screenshot coordinates "x y")
  click <target> [--right|--double|--triple] [--mod ctrl+shift]
  hover <target>
  type [ref] <text> [--submit] [--append]   with ref: focus that field and replace its text
                                     (--append keeps it); without: type at the focus
  fill <ref> <value>                 set a form field directly
  select <ref> <option>              choose a dropdown option (text or value)
  check <ref> | uncheck <ref>
  key <keys...> [--repeat N]         e.g. key Enter | key ctrl+a Delete | key Tab --repeat 3
  scroll [up|down|left|right] [ticks] [--at x y]   | scroll <ref> | scroll top|bottom
  drag <x1> <y1> <x2> <y2>
  hold <target> <seconds>            press and hold
  upload <ref> <file...>             put local files into a file input
  upload-image <imageId> <target> [--name f.png]   upload a screenshot
  eval <javascript>                  run JS in the page (top-level await ok), print the result
  wait <text> [seconds]              wait until text appears (default 10 s)
  sleep <seconds>
  resize <width> <height>            resize the browser window

Record
  gif start | gif stop | gif clear
  gif export [file.gif] [--download] [--no-clicks] [--no-labels] [--no-progress] [--no-watermark] [--quality N]

Page tools (WebMCP)
  page-tools                         tools the web page offers to agents
  page-tool <name> [json-input]      run one

Other
  plan --domain a.com [--domain b.com] --step "..." [--step "..."]   ask the user to approve a plan
  batch '<json [{"name":..,"input":..}, ...]>'   several tool calls in one go
  call <tool> ['<json input>']       call any tool by its MCP name (see: tools)
  tools                              list tool names

Options: --tab <tabId> acts on that tab instead of the current one.
Permissions: the first time the agent acts on a site, the browser asks the user (unless the
extension is set to "Act without asking"). If the user declines, stop and ask them.
`;

// ---------------------------------------------------------------- arguments
const VALUE_FLAGS = new Set(["max", "depth", "ref", "scale", "pattern", "limit", "filter", "tab", "mod", "repeat", "name", "domain", "step", "quality"]);

function parse(argv) {
  const flags = { domain: [], step: [] };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-i") flags.interactive = true;
    else if (a === "--at") flags.at = [Number(argv[++i]), Number(argv[++i])];
    else if (a.startsWith("--") && a.length > 2) {
      let [k, v] = a.slice(2).split("=", 2);
      if (VALUE_FLAGS.has(k)) {
        v ??= argv[++i];
        if (Array.isArray(flags[k])) flags[k].push(v);
        else flags[k] = v;
      } else flags[k] = v ?? true;
    } else pos.push(a);
  }
  return { cmd: pos.shift(), pos, flags };
}

const num = (v, what) => {
  const x = Number(v);
  if (v === undefined || v === "" || Number.isNaN(x)) throw new Error(`Missing or invalid ${what}. Run: agent-browser help`);
  return x;
};
const isRef = (v) => /^ref_\d+$/.test(String(v ?? ""));
const asRef = (v) => {
  if (!isRef(v)) throw new Error(`"${v ?? ""}" is not a ref. Refs look like ref_12 (from snapshot or find).`);
  return String(v);
};
// "<ref>" or "<x> <y>" -> { ref } | { coordinate }, and how many args were used
function target(pos, i = 0) {
  const a = pos[i], b = pos[i + 1];
  if (a !== undefined && b !== undefined && /^-?\d+(\.\d+)?$/.test(a) && /^-?\d+(\.\d+)?$/.test(b) && !/^ref_/.test(a))
    return [{ coordinate: [Number(a), Number(b)] }, 2];
  if (a === undefined) throw new Error("Missing target: give a ref (ref_12) or coordinates (x y).");
  return [{ ref: asRef(a) }, 1];
}
const json = (s, what) => {
  try {
    return JSON.parse(s);
  } catch (e) {
    throw new Error(`Invalid JSON for ${what}: ${e.message}`);
  }
};
const modKey = process.platform === "darwin" ? "cmd" : "ctrl";

// -> { name, input, save? }
function toCall({ cmd, pos, flags }) {
  const tab = flags.tab !== undefined ? { tabId: num(flags.tab, "--tab") } : {};
  const C = (input) => ({ name: "computer", input: { ...input, ...tab } });
  switch (cmd) {
    case "tabs":
      return flags.all ? { name: "_all_tabs", input: {} } : { name: "tabs_context_mcp", input: {} };
    case "open":
      return {
        name: "browser_batch",
        input: { actions: [{ name: "tabs_create_mcp", input: {} }, { name: "navigate", input: { url: pos[0] ?? "about:blank" } }] },
        quiet: 1,
      };
    case "tab":
      return { name: "_use_tab", input: { tabId: num(pos[0], "tabId") } };
    case "close":
      return { name: "tabs_close_mcp", input: pos[0] ? { tabId: num(pos[0], "tabId") } : {} };
    case "go":
      return { name: "navigate", input: { url: pos[0] ?? "reload", force: !!flags.force, ...tab } };
    case "snapshot":
      return {
        name: "read_page",
        input: {
          filter: flags.interactive || flags.interactive === "" ? "interactive" : "all",
          ...(flags.depth ? { depth: num(flags.depth, "--depth") } : {}),
          ...(flags.ref ? { ref_id: asRef(flags.ref) } : {}),
          ...(flags.max ? { max_chars: num(flags.max, "--max") } : {}),
          ...tab,
        },
      };
    case "find":
      return { name: "find", input: { query: pos.join(" "), ...tab } };
    case "text":
      return { name: "get_page_text", input: { ...(flags.max ? { max_chars: num(flags.max, "--max") } : {}), ...tab } };
    case "screenshot":
      return { ...C({ action: "screenshot", ...(flags.scale ? { scale: num(flags.scale, "--scale") } : {}) }), save: pos[0] };
    case "zoom":
      return { ...C({ action: "zoom", region: [0, 1, 2, 3].map((i) => num(pos[i], "region x0 y0 x1 y1")) }), save: pos[4] };
    case "console":
      return {
        name: "read_console_messages",
        input: { pattern: flags.pattern, onlyErrors: !!flags.errors, clear: !!flags.clear, ...(flags.limit ? { limit: num(flags.limit, "--limit") } : {}), ...tab },
      };
    case "network":
      return { name: "read_network_requests", input: { urlPattern: flags.filter, clear: !!flags.clear, ...(flags.limit ? { limit: num(flags.limit, "--limit") } : {}), ...tab } };
    case "click": {
      const [t] = target(pos);
      const action = flags.right ? "right_click" : flags.double ? "double_click" : flags.triple ? "triple_click" : "left_click";
      return C({ action, ...t, ...(flags.mod ? { modifiers: flags.mod } : {}) });
    }
    case "hover":
      return C({ action: "hover", ...target(pos)[0] });
    case "type": {
      if (pos.length >= 2 && isRef(pos[0])) {
        const ref = asRef(pos[0]);
        const actions = [{ name: "computer", input: { action: "left_click", ref, ...tab } }];
        if (!flags.append) actions.push({ name: "computer", input: { action: "key", text: `${modKey}+a Delete`, ...tab } });
        actions.push({ name: "computer", input: { action: "type", text: pos.slice(1).join(" "), ...tab } });
        if (flags.submit) actions.push({ name: "computer", input: { action: "key", text: "Enter", ...tab } });
        return { name: "browser_batch", input: { actions }, quiet: 1 };
      }
      const text = pos.join(" ");
      if (!flags.submit) return C({ action: "type", text });
      return {
        name: "browser_batch",
        input: { actions: [{ name: "computer", input: { action: "type", text, ...tab } }, { name: "computer", input: { action: "key", text: "Enter", ...tab } }] },
        quiet: 1,
      };
    }
    case "fill":
      return { name: "form_input", input: { ref: asRef(pos[0]), value: pos.slice(1).join(" "), ...tab } };
    case "select":
      return { name: "form_input", input: { ref: asRef(pos[0]), value: pos.slice(1).join(" "), ...tab } };
    case "check":
    case "uncheck":
      return { name: "form_input", input: { ref: asRef(pos[0]), value: cmd === "check", ...tab } };
    case "key":
      return C({ action: "key", text: pos.join(" "), ...(flags.repeat ? { repeat: num(flags.repeat, "--repeat") } : {}) });
    case "scroll": {
      const d = pos[0] ?? "down";
      if (d === "top" || d === "bottom") return { name: "_scroll_edge", input: { where: d, ...tab } };
      if (!["up", "down", "left", "right"].includes(d)) return C({ action: "scroll_to", ref: asRef(d) });
      return C({ action: "scroll", scroll_direction: d, scroll_amount: pos[1] ? num(pos[1], "ticks") : 3, ...(flags.at ? { coordinate: flags.at } : {}) });
    }
    case "drag":
      return C({ action: "left_click_drag", start_coordinate: [num(pos[0], "x1"), num(pos[1], "y1")], coordinate: [num(pos[2], "x2"), num(pos[3], "y2")] });
    case "hold": {
      const [t, used] = target(pos);
      return {
        name: "browser_press_and_hold",
        input: { target: t.ref ?? "", ...(t.coordinate ? { coordinate: t.coordinate } : {}), seconds: num(pos[used], "seconds"), ...tab },
      };
    }
    case "upload":
      return { name: "file_upload", input: { ref: asRef(pos[0]), paths: pos.slice(1).map((p) => resolve(p)), ...tab } };
    case "upload-image": {
      const [t] = target(pos, 1);
      return { name: "upload_image", input: { imageId: pos[0], ...t, ...(flags.name ? { filename: flags.name } : {}), ...tab } };
    }
    case "eval":
      return { name: "javascript_tool", input: { action: "javascript_exec", text: pos.join(" "), ...tab } };
    case "wait":
      return { name: "_wait_text", input: { text: pos[0], seconds: pos[1] ? num(pos[1], "seconds") : 10, ...tab } };
    case "sleep":
      return C({ action: "wait", duration: Math.min(30, num(pos[0], "seconds")) });
    case "resize":
      return { name: "resize_window", input: { width: num(pos[0], "width"), height: num(pos[1], "height"), ...tab } };
    case "gif": {
      const sub = pos[0];
      const map = { start: "start_recording", stop: "stop_recording", clear: "clear", export: "export" };
      if (!map[sub]) throw new Error("Usage: agent-browser gif start|stop|clear|export [file.gif]");
      if (sub !== "export") return { name: "gif_creator", input: { action: map[sub], ...tab } };
      const options = {};
      if (flags["no-clicks"]) options.showClickIndicators = false;
      if (flags["no-drags"]) options.showDragPaths = false;
      if (flags["no-labels"]) options.showActionLabels = false;
      if (flags["no-progress"]) options.showProgressBar = false;
      if (flags["no-watermark"]) options.showWatermark = false;
      if (flags.quality) options.quality = num(flags.quality, "--quality");
      return {
        name: "gif_creator",
        input: { action: "export", download: !!flags.download, ...(pos[1] ? { filename: pos[1].split("/").pop() } : {}), options, ...tab },
        save: pos[1],
      };
    }
    case "page-tools":
      return { name: "list_page_tools", input: { ...tab } };
    case "page-tool":
      return { name: "call_page_tool", input: { name: pos[0], input: pos[1] ? json(pos.slice(1).join(" "), "page tool input") : {}, ...tab } };
    case "plan":
      if (!flags.domain.length || !flags.step.length) throw new Error('Usage: agent-browser plan --domain site.com --step "what you will do" [--step ...]');
      return { name: "update_plan", input: { domains: flags.domain.flatMap((d) => d.split(",")), approach: flags.step } };
    case "batch":
      return { name: "browser_batch", input: { actions: json(pos.join(" "), "batch") } };
    case "call":
      return { name: pos[0], input: pos[1] ? json(pos.slice(1).join(" "), "tool input") : {} };
    default:
      return null;
  }
}

// ---------------------------------------------------------------- hub connection
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tryConnect() {
  return new Promise((resolve) => {
    const s = new WebSocket(`ws://127.0.0.1:${PORT}`, { maxPayload: 256 * 1024 * 1024 });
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
  if (args.cmd === "tools") return console.log(Object.keys(TOOLS).join("\n"));
  const req = toCall(args);
  if (!req) throw new Error(`Unknown command "${args.cmd}". Run: agent-browser help`);
  if (!req.name) throw new Error("Missing tool name. Run: agent-browser tools");
  const input = prepareInput(req.name, req.input);

  const sock = await connectHub();
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for the browser")), 360000);
    sock.on("message", (d) => {
      const m = JSON.parse(d);
      if (m.id !== 1) return;
      clearTimeout(timer);
      m.error ? reject(new Error(m.error)) : resolve(m.result);
    });
    sock.on("close", () => reject(new Error("Connection to the browser hub closed")));
    sock.send(JSON.stringify({ id: 1, method: "tool", params: { name: req.name, input, _client: CLIENT } }));
  });
  sock.close();

  const r = saveFiles(result, req.save && req.name === "gif_creator" ? resolve(req.save) : undefined);
  let content = r.content;
  if (req.quiet && !r.isError) {
    // multi-step commands: one line per step, and the tab line only once at the end
    const texts = content.filter((c) => c.type === "text" && !/^\[\d+\/\d+\] /.test(c.text));
    const tabLine = texts.map((c) => /\n\n(Tab \d+: .*)$/.exec(c.text)?.[1]).filter(Boolean).pop();
    content = texts.map((c) => ({ type: "text", text: c.text.replace(/\n\nTab \d+: .*$/, "") }));
    if (tabLine) content.push({ type: "text", text: tabLine });
  }
  const out = [];
  for (const c of content) {
    if (c.type === "image") {
      const ext = c.mimeType === "image/png" ? "png" : "jpg";
      const file = req.save ? resolve(req.save) : join(outDir(), `screenshot-${Date.now()}.${ext}`);
      writeFileSync(file, Buffer.from(c.data, "base64"));
      out.push(`Saved image: ${file}`);
    } else if (c.text) out.push(c.text);
  }
  const text = out.join("\n");
  if (r.isError) {
    console.error(`Error: ${text}`);
    process.exit(1);
  }
  console.log(text);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
);
