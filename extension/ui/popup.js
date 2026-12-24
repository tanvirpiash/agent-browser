const $ = (id) => document.getElementById(id);
const DEFAULTS = { mode: "ask", allowed: [], blocked: [], indicator: true, hideSecrets: true };
const msg = (t) => ($("msg").textContent = t);

async function settings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULTS, ...(settings || {}) };
}
async function save(patch) {
  await chrome.storage.local.set({ settings: { ...(await settings()), ...patch } });
  render();
}

function list(el, items, onRemove) {
  el.innerHTML = "";
  if (!items.length) {
    el.innerHTML = "<li><small>(none)</small></li>";
    return;
  }
  for (const h of items) {
    const li = document.createElement("li");
    li.textContent = h;
    const b = document.createElement("button");
    b.textContent = "✕";
    b.title = "Remove";
    b.onclick = () => onRemove(h);
    li.appendChild(b);
    el.appendChild(li);
  }
}

async function render() {
  const st = await settings();
  for (const r of document.querySelectorAll("input[name=mode]")) r.checked = r.value === st.mode;
  $("indicator").checked = st.indicator;
  $("hideSecrets").checked = st.hideSecrets;
  list($("allowed"), st.allowed, (h) => save({ allowed: st.allowed.filter((x) => x !== h) }));
  list($("blocked"), st.blocked, (h) => save({ blocked: st.blocked.filter((x) => x !== h) }));
}

async function status() {
  const r = await chrome.runtime.sendMessage({ type: "status" });
  $("s").textContent = r?.connected ? "connected" : "not running (it starts when an agent uses agent-browser)";
  $("s").className = r?.connected ? "on" : "off";
}

for (const r of document.querySelectorAll("input[name=mode]")) r.onchange = () => save({ mode: r.value });
$("indicator").onchange = (e) => save({ indicator: e.target.checked });
$("hideSecrets").onchange = (e) => save({ hideSecrets: e.target.checked });
$("addBlock").onclick = async () => {
  const v = $("newBlock").value.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!v) return;
  const st = await settings();
  $("newBlock").value = "";
  save({ blocked: [...new Set([...st.blocked, v])] });
};
$("stop").onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: "stop", all: true });
  msg(`Stopped ${r?.stopped ?? 0} agent session(s).`);
};
$("share").onclick = async () => {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  const r = await chrome.runtime.sendMessage({ type: "shareTab", tabId: t.id });
  msg(r?.ok ? "The agent can now use this tab (it was added to the agent's tab group)." : r?.text || r?.error || "Failed");
};
$("r").onclick = async () => {
  await chrome.runtime.sendMessage({ type: "reconnect" });
  setTimeout(status, 800);
};
render();
status();
