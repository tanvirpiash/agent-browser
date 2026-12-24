// Sessions (one per agent process, each with its own tab group), settings and
// per-site permissions with approval prompts.

// ------------------------------------------------------------------ settings
const DEFAULTS = { mode: "ask", allowed: [], blocked: [], indicator: true, hideSecrets: true };
let settingsCache = null;

export async function getSettings() {
  if (!settingsCache) {
    const s = await chrome.storage.local.get("settings");
    settingsCache = { ...DEFAULTS, ...(s.settings || {}) };
  }
  return settingsCache;
}

export async function saveSettings(patch) {
  const s = { ...(await getSettings()), ...patch };
  settingsCache = s;
  await chrome.storage.local.set({ settings: s });
  return s;
}

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.settings) settingsCache = { ...DEFAULTS, ...(ch.settings.newValue || {}) };
});

// ------------------------------------------------------------------ sessions
// session = { id, title, groupId, current, allowed:Set(host), stopped, gif, abort }
const sessions = new Map();

export async function getSession(id) {
  let s = sessions.get(id);
  if (s) return s;
  const key = `session:${id}`;
  const saved = (await chrome.storage.session.get(key))[key] || {};
  const title = String(id).replace(/-\d+$/, "") || "agent";
  s = {
    id,
    title: title === "cli" ? "Agent" : title.charAt(0).toUpperCase() + title.slice(1),
    groupId: saved.groupId ?? null,
    current: saved.current ?? null,
    allowed: new Set(saved.allowed || []),
    stopped: false,
    gif: { recording: false, frames: [] },
    tabsInUse: new Set(),
    running: 0,
  };
  sessions.set(id, s);
  return s;
}

export function allSessions() {
  return [...sessions.values()];
}

export async function persist(s) {
  await chrome.storage.session.set({ [`session:${s.id}`]: { groupId: s.groupId, current: s.current, allowed: [...s.allowed] } });
}

async function groupAlive(groupId) {
  if (groupId == null || groupId < 0) return false;
  try {
    await chrome.tabGroups.get(groupId);
    return true;
  } catch {
    return false;
  }
}

export async function groupTabs(s) {
  if (!(await groupAlive(s.groupId))) {
    s.groupId = null;
    return [];
  }
  return chrome.tabs.query({ groupId: s.groupId });
}

// Make sure the session has a tab group with at least one tab; returns the group's tabs.
export async function ensureGroup(s, { create = true, url } = {}) {
  let tabs = await groupTabs(s);
  if (tabs.length || !create) return tabs;
  const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
  const tab = await chrome.tabs.create({ url: url || "about:blank", active: true, ...(win ? { windowId: win.id } : {}) });
  await addToGroup(s, tab.id);
  s.current = tab.id;
  await persist(s);
  return chrome.tabs.query({ groupId: s.groupId });
}

export async function addToGroup(s, tabId) {
  if (await groupAlive(s.groupId)) {
    const tab = await chrome.tabs.get(tabId);
    const groupWin = (await chrome.tabGroups.get(s.groupId)).windowId;
    if (tab.windowId !== groupWin) await chrome.tabs.move(tabId, { windowId: groupWin, index: -1 });
    await chrome.tabs.group({ tabIds: [tabId], groupId: s.groupId });
  } else {
    s.groupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(s.groupId, { title: s.title, color: "orange" });
  }
  await persist(s);
}

export async function inGroup(s, tabId) {
  try {
    const t = await chrome.tabs.get(tabId);
    return s.groupId != null && t.groupId === s.groupId ? t : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ permissions
export function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === "file:" ? "file://" : u.hostname;
  } catch {
    return "";
  }
}

const matchHost = (host, pattern) => {
  pattern = String(pattern).trim().toLowerCase().replace(/^\*\./, "").replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
  host = host.toLowerCase().replace(/^www\./, "");
  return !!pattern && (host === pattern || host.endsWith("." + pattern));
};

export function isInternal(url) {
  return /^(chrome|brave|edge|vivaldi|opera|about|chrome-extension|devtools|view-source|chrome-search):/i.test(url || "") && !/^about:blank/i.test(url);
}

