import { Client } from "../server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport } from "../server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
const mk = async (n) => { const c = new Client({ name: n, version: "1" }); await c.connect(new StdioClientTransport({ command: process.execPath, args: ["../server/server.js"], env: { ...process.env, AGENT_BROWSER_NAME: n }, stderr: "inherit" })); return c; };
const txt = (r) => (r.isError ? "ERROR " : "") + r.content.map((x) => x.text).join("");
const a = await mk("codex"); await new Promise(r => setTimeout(r, 500)); const b = await mk("opencode");
const [ra, rb] = await Promise.all([
  a.callTool({ name: "browser_new_tab", arguments: { url: "https://example.com" } }),
  b.callTool({ name: "browser_new_tab", arguments: { url: "http://127.0.0.1:18799/page.html" } }),
]);
console.log("A:", txt(ra)); console.log("B:", txt(rb));
const s = txt(await b.callTool({ name: "browser_snapshot", arguments: {} })); console.log(s.slice(0, 600));
const ref = Number(s.match(/\[(\d+)\] (?:textbox|searchbox)/)[1]);
console.log("B type+submit:", txt(await b.callTool({ name: "browser_type", arguments: { ref, text: "mcp", submit: true } })));
console.log("A snapshot (own tab):", txt(await a.callTool({ name: "browser_snapshot", arguments: {} })).slice(0, 250));
console.log("B text:", txt(await b.callTool({ name: "browser_wait", arguments: { text: "Submitted: mcp", seconds: 5 } })));
await a.close(); await new Promise(r => setTimeout(r, 2500));
console.log("B after hub died:", txt(await b.callTool({ name: "browser_navigate", arguments: { url: "example.org" } })));
process.exit(0);
