// Chrome DevTools Protocol layer: trusted mouse/keyboard input, screenshots, JS
// evaluation, console + network capture and JS dialog handling, per tab.

const attached = new Set();
const attaching = new Map();
const logs = new Map(); // tabId -> { console: [], network: Map, host, notes: [] }
const forceLeave = new Set(); // tabs where a beforeunload dialog may be accepted

const MAX_LOG = 1000;

function tabLog(tabId) {
  let l = logs.get(tabId);
  if (!l) logs.set(tabId, (l = { console: [], network: new Map(), host: null, notes: [] }));
  return l;
}

export function takeNotes(tabId) {
  const l = logs.get(tabId);
  if (!l || !l.notes.length) return [];
  const n = l.notes;
  l.notes = [];
  return n;
}

export function allowLeave(tabId, on) {
  if (on) forceLeave.add(tabId);
  else forceLeave.delete(tabId);
}

chrome.debugger.onDetach.addListener((src, reason) => {
  attached.delete(src.tabId);
  if (reason === "canceled_by_user") tabLog(src.tabId).notes.push("The debugger was detached by the user; falling back to simpler input events.");
});
chrome.tabs.onRemoved.addListener((id) => {
  attached.delete(id);
  logs.delete(id);
  forceLeave.delete(id);
});

export function isAttached(tabId) {
  return attached.has(tabId);
}

export async function attach(tabId) {
  if (attached.has(tabId)) return true;
  if (attaching.has(tabId)) return attaching.get(tabId);
  const p = (async () => {
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
    } catch (e) {
      if (!/already attached/i.test(e.message || "")) return false;
    }
    attached.add(tabId);
    const s = (m, p) => chrome.debugger.sendCommand({ tabId }, m, p).catch(() => {});
    await Promise.all([s("Page.enable"), s("Runtime.enable"), s("Network.enable", { maxTotalBufferSize: 1e6 })]);
    return true;
  })();
  attaching.set(tabId, p);
  try {
    return await p;
  } finally {
    attaching.delete(tabId);
  }
}

export async function send(tabId, method, params = {}) {
  if (!(await attach(tabId))) throw new Error("NO_DEBUGGER");
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

// ------------------------------------------------------------------ events
const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return "";
  }
};

const argText = (a) => {
  if (!a) return "";
  if (a.type === "string") return a.value;
  if ("value" in a) return typeof a.value === "object" ? JSON.stringify(a.value) : String(a.value);
  if (a.unserializableValue) return a.unserializableValue;
  if (a.preview?.properties) {
    const props = a.preview.properties.map((p) => `${p.name}: ${p.value}`).join(", ");
    return a.subtype === "array" ? `[${props}]` : `{${props}}`;
  }
  return a.description || a.type;
};