const pending = new Map(); // promptId -> { resolve, info, windowId }
const inflight = new Map(); // `${session}|${host}` -> Promise
let promptSeq = 0;

chrome.windows.onRemoved.addListener((wid) => {
  for (const [id, p] of pending) if (p.windowId === wid) answer(id, "decline");
});

export function promptInfo(id) {
  return pending.get(id)?.info || null;
}

export function answer(id, choice) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  p.resolve(choice);
  if (p.windowId != null) chrome.windows.remove(p.windowId).catch(() => {});
}

export function declineAll(sessionId) {
  for (const [id, p] of pending) if (!sessionId || p.info.session === sessionId) answer(id, "decline");
}

async function openPrompt(info, timeoutMs = 120000) {
  const id = String(++promptSeq);
  const choice = new Promise((resolve) => pending.set(id, { resolve, info, windowId: null }));
  const w = 460, h = info.kind === "plan" ? 460 : 330;
  let pos = {};
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    pos = { left: Math.round(win.left + (win.width - w) / 2), top: Math.round(win.top + 90) };
  } catch {}
  try {
    const win = await chrome.windows.create({ url: `ui/prompt.html?id=${id}`, type: "popup", width: w, height: h, focused: true, ...pos });
    if (pending.has(id)) pending.get(id).windowId = win.id;
  } catch (e) {
    answer(id, "decline");
  }
  const timer = setTimeout(() => answer(id, "timeout"), timeoutMs);
  const c = await choice;
  clearTimeout(timer);
  return c;
}

// Throws unless the agent may act on `url`.
export async function checkSite(s, url, action) {
  if (!url || /^about:blank/i.test(url) || url === "chrome://newtab/") return;
  if (isInternal(url)) throw new Error(`Browser-internal pages (${url.split("/")[0]}//...) cannot be automated.`);
  const host = hostOf(url);
  if (!host) return;
  const st = await getSettings();
  if (st.blocked.some((b) => matchHost(host, b))) throw new Error(`${host} is on the user's blocked-sites list. Do not try to use it.`);
  if (st.mode === "act") return;
  if (st.allowed.some((a) => matchHost(host, a)) || [...s.allowed].some((a) => matchHost(host, a))) return;
  const key = `${s.id}|${host}`;
  if (!inflight.has(key)) {
    inflight.set(
      key,
      openPrompt({ kind: "site", session: s.id, agent: s.title, host, url, action }).finally(() => inflight.delete(key))
    );
  }
  const choice = await inflight.get(key);
  if (choice === "always") {
    const allowed = [...new Set([...(await getSettings()).allowed, host])];
    await saveSettings({ allowed });
  } else if (choice === "session") {
    s.allowed.add(host);
    await persist(s);
  } else if (choice === "timeout") {
    throw new Error(`Permission to act on ${host} was not answered in time. The user must approve it in the browser prompt (or switch Agent Browser to "Act without asking").`);
  } else {
    throw new Error(`The user declined permission to act on ${host}. Do not retry; ask the user how to continue.`);
  }
}

export async function approvePlan(s, domains, approach) {
  const st = await getSettings();
  if (st.mode === "act") return "Plan noted. Agent Browser is in \"Act without asking\" mode, so no approval is needed.";
  const choice = await openPrompt({ kind: "plan", session: s.id, agent: s.title, domains, approach }, 300000);
  if (choice === "session" || choice === "always") {
    for (const d of domains) s.allowed.add(hostOf(/^[a-z]+:\/\//i.test(d) ? d : `https://${d}`) || d);
    if (choice === "always") await saveSettings({ allowed: [...new Set([...st.allowed, ...[...s.allowed]])] });
    await persist(s);
    return `The user approved the plan. You may act on these domains without further prompts: ${domains.join(", ")}.`;
  }
  if (choice === "timeout") throw new Error("The plan was not approved in time. Ask the user to approve it in the browser.");
  throw new Error("The user rejected the plan. Ask the user how they want to proceed.");
}
