// Agent Browser extension: connects to the local MCP bridge and executes browser actions.
const PORT = 18765;
const URL_WS = `ws://127.0.0.1:${PORT}`;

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
    try { msg = JSON.parse(ev.data); } catch { return; }
    const { id, method, params = {} } = msg;
    let reply;
    try {
      const fn = handlers[method];
      if (!fn) throw new Error(`Unknown method ${method}`);
      reply = { id, result: await fn(params) };
    } catch (e) {
      reply = { id, error: e?.message || String(e) };
    }
    if (ws?.readyState === 1) ws.send(JSON.stringify(reply));
  };
}

// wake up periodically (service worker may have been stopped) and reconnect
chrome.alarms.create("ab-keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
chrome.runtime.onMessage.addListener((m, _s, send) => {
  if (m.type === "status") send({ connected: ws?.readyState === 1 });
  if (m.type === "reconnect") {
    try { ws?.close(); } catch {}
    ws = null;
    connect();
    send({ ok: true });
  }
  return true;
});
connect();

// ------------------------------------------------------------------ helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const currentTabs = new Map(); // agent client id -> tab id

async function getTab(p) {
  const id = currentTabs.get(p._client);
  if (id != null) {
    try { return await chrome.tabs.get(id); } catch { currentTabs.delete(p._client); }
  }
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!t) throw new Error("No tab available. Use browser_new_tab.");
  currentTabs.set(p._client, t.id);
  return t;
}

async function waitLoad(tabId, timeout = 15000) {
  await sleep(300);
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t.status === "complete") return t;
    } catch { return null; }
    await sleep(200);
  }
  return chrome.tabs.get(tabId).catch(() => null);
}

// "example.com" -> "https://example.com", "localhost:3000" -> "http://localhost:3000"
const fixUrl = (u) => {
  u = (u || "").trim();
  if (!u || /^[a-z][a-z0-9+.-]*:/i.test(u) && !/^(localhost|[\d.]+):\d/i.test(u)) return u || "about:blank";
  return (/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(u) ? "http://" : "https://") + u;
};

const pageInfo = (t) => (t ? `Page: "${t.title}" ${t.url}` : "");

async function run(tabId, func, args = []) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  if (r?.result && r.result.__error) throw new Error(r.result.__error);
  return r?.result;
}

// --- Chrome DevTools Protocol (real, "trusted" mouse/keyboard events)
const attached = new Set();
chrome.debugger.onDetach.addListener((src) => attached.delete(src.tabId));
chrome.tabs.onRemoved.addListener((id) => {
  attached.delete(id);
  for (const [c, t] of currentTabs) if (t === id) currentTabs.delete(c);
});

async function cdp(tabId, method, params = {}) {
  if (!attached.has(tabId)) {
    await chrome.debugger.attach({ tabId }, "1.3");
    attached.add(tabId);
  }
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function mouseClick(tabId, x, y, count = 1) {
  await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (let i = 1; i <= count; i++) {
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: i });
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: i });
  }
}

const KEYS = {
  Enter: [13, "\r"], Tab: [9, ""], Escape: [27, ""], Backspace: [8, ""], Delete: [46, ""],
  ArrowUp: [38, ""], ArrowDown: [40, ""], ArrowLeft: [37, ""], ArrowRight: [39, ""],
  Home: [36, ""], End: [35, ""], PageUp: [33, ""], PageDown: [34, ""], Space: [32, " "], " ": [32, " "],
};
const MODS = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Command: 4, Shift: 8 };

