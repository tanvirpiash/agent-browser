// End-to-end test: drives a real Chromium (started by run-e2e.sh with the extension and
// --remote-debugging-port) through the agent-browser CLI and the MCP server.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "../server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport } from "../server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import WS from "../server/node_modules/ws/index.js";

const ROOT = new URL("..", import.meta.url).pathname;
const CDP = `http://127.0.0.1:${process.env.CDP_PORT || 9333}`;
const PAGE = `127.0.0.1:${process.env.HTTP_PORT || 18799}/page.html`;
const TMP = mkdtempSync(join(tmpdir(), "ab-e2e-"));
let pass = 0, failed = 0;

const ok = (name, cond, detail = "") => {
  if (cond) pass++;
  else failed++;
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${cond ? "" : `\n     ${String(detail).slice(0, 600).replace(/\n/g, "\n     ")}`}`);
};

function ab(...args) {
  const r = spawnSync(process.execPath, [join(ROOT, "server/cli.js"), ...args], { encoding: "utf8", timeout: 90000, env: { ...process.env, AGENT_BROWSER_NAME: "e2e" } });
  return { out: (r.stdout || "") + (r.stderr || ""), code: r.status };
}
function abAsync(...args) {
  return new Promise((res) => {
    const p = spawn(process.execPath, [join(ROOT, "server/cli.js"), ...args], { env: { ...process.env, AGENT_BROWSER_NAME: "e2e" } });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => res({ out, code }));
  });
}

// ---- browser-level CDP, to set extension settings and answer prompts like a user
async function cdpSession() {
  const ver = await (await fetch(`${CDP}/json/version`)).json();
  const ws = new WS(ver.webSocketDebuggerUrl);
  await new Promise((r) => ws.once("open", r));
  let id = 0;
  const call = (method, params = {}, sessionId) =>
    new Promise((res) => {
      const i = ++id;
      const h = (d) => {
        const m = JSON.parse(d);
        if (m.id === i) {
          ws.off("message", h);
          res(m.result ?? { error: m.error });
        }
      };
      ws.on("message", h);
      ws.send(JSON.stringify({ id: i, method, params, sessionId }));
    });
  const evalIn = async (targetId, expression) => {
    const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    await call("Target.detachFromTarget", { sessionId });
    return r.result?.value ?? r.exceptionDetails?.exception?.description;
  };
  return { call, evalIn };
}
const cdp = await cdpSession();
async function extTarget() {
  for (let i = 0; i < 40; i++) {
    const { targetInfos } = await cdp.call("Target.getTargets");
    for (const t of targetInfos.filter((t) => t.type === "service_worker" && t.url.endsWith("/background.js")))
      if ((await cdp.evalIn(t.targetId, "chrome.runtime.getManifest().name")) === "Agent Browser") return t;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Agent Browser service worker not found");
}
const sw = await extTarget();
const extId = new URL(sw.url).host;
const setSettings = (s) => cdp.evalIn(sw.targetId, `chrome.storage.local.set({settings: ${JSON.stringify(s)}}).then(() => "ok")`);
async function answerPrompt(label) {
  for (let i = 0; i < 80; i++) {
    const { targetInfos } = await cdp.call("Target.getTargets");
    const p = targetInfos.find((t) => t.url.includes(`${extId}/ui/prompt.html`));
    if (p) {
      await new Promise((r) => setTimeout(r, 400));
      const text = await cdp.evalIn(p.targetId, "document.body.innerText");
      await cdp.evalIn(p.targetId, `[...document.querySelectorAll("button")].find((b) => b.textContent.startsWith(${JSON.stringify(label)})).click()`);
      return text;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}
const refOf = (text, re) => (re.exec(text) || [])[1];

// ================================================================ permissions
await setSettings({ mode: "ask", allowed: [], blocked: [], indicator: true });
{
  const run = abAsync("open", PAGE);
  const prompt = await answerPrompt("Allow for this session");
  const r = await run;
  ok("permission prompt shown for a new site", /127\.0\.0\.1/.test(prompt || ""), prompt);
  ok("open after approval", r.code === 0 && /Navigated to http:\/\/127\.0\.0\.1/.test(r.out), r.out);
}
{
  const r = ab("tabs");
  ok("tabs lists the agent's group", /"availableTabs"/.test(r.out) && /"current": true/.test(r.out), r.out);
}

// ================================================================ reading
let snap = ab("snapshot").out;
ok("snapshot: tree with refs", /heading "Test page" \[ref_\d+\] level=1/.test(snap) && /^ textbox "Search" \[ref_\d+\]/m.test(snap), snap);
ok("snapshot: password redacted", /value="\[redacted\]"/.test(snap) && !/secret123/.test(snap), snap);
ok("snapshot: iframe and shadow DOM", /button "Inner button"/.test(snap) && /button "Shadow button"/.test(snap), snap);
ok("snapshot: select options", /option "Blue" value="b"/.test(snap), snap);
const q = refOf(snap, /textbox "Search" \[(ref_\d+)\]/);
const sel = refOf(snap, /combobox \[(ref_\d+)\]/);
const agree = refOf(snap, /checkbox "I agree" \[(ref_\d+)\]/);
const go = refOf(snap, /button "Go" \[(ref_\d+)\]/);
const fileIn = refOf(snap, /button "Choose files" \[(ref_\d+)\]/);
const drop = refOf(snap, /generic "Drop here" \[(ref_\d+)\]/);
const hold = refOf(snap, /button "Hold me" \[(ref_\d+)\]/);
const ask = refOf(snap, /button "Ask me" \[(ref_\d+)\]/);
const dirty = refOf(snap, /button "Make dirty" \[(ref_\d+)\]/);
const logBtn = refOf(snap, /button "Log" \[(ref_\d+)\]/);
const shadow = refOf(snap, /button "Shadow button" \[(ref_\d+)\]/);
const inner = refOf(snap, /button "Inner button" \[(ref_\d+)\]/);
const notes = refOf(snap, /textbox "Notes" \[(ref_\d+)\]/);

{
  const r = ab("snapshot", "-i").out;
  ok("snapshot -i: only controls", /button "Go"/.test(r) && !/heading/.test(r), r);
  const f = ab("find", "search box").out;
  ok("find: search box first", new RegExp(`^textbox "Search" \\[${q}\\]`, "m").test(f.split("\n")[1] || ""), f);
  const f2 = ab("find", "file upload input").out;
  ok("find: file input", f2.includes(`[${fileIn}]`), f2);
  const t = ab("text").out;
  ok("text", /Some intro text/.test(t) && /Inner button/.test(t), t);
}

// ================================================================ acting
{
  let r = ab("type", q, "hello world", "--submit");
  r = ab("wait", "Submitted: hello world", "5");
  ok("type --submit + wait", r.code === 0, r.out);
  ab("select", sel, "Blue");
  ab("check", agree);
  ab("click", go);
  r = ab("wait", "Submitted: hello world / b", "5");
  ok("select + click", r.code === 0, r.out);
  r = ab("eval", "document.getElementById('agree').checked");
  ok("check", r.out.trim() === "true", r.out);
  ab("click", inner);
  ab("click", shadow);
  r = ab("snapshot").out;
  ok("click in iframe and shadow DOM", /Inner clicked/.test(r) && /Shadow clicked/.test(r), r);
  r = ab("click", shadow).out;
  ok("no false 'covered' warning in shadow DOM", !/covered/.test(r), r);
  ab("type", notes, "my notes");
  r = ab("eval", "document.getElementById('ed').innerText");
  ok("type into contenteditable", r.out.trim() === "my notes", r.out);
  ab("click", refOf(snap, /generic "Right click me" \[(ref_\d+)\]/), "--right");
  ab("click", refOf(snap, /generic "Double click me" \[(ref_\d+)\]/), "--double");
  ab("hover", refOf(snap, /generic "Hover target" \[(ref_\d+)\]/));
  r = ab("text").out;
  ok("right click, double click, hover", /Right clicked/.test(r) && /Double clicked/.test(r) && /Tooltip shown/.test(r), r);
  ab("click", q);
  ab("key", "ctrl+a", "Backspace");
  ab("type", "abc");
  ab("key", "BackSpace", "--repeat", "2");
  r = ab("eval", "q.value");
  ok("key + repeat", r.out.trim() === "a", r.out);
  r = ab("eval", "await new Promise(r => setTimeout(r, 50)); ({ el: document.querySelector('h1'), n: [1, 2].map((x) => x * 2) })");
  ok("eval: await, objects, DOM nodes", /"el": "<h1>"/.test(r.out) && /4/.test(r.out), r.out);
  r = ab("eval", "document.body");
  ok("eval: DOM node description", r.out.trim() === "body", r.out);
  // secrets are hidden by default
  ab("eval", "document.cookie = 'sessionid=abc123'; document.cookie = 'theme=dark'; localStorage.setItem('auth', JSON.stringify({ accessToken: 'tok_123456', user: 'bob' })); 1");
  r = ab("eval", "document.cookie");
  ok("hide secrets: cookies blocked", /\[BLOCKED: cookie data\]/.test(r.out) && !/abc123/.test(r.out) && /Hide secrets in JavaScript results/.test(r.out), r.out);
  r = ab("eval", "JSON.parse(localStorage.getItem('auth'))");
  ok("hide secrets: token field blocked, other fields kept", /"accessToken": "\[BLOCKED: secret field\]"/.test(r.out) && /"user": "bob"/.test(r.out), r.out);
  r = ab("eval", "'version 1.2.3 at https://ex.com/s?q=cats&page=2'");
  ok("hide secrets: ordinary values untouched", r.out.trim() === "version 1.2.3 at https://ex.com/s?q=cats&page=2", r.out);
  await cdp.evalIn(sw.targetId, `chrome.storage.local.get("settings").then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, hideSecrets: false } }))`);
  r = ab("eval", "document.cookie");
  ok("hide secrets: off in settings shows the value", /sessionid=abc123/.test(r.out), r.out);
  await cdp.evalIn(sw.targetId, `chrome.storage.local.get("settings").then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, hideSecrets: true } }))`);
}
{
  let r = ab("scroll", "down", "5").out;
  ok("scroll", /Page scroll is now 0,500/.test(r), r);
  r = ab("scroll", refOf(snap, /paragraph "Far away paragraph" \[(ref_\d+)\]/)).out;
  ok("scroll_to", /into view/.test(r), r);
  ab("scroll", "top");
  r = ab("hold", hold, "1.2");
  r = ab("eval", "document.getElementById('hold').textContent");
  ok("press and hold", /Held 1\.[12]s/.test(r.out), r.out);
}
{
  const f1 = join(TMP, "a.txt");
  writeFileSync(f1, "hello");
  ab("upload", fileIn, f1);
  let r = ab("eval", "document.getElementById('files').textContent");
  ok("file_upload (local path)", r.out.trim() === "Files: a.txt:5", r.out);
  r = ab("screenshot", join(TMP, "s.jpg")).out;
  const img = refOf(r, /imageId: (img_\d+)/);
  ok("screenshot saved", existsSync(join(TMP, "s.jpg")) && readFileSync(join(TMP, "s.jpg"))[0] === 0xff && !!img, r);
  ab("upload-image", img, drop, "--name", "shot.png");
  r = ab("eval", "document.getElementById('drop').textContent");
  ok("upload_image (drop)", r.out.trim() === "Dropped: shot.png:image/png", r.out);
  r = ab("zoom", "0", "0", "200", "100", join(TMP, "z.jpg")).out;
  ok("zoom", /Zoomed/.test(r) && existsSync(join(TMP, "z.jpg")), r);
}
{
  ab("click", logBtn);
  await new Promise((r) => setTimeout(r, 300));
  let r = ab("console", "--pattern", "hello|bad").out;
  ok("console messages", /\[log\].*hello from page/.test(r) && /\[error\].*bad thing/.test(r), r);
  r = ab("console", "--errors").out;
  ok("console errors only", /bad thing/.test(r) && !/hello from page/.test(r), r);
  r = ab("network", "--filter", "token").out;
  ok("network requests, secrets redacted", /token=REDACTED/.test(r) && /GET 200 fetch/.test(r), r);
}
{
  ab("click", ask);
  let r = ab("eval", "document.getElementById('ask').textContent");
  ok("confirm dialog handled", r.out.trim() === "Confirmed", r.out);
  ab("click", dirty);
  r = ab("go", `${PAGE}?again`);
  ok("navigate blocked by 'Leave site?'", r.code !== 0 && /force/.test(r.out), r.out);
  r = ab("go", `${PAGE}?again`, "--force");
  ok("navigate --force", r.code === 0 && /\?again/.test(r.out), r.out);
}
{
  let r = ab("page-tools").out;
  ok("list_page_tools", /add_numbers/.test(r), r);
  r = ab("page-tool", "add_numbers", '{"a":2,"b":40}').out;
  ok("call_page_tool", /"sum":42/.test(r), r);
  r = ab("resize", "1000", "700").out;
  ok("resize_window", /Resized the window to 1000x700/.test(r), r);
}
{
  ab("gif", "start");
  ab("scroll", "down", "2");
  ab("click", "100", "100");
  ab("drag", "50", "50", "300", "200");
  ab("gif", "stop");
  const out = join(TMP, "rec.gif");
  const r = ab("gif", "export", out).out;
  const head = existsSync(out) ? readFileSync(out).subarray(0, 6).toString() : "";
  ok("gif record + export", head === "GIF89a" && /4 frame/.test(r), r);
}
{
  const r = ab("batch", JSON.stringify([
    { name: "find", input: { query: "search box" } },
    { name: "computer", input: { action: "screenshot", scale: 0.3 } },
    { name: "no_such_tool", input: {} },
    { name: "computer", input: { action: "key", text: "Enter" } },
  ]));
  ok("browser_batch: runs in order, stops at first error", r.code !== 0 && /\[1\/4\] find/.test(r.out) && /\[3\/4\] no_such_tool failed/.test(r.out) && !/\[4\/4\]/.test(r.out), r.out);
}
{
  const run = abAsync("plan", "--domain", "localhost", "--step", "Open the test page");
  const prompt = await answerPrompt("Approve");
  const r = await run;
  ok("update_plan approved", /localhost/.test(prompt || "") && /approved/.test(r.out), r.out);
  const r2 = ab("go", "localhost:18799/page.html");
  ok("approved plan domain needs no prompt", r2.code === 0, r2.out);
  ab("go", PAGE);
}
{
  const run = abAsync("go", "example.invalid");
  await answerPrompt("Decline");
  const r = await run;
  ok("declined site", r.code !== 0 && /declined/.test(r.out), r.out);
  await setSettings({ mode: "ask", allowed: [], blocked: ["example.invalid"], indicator: true });
  const r2 = ab("go", "example.invalid");
  ok("blocked site", r2.code !== 0 && /blocked/.test(r2.out), r2.out);
  await setSettings({ mode: "act", allowed: [], blocked: [], indicator: true });
}
{
  // Stop button (popup) while an action runs
  const run = abAsync("sleep", "8");
  await new Promise((r) => setTimeout(r, 1500));
  const { targetId } = await cdp.call("Target.createTarget", { url: `chrome-extension://${extId}/ui/popup.html` });
  await new Promise((r) => setTimeout(r, 800));
  await cdp.evalIn(targetId, "document.getElementById('stop').click()");
  const r = await run;
  await cdp.call("Target.closeTarget", { targetId });
  ok("Stop aborts the running action", r.code !== 0 && /pressed Stop/.test(r.out), r.out);
  const r2 = ab("tabs");
  ok("agent continues after Stop was reported", r2.code === 0, r2.out);
}