chrome.debugger.onEvent.addListener((src, method, p) => {
  const tabId = src.tabId;
  if (tabId == null) return;
  const l = tabLog(tabId);
  switch (method) {
    case "Runtime.consoleAPICalled": {
      const f = p.stackTrace?.callFrames?.[0];
      l.console.push({
        level: p.type === "warning" ? "warn" : p.type,
        text: p.args.map(argText).join(" "),
        source: f ? `${f.url}:${f.lineNumber + 1}` : "",
        ts: p.timestamp,
      });
      if (l.console.length > MAX_LOG) l.console.splice(0, l.console.length - MAX_LOG);
      break;
    }
    case "Runtime.exceptionThrown": {
      const d = p.exceptionDetails;
      l.console.push({
        level: "exception",
        text: d.exception?.description || d.text,
        source: d.url ? `${d.url}:${d.lineNumber + 1}` : "",
        ts: p.timestamp,
      });
      break;
    }
    case "Page.frameNavigated": {
      if (p.frame.parentId) break;
      const h = hostOf(p.frame.url);
      if (l.host && h !== l.host) {
        // moving to another site: drop the old site's logs
        l.console = [];
        l.network.clear();
      }
      l.host = h;
      break;
    }
    case "Network.requestWillBeSent": {
      l.network.set(p.requestId, {
        url: p.request.url,
        method: p.request.method,
        type: (p.type || "other").toLowerCase(),
        ts: p.wallTime || p.timestamp,
        status: null,
      });
      if (l.network.size > MAX_LOG) l.network.delete(l.network.keys().next().value);
      break;
    }
    case "Network.responseReceived": {
      const r = l.network.get(p.requestId);
      if (r) {
        r.status = p.response.status;
        r.statusText = p.response.statusText;
        r.mime = p.response.mimeType;
        r.type = (p.type || r.type).toLowerCase();
      }
      break;
    }
    case "Network.loadingFinished": {
      const r = l.network.get(p.requestId);
      if (r) r.size = p.encodedDataLength;
      break;
    }
    case "Network.loadingFailed": {
      const r = l.network.get(p.requestId);
      if (r) r.failed = p.canceled ? "canceled" : p.errorText || "failed";
      break;
    }
    case "Page.javascriptDialogOpening": {
      // Dialogs block the page. Handle them right away and tell the agent.
      let accept = true;
      if (p.type === "beforeunload") accept = forceLeave.has(tabId);
      if (p.type === "prompt") accept = false;
      chrome.debugger.sendCommand({ tabId }, "Page.handleJavaScriptDialog", { accept }).catch(() => {});
      if (p.type === "beforeunload" && !accept) l.notes.push("BEFOREUNLOAD_BLOCKED");
      else l.notes.push(`The page showed a ${p.type} dialog "${String(p.message).slice(0, 200)}" and it was ${accept ? "accepted" : "dismissed"}.`);
      break;
    }
  }
});

// ------------------------------------------------------------------ console / network
const REDACT = /^(.*(token|key|auth|sig|signature|secret|password|passwd|session|sid|code|credential).*)$/i;
function redactUrl(u) {
  try {
    const url = new URL(u);
    let changed = false;
    for (const [k] of url.searchParams) {
      if (REDACT.test(k)) {
        url.searchParams.set(k, "REDACTED");
        changed = true;
      }
    }
    if (url.username || url.password) {
      url.username = url.password ? "REDACTED" : url.username;
      url.password = "";
      changed = true;
    }
    return changed ? url.toString() : u;
  } catch {
    return u;
  }
}

export function readConsole(tabId, { pattern, onlyErrors, clear, limit = 100 } = {}) {
  const l = tabLog(tabId);
  let re = null;
  if (pattern) {
    try {
      re = new RegExp(pattern, "i");
    } catch (e) {
      throw new Error(`Invalid regex pattern: ${e.message}`);
    }
  }
  let items = l.console.filter((m) => (!onlyErrors || ["error", "exception", "assert"].includes(m.level)) && (!re || re.test(m.text) || re.test(m.source)));
  const total = items.length;
  items = items.slice(-limit);
  if (clear) l.console = [];
  if (!items.length)
    return attached.has(tabId)
      ? `No console messages${pattern ? ` matching /${pattern}/` : ""}${onlyErrors ? " (errors only)" : ""}.`
      : "No console messages recorded yet (recording starts with the first browser action on this tab).";
  const fmt = (m) => {
    const t = new Date(m.ts > 1e12 ? m.ts : m.ts * 1000);
    const time = isNaN(t) ? "" : t.toTimeString().slice(0, 8) + " ";
    return `[${m.level}] ${time}${m.text.slice(0, 2000)}${m.source ? `  (${m.source})` : ""}`;
  };
  let out = items.map(fmt).join("\n");
  if (total > items.length) out = `(showing the last ${items.length} of ${total} messages)\n` + out;
  return out;
}