async function pressKey(tabId, combo) {
  const parts = combo.split("+");
  let key = parts.pop();
  let modifiers = 0;
  for (const m of parts) modifiers |= MODS[m] || 0;
  if (key === "Space") key = " ";
  let [code, text] = KEYS[key] || [key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0, key.length === 1 ? key : ""];
  if (modifiers & 7) text = ""; // shortcuts don't insert text
  const codeName = key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key === " " ? "Space" : key;
  const base = { key, code: codeName, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers };
  await cdp(tabId, "Input.dispatchKeyEvent", { ...base, type: text ? "keyDown" : "rawKeyDown", text: text || undefined });
  await cdp(tabId, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
}

// ------------------------------------------------------------------ in-page functions
// (these run inside the web page, so they must be self-contained)

function pageSnapshot(viewportOnly, maxChars) {
  const S = (window.__agentBrowser ||= { refs: new Map(), next: 1 });
  S.refs.clear();
  S.next = 1;
  const out = [];
  let size = 0, truncated = false;
  const push = (line) => {
    if (truncated) return;
    if (size + line.length > maxChars) { truncated = true; return; }
    out.push(line); size += line.length + 1;
  };
  const vh = innerHeight, vw = innerWidth;
  const visCache = new WeakMap();
  const visible = (el) => {
    if (visCache.has(el)) return visCache.get(el);
    let v = true;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") v = false;
    else {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0 && st.overflow !== "visible") v = false;
      else if (viewportOnly && (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw)) v = false;
    }
    visCache.set(el, v);
    return v;
  };
  const clean = (s, n = 80) => {
    s = (s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  };
  const roleOf = (el) => {
    const r = el.getAttribute("role");
    if (r) return r;
    const t = el.tagName;
    if (t === "A") return "link";
    if (t === "BUTTON" || t === "SUMMARY") return "button";
    if (t === "SELECT") return "combobox";
    if (t === "TEXTAREA") return "textbox";
    if (t === "INPUT") {
      const ty = (el.type || "text").toLowerCase();
      if (["button", "submit", "reset", "image"].includes(ty)) return "button";
      if (ty === "checkbox" || ty === "radio") return ty;
      if (ty === "range") return "slider";
      if (ty === "file") return "file-upload";
      return ty === "search" ? "searchbox" : "textbox";
    }
    if (el.isContentEditable) return "textbox";
    return "clickable";
  };
  const nameOf = (el) => {
    let n = el.getAttribute("aria-label");
    if (!n && el.getAttribute("aria-labelledby"))
      n = el.getAttribute("aria-labelledby").split(" ").map((id) => document.getElementById(id)?.innerText || "").join(" ");
    if (!n && el.labels?.length) n = el.labels[0].innerText;
    if (!n && !["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName)) n = el.innerText;
    if (!n) n = el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("alt") || el.querySelector?.("img[alt]")?.alt;
    if (!n && el.tagName === "INPUT" && ["button", "submit", "reset"].includes(el.type)) n = el.value;
    return clean(n);
  };
  const INTERACTIVE =
    'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[contenteditable=""],[contenteditable=true],[onclick]';
  const isInteractive = (el) => el.matches(INTERACTIVE) || (el.tabIndex >= 0 && el.hasAttribute("tabindex"));
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "HEAD", "META", "LINK", "IFRAME"]);

  const walk = (node, insideInteractive) => {
    if (truncated) return;
    if (node.nodeType === 3) {
      if (insideInteractive) return;
      const t = clean(node.textContent, 300);
      if (t && node.parentElement && visible(node.parentElement)) push(t);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node;
    if (SKIP.has(el.tagName.toUpperCase())) return;
    if (!visible(el)) return;
    let inside = insideInteractive;
    if (!insideInteractive && isInteractive(el)) {
      const ref = S.next++;
      S.refs.set(ref, el);
      let line = `[${ref}] ${roleOf(el)} "${nameOf(el)}"`;
      if (el.tagName === "A") {
        const href = el.getAttribute("href") || "";
        if (href && !href.startsWith("javascript:")) line += ` -> ${clean(href, 100)}`;
      }
      if (["INPUT", "TEXTAREA"].includes(el.tagName)) {
        if (el.type === "checkbox" || el.type === "radio") line += el.checked ? " (checked)" : " (unchecked)";
        else if (el.value) line += ` value="${clean(el.value, 60)}"`;
      }
      if (el.tagName === "SELECT") {
        line += ` selected="${clean(el.selectedOptions[0]?.text, 40)}" options=[${[...el.options].slice(0, 15).map((o) => clean(o.text, 30)).join(" | ")}]`;
      }
      if (el.getAttribute("aria-checked")) line += ` (checked=${el.getAttribute("aria-checked")})`;
      if (el.getAttribute("aria-expanded")) line += ` (expanded=${el.getAttribute("aria-expanded")})`;
      if (el.disabled || el.getAttribute("aria-disabled") === "true") line += " (disabled)";
      if (el === document.activeElement) line += " (focused)";
      push(line);
      inside = true;
    } else if (/^H[1-6]$/.test(el.tagName)) {
      push(`${"#".repeat(+el.tagName[1])} ${clean(el.innerText, 150)}`);
      return;
    } else if (el.tagName === "IMG" && el.alt && !insideInteractive) {
      push(`[image: ${clean(el.alt, 80)}]`);
    }
    if (el.shadowRoot) for (const c of el.shadowRoot.childNodes) walk(c, inside);
    for (const c of el.childNodes) walk(c, inside);
  };
  walk(document.body, false);
  // collapse duplicate consecutive lines
  const lines = out.filter((l, i) => l !== out[i - 1]);
  let txt = `URL: ${location.href}\nTitle: ${document.title}\nScroll: ${Math.round(scrollY)}/${Math.max(0, document.documentElement.scrollHeight - innerHeight)}px\n\n` + lines.join("\n");
  if (truncated) txt += `\n\n[...truncated at ${maxChars} chars. Use viewportOnly=true and browser_scroll, or a larger maxChars]`;
  return txt;
}

function pageLocate(ref, focus) {
  const el = window.__agentBrowser?.refs.get(ref);
  if (!el || !el.isConnected) return { __error: `Ref ${ref} not found or stale. Take a new snapshot.` };
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  if (focus) el.focus();
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, tag: el.tagName, editable: el.isContentEditable };
}

function pageDomClick(ref) {
  const el = window.__agentBrowser?.refs.get(ref);
  if (!el || !el.isConnected) return { __error: `Ref ${ref} is stale. Take a new snapshot.` };
  el.click();
  return true;
}

function pagePrepareType(ref, clear) {
  const el = window.__agentBrowser?.refs.get(ref);
  if (!el || !el.isConnected) return { __error: `Ref ${ref} is stale. Take a new snapshot.` };
  el.scrollIntoView({ block: "center", behavior: "instant" });
  el.focus();
  if (clear) {
    if ("value" in el && typeof el.select === "function") el.select();
    else if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const s = getSelection(); s.removeAllRanges(); s.addRange(range);
    }
  }
  return true;
}