// ================================================================ MCP mode (peer of the CLI's hub)
{
  const c = new Client({ name: "e2e", version: "1" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, "server/server.js")], env: { ...process.env, AGENT_BROWSER_NAME: "mcp" }, stderr: "ignore" }));
  const names = (await c.listTools()).tools.map((t) => t.name);
  const want = ["tabs_context_mcp", "tabs_create_mcp", "tabs_close_mcp", "navigate", "computer", "read_page", "find", "form_input", "get_page_text", "javascript_tool",
    "read_console_messages", "read_network_requests", "resize_window", "gif_creator", "upload_image", "file_upload", "browser_batch", "browser_press_and_hold",
    "list_page_tools", "call_page_tool", "update_plan"];
  ok("MCP: Claude-compatible tool names", want.every((n) => names.includes(n)), names.join(", "));
  const txt = (r) => (r.isError ? "ERROR " : "") + r.content.map((x) => x.text || `<${x.type}>`).join("\n");
  let r = await c.callTool({ name: "tabs_context_mcp", arguments: { createIfEmpty: true } });
  const tabId = JSON.parse(r.content[0].text).availableTabs[0].tabId;
  ok("MCP: own tab group", !!tabId, txt(r));
  r = await c.callTool({ name: "navigate", arguments: { url: PAGE, tabId } });
  ok("MCP: navigate", /Navigated/.test(txt(r)), txt(r));
  r = await c.callTool({ name: "find", arguments: { query: "search box", tabId } });
  const ref = refOf(txt(r), /textbox "Search" \[(ref_\d+)\]/);
  r = await c.callTool({ name: "form_input", arguments: { ref, value: "via mcp", tabId } });
  r = await c.callTool({ name: "javascript_tool", arguments: { action: "javascript_exec", text: "q.value", tabId } });
  ok("MCP: find + form_input + javascript_tool", txt(r) === "via mcp", txt(r));
  r = await c.callTool({ name: "computer", arguments: { action: "screenshot", tabId } });
  ok("MCP: screenshot returns an image", r.content.some((x) => x.type === "image" && x.data.length > 1000), txt(r));
  r = await c.callTool({ name: "read_page", arguments: { tabId: 999999 } });
  ok("MCP: foreign tab refused", r.isError && /does not exist|not in this agent/.test(txt(r)), txt(r));
  await c.close();
}

// ================================================================ hub security
{
  const r = await new Promise((res) => {
    const ws = new WS("ws://127.0.0.1:18765", { headers: { Origin: "https://evil.example" } });
    ws.on("open", () => res("ACCEPTED"));
    ws.on("error", (e) => res("refused: " + e.message));
  });
  ok("web page origins refused by the hub", r.startsWith("refused"), r);
}

console.log(`\n${pass} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