export function readNetwork(tabId, { urlPattern, clear, limit = 100 } = {}) {
  const l = tabLog(tabId);
  let items = [...l.network.values()].map((r) => ({ ...r, url: redactUrl(r.url) }));
  if (urlPattern) items = items.filter((r) => r.url.includes(urlPattern));
  const total = items.length;
  items = items.slice(-limit);
  if (clear) l.network.clear();
  if (!items.length)
    return attached.has(tabId)
      ? `No network requests${urlPattern ? ` matching "${urlPattern}"` : ""} recorded.`
      : "No requests recorded yet (recording starts with the first browser action on this tab).";
  const size = (n) => (n == null ? "" : n > 1024 * 1024 ? `${(n / 1048576).toFixed(1)} MB` : n > 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
  let out = items
    .map((r) => {
      const st = r.failed ? `FAILED(${r.failed})` : r.status ?? "pending";
      return `${r.method} ${st} ${r.type} ${r.url.slice(0, 500)}${r.mime ? ` [${r.mime}]` : ""}${r.size != null ? ` ${size(r.size)}` : ""}`;
    })
    .join("\n");
  if (total > items.length) out = `(showing the last ${items.length} of ${total} requests)\n` + out;
  return out;
}

// ------------------------------------------------------------------ input
const KEYMAP = {
  enter: ["Enter", "Enter", 13, "\r"], return: ["Enter", "Enter", 13, "\r"], kp_enter: ["Enter", "NumpadEnter", 13, "\r"],
  tab: ["Tab", "Tab", 9], escape: ["Escape", "Escape", 27], esc: ["Escape", "Escape", 27],
  backspace: ["Backspace", "Backspace", 8], delete: ["Delete", "Delete", 46], del: ["Delete", "Delete", 46],
  insert: ["Insert", "Insert", 45], home: ["Home", "Home", 36], end: ["End", "End", 35],
  pageup: ["PageUp", "PageUp", 33], page_up: ["PageUp", "PageUp", 33], prior: ["PageUp", "PageUp", 33],
  pagedown: ["PageDown", "PageDown", 34], page_down: ["PageDown", "PageDown", 34], next: ["PageDown", "PageDown", 34],
  arrowup: ["ArrowUp", "ArrowUp", 38], up: ["ArrowUp", "ArrowUp", 38],
  arrowdown: ["ArrowDown", "ArrowDown", 40], down: ["ArrowDown", "ArrowDown", 40],
  arrowleft: ["ArrowLeft", "ArrowLeft", 37], left: ["ArrowLeft", "ArrowLeft", 37],
  arrowright: ["ArrowRight", "ArrowRight", 39], right: ["ArrowRight", "ArrowRight", 39],
  space: [" ", "Space", 32, " "], spacebar: [" ", "Space", 32, " "],
  capslock: ["CapsLock", "CapsLock", 20], contextmenu: ["ContextMenu", "ContextMenu", 93], menu: ["ContextMenu", "ContextMenu", 93],
};
for (let i = 1; i <= 12; i++) KEYMAP[`f${i}`] = [`F${i}`, `F${i}`, 111 + i];
const PUNCT = {
  "-": ["Minus", 189], "=": ["Equal", 187], ",": ["Comma", 188], ".": ["Period", 190], "/": ["Slash", 191],
  ";": ["Semicolon", 186], "'": ["Quote", 222], "[": ["BracketLeft", 219], "]": ["BracketRight", 221],
  "\\": ["Backslash", 220], "`": ["Backquote", 192],
};
const MODS = {
  alt: ["Alt", "AltLeft", 18, 1], option: ["Alt", "AltLeft", 18, 1],
  ctrl: ["Control", "ControlLeft", 17, 2], control: ["Control", "ControlLeft", 17, 2],
  meta: ["Meta", "MetaLeft", 91, 4], cmd: ["Meta", "MetaLeft", 91, 4], command: ["Meta", "MetaLeft", 91, 4],
  super: ["Meta", "MetaLeft", 91, 4], win: ["Meta", "MetaLeft", 91, 4], windows: ["Meta", "MetaLeft", 91, 4],
  shift: ["Shift", "ShiftLeft", 16, 8],
};
const isMac = /mac/i.test(navigator.userAgentData?.platform || navigator.platform || "");
const MAC_COMMANDS = { a: "selectAll", c: "copy", x: "cut", v: "paste", z: "undo" };

export function modifierMask(s) {
  let m = 0;
  for (const part of String(s || "").toLowerCase().split("+").filter(Boolean)) {
    if (!MODS[part]) throw new Error(`Unknown modifier "${part}". Use ctrl, shift, alt, cmd (meta) or win.`);
    m |= MODS[part][3];
  }
  return m;
}

function keyInfo(name, shift) {
  const k = KEYMAP[name.toLowerCase()];
  if (k) return { key: k[0], code: k[1], keyCode: k[2], text: k[3] };
  if (name.length === 1) {
    const ch = name;
    if (/[a-z]/i.test(ch)) {
      const up = ch.toUpperCase();
      const key = shift ? up : ch.toLowerCase();
      return { key, code: `Key${up}`, keyCode: up.charCodeAt(0), text: key };
    }
    if (/[0-9]/.test(ch)) return { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0), text: ch };
    if (PUNCT[ch]) return { key: ch, code: PUNCT[ch][0], keyCode: PUNCT[ch][1], text: ch };
    return { key: ch, code: "", keyCode: 0, text: ch };
  }
  throw new Error(`Unknown key "${name}". Examples: Enter, Tab, Escape, Backspace, ArrowDown, PageDown, F5, a, ctrl+a.`);
}