function pageDomType(ref, text, clear) {
  // fallback when the debugger can't be used: set value the way React etc. notice
  const el = window.__agentBrowser?.refs.get(ref);
  if (!el) return { __error: `Ref ${ref} is stale.` };
  el.focus();
  if (el.isContentEditable) {
    if (clear) document.execCommand("selectAll");
    document.execCommand("insertText", false, text);
  } else {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, (clear ? "" : el.value) + text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return true;
}

function pageSelect(ref, option) {
  const el = window.__agentBrowser?.refs.get(ref);
  if (!el || el.tagName !== "SELECT") return { __error: `Ref ${ref} is not a <select>. Take a new snapshot.` };
  const want = option.trim().toLowerCase();
  const o = [...el.options].find((o) => o.text.trim().toLowerCase() === want || o.value.toLowerCase() === want) ||
    [...el.options].find((o) => o.text.toLowerCase().includes(want));
  if (!o) return { __error: `No option "${option}". Options: ${[...el.options].map((o) => o.text.trim()).join(" | ")}` };
  el.value = o.value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return `Selected "${o.text.trim()}"`;
}

function pageScroll(direction, amount, ref) {
  if (ref != null) {
    const el = window.__agentBrowser?.refs.get(ref);
    if (!el) return { __error: `Ref ${ref} is stale.` };
    el.scrollIntoView({ block: "center", behavior: "instant" });
  } else {
    const a = amount || Math.round(innerHeight * 0.8);
    // scroll the page, or the biggest scrollable element if the page itself doesn't scroll
    let target = document.scrollingElement;
    if (target.scrollHeight <= innerHeight + 5) {
      const cands = [...document.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(e).overflowY));
      cands.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth);
      if (cands[0]) target = cands[0];
    }
    if (direction === "top") target.scrollTop = 0;
    else if (direction === "bottom") target.scrollTop = target.scrollHeight;
    else target.scrollBy(0, direction === "up" ? -a : a);
  }
  const s = document.scrollingElement;
  return `Scroll position ${Math.round(s.scrollTop)}/${s.scrollHeight - innerHeight}px`;
}

function pageText(maxChars) {
  const t = document.body.innerText.replace(/\n{3,}/g, "\n\n");
  return `URL: ${location.href}\nTitle: ${document.title}\n\n` + (t.length > maxChars ? t.slice(0, maxChars) + "\n[...truncated]" : t);
}

function pageHasText(text) {
  return document.body.innerText.toLowerCase().includes(text.toLowerCase());
}

