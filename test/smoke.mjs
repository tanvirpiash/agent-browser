// End-to-end smoke test: spawns the MCP server, waits for the extension, drives a page.
import { Client } from "../server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport } from "../server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
const url = process.argv[2];
const c = new Client({ name: "smoke", version: "1" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [new URL("../server/server.js", import.meta.url).pathname], stderr: "inherit" }));
const show = async (name, args = {}) => {
  const r = await c.callTool({ name, arguments: args });
  const t = r.content.map((x) => (x.type === "text" ? x.text : `<${x.type} ${x.data?.length} b64 chars>`)).join("\n");
  console.log(`\n=== ${name} ${JSON.stringify(args)}${r.isError ? " (ERROR)" : ""}\n${t.slice(0, 1500)}`);
  return t;
};
console.log("tools:", (await c.listTools()).tools.map((t) => t.name).join(", "));
await show("browser_new_tab", { url });
await show("browser_snapshot");
await show("browser_type", { ref: 1, text: "hello world" });
await show("browser_select", { ref: 2, option: "Blue" });
await show("browser_click", { ref: 3 });
await show("browser_wait", { text: "Submitted", seconds: 5 });
await show("browser_snapshot");
await show("browser_press_key", { key: "Tab" });
await show("browser_eval", { expression: "document.activeElement.id" });
await show("browser_screenshot");
await show("browser_tabs");
process.exit(0);