// "ctrl+shift+a", "Return", "space"
export async function pressCombo(tabId, combo) {
  const parts = combo.split("+");
  let main = parts.pop();
  if (main === "" && combo.endsWith("+")) main = "+"; // "ctrl++"
  const mods = parts.map((p) => {
    const m = MODS[p.toLowerCase()];
    if (!m) throw new Error(`Unknown modifier "${p}" in "${combo}".`);
    return m;
  });
  let mask = 0;
  for (const m of mods) mask |= m[3];
  if ((mask & 6) && /^(=|-|\+|0)$/.test(main)) throw new Error("Page zoom shortcuts are not supported. Use the computer zoom action to magnify a region instead.");
  const k = keyInfo(main, !!(mask & 8));
  for (const m of mods) {
    await send(tabId, "Input.dispatchKeyEvent", { type: "rawKeyDown", key: m[0], code: m[1], windowsVirtualKeyCode: m[2], modifiers: mask });
  }
  const text = mask & 7 ? undefined : k.text;
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers: mask };
  const down = { ...base, type: text ? "keyDown" : "rawKeyDown", text, unmodifiedText: text };
  if (isMac && mask & 4 && MAC_COMMANDS[k.key.toLowerCase()]) down.commands = [MAC_COMMANDS[k.key.toLowerCase()]];
  await send(tabId, "Input.dispatchKeyEvent", down);
  await send(tabId, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  for (const m of mods.reverse()) {
    await send(tabId, "Input.dispatchKeyEvent", { type: "keyUp", key: m[0], code: m[1], windowsVirtualKeyCode: m[2], modifiers: 0 });
  }
}

const BUTTONS = { left: 1, right: 2, middle: 4 };
export async function mouse(tabId, type, x, y, opts = {}) {
  await send(tabId, "Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: opts.button || (type === "mouseMoved" ? "none" : "left"),
    buttons: opts.buttons ?? (type === "mousePressed" || (type === "mouseMoved" && opts.dragging) ? BUTTONS[opts.button || "left"] : 0),
    clickCount: opts.clickCount || 0,
    modifiers: opts.modifiers || 0,
    deltaX: opts.deltaX,
    deltaY: opts.deltaY,
  });
}

export async function click(tabId, x, y, { button = "left", count = 1, modifiers = 0 } = {}) {
  await mouse(tabId, "mouseMoved", x, y, { modifiers });
  for (let i = 1; i <= count; i++) {
    await mouse(tabId, "mousePressed", x, y, { button, clickCount: i, modifiers });
    await mouse(tabId, "mouseReleased", x, y, { button, clickCount: i, modifiers });
  }
}

export async function drag(tabId, [x1, y1], [x2, y2]) {
  await mouse(tabId, "mouseMoved", x1, y1);
  await mouse(tabId, "mousePressed", x1, y1, { clickCount: 1 });
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    const x = x1 + ((x2 - x1) * i) / steps, y = y1 + ((y2 - y1) * i) / steps;
    await mouse(tabId, "mouseMoved", x, y, { dragging: true });
    await new Promise((r) => setTimeout(r, 16));
  }
  await mouse(tabId, "mouseReleased", x2, y2, { clickCount: 1 });
}

export async function wheel(tabId, x, y, dx, dy) {
  await mouse(tabId, "mouseWheel", x, y, { deltaX: dx, deltaY: dy, button: "none" });
}

export async function insertText(tabId, text) {
  await send(tabId, "Input.insertText", { text });
}