// ------------------------------------------------------------------ handlers
const handlers = {
  async tabs(p) {
    const cur = (await getTab(p).catch(() => null))?.id;
    const tabs = await chrome.tabs.query({});
    return tabs.map((t) => ({ tabId: t.id, title: t.title, url: t.url, active: t.active, current: t.id === cur }));
  },

  async newTab(p) {
    const t = await chrome.tabs.create({ url: fixUrl(p.url), active: true });
    currentTabs.set(p._client, t.id);
    return `Opened tab ${t.id}. ${pageInfo(await waitLoad(t.id))}`;
  },

  async selectTab(p) {
    const t = await chrome.tabs.update(p.tabId, { active: true });
    await chrome.windows.update(t.windowId, { focused: true });
    currentTabs.set(p._client, t.id);
    return `Current tab is now ${t.id}. ${pageInfo(t)}`;
  },

  async closeTab(p) {
    const id = p.tabId ?? (await getTab(p)).id;
    await chrome.tabs.remove(id);
    return `Closed tab ${id}`;
  },

  async navigate(p) {
    const t = await getTab(p);
    const u = p.url.trim();
    if (u === "back") await chrome.tabs.goBack(t.id);
    else if (u === "forward") await chrome.tabs.goForward(t.id);
    else if (u === "reload") await chrome.tabs.reload(t.id);
    else await chrome.tabs.update(t.id, { url: fixUrl(u) });
    return pageInfo(await waitLoad(t.id));
  },

  async snapshot(p) {
    const t = await getTab(p);
    return run(t.id, pageSnapshot, [!!p.viewportOnly, p.maxChars || 25000]);
  },

  async click(p) {
    const t = await getTab(p);
    let x = p.x, y = p.y;
    if (p.ref != null) ({ x, y } = await run(t.id, pageLocate, [p.ref, false]));
    if (x == null || y == null) throw new Error("Give a ref (or x and y).");
    try {
      await mouseClick(t.id, x, y, p.double ? 2 : 1);
    } catch (e) {
      if (p.ref == null) throw e;
      await run(t.id, pageDomClick, [p.ref]); // debugger not allowed here: plain DOM click
    }
    return `Clicked. ${pageInfo(await waitLoad(t.id))}`;
  },

  async hover(p) {
    const t = await getTab(p);
    const { x, y } = await run(t.id, pageLocate, [p.ref, false]);
    await cdp(t.id, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    return "Hovered.";
  },

  async type(p) {
    const t = await getTab(p);
    const clear = p.clear !== false;
    try {
      const { x, y, tag } = await run(t.id, pageLocate, [p.ref, false]);
      if (tag !== "SELECT") await mouseClick(t.id, x, y); // real click focuses like a user
      await run(t.id, pagePrepareType, [p.ref, clear]);
      if (clear) await pressKey(t.id, "Delete");
      await cdp(t.id, "Input.insertText", { text: p.text });
    } catch (e) {
      if (/stale|not found/.test(e.message)) throw e;
      await run(t.id, pageDomType, [p.ref, p.text, clear]);
    }
    if (p.submit) {
      try { await pressKey(t.id, "Enter"); } catch {}
      return `Typed and submitted. ${pageInfo(await waitLoad(t.id))}`;
    }
    return `Typed "${p.text}".`;
  },

  async pressKey(p) {
    const t = await getTab(p);
    await pressKey(t.id, p.key);
    return `Pressed ${p.key}. ${pageInfo(await waitLoad(t.id))}`;
  },

  async select(p) {
    const t = await getTab(p);
    return run(t.id, pageSelect, [p.ref, p.option]);
  },

  async scroll(p) {
    const t = await getTab(p);
    return run(t.id, pageScroll, [p.direction || "down", p.amount || 0, p.ref ?? null]);
  },

  async getText(p) {
    const t = await getTab(p);
    return run(t.id, pageText, [p.maxChars || 30000]);
  },

  async wait(p) {
    const t = await getTab(p);
    const secs = p.seconds ?? (p.text ? 10 : 2);
    if (!p.text) {
      await sleep(secs * 1000);
      return `Waited ${secs}s. ${pageInfo(await chrome.tabs.get(t.id))}`;
    }
    const end = Date.now() + secs * 1000;
    while (Date.now() < end) {
      if (await run(t.id, pageHasText, [p.text]).catch(() => false)) return `Found "${p.text}".`;
      await sleep(500);
    }
    throw new Error(`"${p.text}" did not appear within ${secs}s`);
  },

  async eval(p) {
    const t = await getTab(p);
    const r = await cdp(t.id, "Runtime.evaluate", { expression: p.expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    const v = r.result.value;
    return v === undefined ? "undefined" : typeof v === "string" ? v : JSON.stringify(v, null, 2);
  },

  async screenshot(p) {
    const t = await getTab(p);
    if (!t.active) {
      await chrome.tabs.update(t.id, { active: true });
      await sleep(300);
    }
    const url = await chrome.tabs.captureVisibleTab(t.windowId, { format: "jpeg", quality: 70 });
    return { mimeType: "image/jpeg", data: url.split(",")[1] };
  },
};
