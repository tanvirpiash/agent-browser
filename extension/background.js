// Agent Browser extension: connects to the local hub and runs browser tools for agents.
import { runTool } from "./bg/tools.js";
import * as st from "./bg/state.js";

const PORT = 18765;
const URL_WS = `ws://127.0.0.1:${PORT}`;
const VERSION = chrome.runtime.getManifest().version;

// ------------------------------------------------------------------ connection
let ws = null;
let pingTimer = null;

function setBadge(on) {
  chrome.action.setBadgeText({ text: on ? "ON" : "" });
  chrome.action.setBadgeBackgroundColor({ color: on ? "#1a7f37" : "#888" });
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  try {
    ws = new WebSocket(URL_WS);
  } catch {
    return;
  }
  ws.onopen = () => {
    setBadge(true);
    clearInterval(pingTimer);
    // traffic keeps the MV3 service worker alive while connected
    pingTimer = setInterval(() => ws?.readyState === 1 && ws.send('{"type":"ping"}'), 20000);
    ws.send(JSON.stringify({ type: "hello", version: VERSION }));
  };
  ws.onclose = () => {
    setBadge(false);
    clearInterval(pingTimer);
    ws = null;
    setTimeout(connect, 3000);
  };
  ws.onerror = () => {};
  ws.onmessage = async (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    const { id, method, params = {} } = msg;
    if (id == null) return;
    let reply;
    try {
      if (method !== "tool") throw new Error(`Unknown method ${method}. Update the agent-browser CLI/server.`);
      const session = await st.getSession(params._client || "agent");
      reply = { id, result: await runTool(session, params.name, params.input || {}) };
    } catch (e) {
      reply = { id, error: e?.message || String(e) };
    }
    if (ws?.readyState === 1) ws.send(JSON.stringify(reply));
  };
}

chrome.alarms.create("ab-keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();

// ------------------------------------------------------------------ stop
async function stopAgents(tabId) {
  let sessions = st.allSessions();
  if (tabId != null) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    const mine = sessions.filter((s) => t && s.groupId === t.groupId && t.groupId !== -1);
    if (mine.length) sessions = mine;
  }
  for (const s of sessions) {
    s.stopped = true;
    s.gif.recording = false;
    st.declineAll(s.id);
  }
  return sessions.length;
}

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd === "stop-agent") {
    const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await stopAgents(t?.id);
    if (t) chrome.tabs.sendMessage(t.id, { ab: "active", on: false }).catch(() => {});
  }
});

// ------------------------------------------------------------------ messages from popup / prompt / page indicator
chrome.runtime.onMessage.addListener((m, sender, send) => {
  (async () => {
    switch (m?.type) {
      case "status":
        return { connected: ws?.readyState === 1, sessions: st.allSessions().map((s) => ({ id: s.id, title: s.title, groupId: s.groupId })) };
      case "reconnect":
        try {
          ws?.close();
        } catch {}
        ws = null;
        connect();
        return { ok: true };
      case "stop":
        return { stopped: await stopAgents(m.all ? null : sender.tab?.id) };
      case "promptInfo":
        return st.promptInfo(m.id);
      case "promptReply":
        st.answer(m.id, m.choice);
        return { ok: true };
      case "shareTab": {
        // let the most recent agent use a tab the user picked
        const s = st.allSessions().at(-1) || (await st.getSession("cli"));
        const r = await runTool(s, "_use_tab", { tabId: m.tabId });
        return { ok: !r.isError, text: r.content[0].text };
      }
    }
  })().then(send, (e) => send({ error: e.message }));
  return true;
});
