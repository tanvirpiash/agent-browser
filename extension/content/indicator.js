// Agent Browser visual indicator: glowing border while an agent works in this tab, an
// animated cursor that shows where it clicks, and a Stop button.
(() => {
  if (globalThis.__abIndicator) return;
  globalThis.__abIndicator = true;

  let host = null, root = null, glow = null, cursor = null, stopBar = null;
  let cx = null, cy = null;
  let hidden = false;

  function ensure() {
    if (host && host.isConnected) return;
    host = document.createElement("agent-browser-indicator");
    host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
<style>
  .glow{position:fixed;inset:0;pointer-events:none;opacity:0;transition:opacity .3s;
    box-shadow:inset 0 0 0 3px rgba(217,119,6,.9),inset 0 0 28px 6px rgba(245,158,11,.55);
    animation:pulse 2s ease-in-out infinite}
  .glow.on{opacity:1}
  @keyframes pulse{0%,100%{box-shadow:inset 0 0 0 3px rgba(217,119,6,.9),inset 0 0 22px 4px rgba(245,158,11,.45)}
    50%{box-shadow:inset 0 0 0 3px rgba(217,119,6,1),inset 0 0 36px 10px rgba(245,158,11,.7)}}
  .cursor{position:fixed;left:0;top:0;width:22px;height:22px;pointer-events:none;opacity:0;
    transition:transform .35s cubic-bezier(.3,.7,.3,1),opacity .2s;filter:drop-shadow(0 1px 2px rgba(0,0,0,.45))}
  .cursor.on{opacity:1}
  .ripple{position:fixed;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;pointer-events:none;
    border:3px solid rgba(234,88,12,.95);animation:rip .55s ease-out forwards}
  @keyframes rip{from{transform:scale(.3);opacity:1}to{transform:scale(1.6);opacity:0}}
  .bar{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);display:none;align-items:center;gap:10px;
    background:#1f1f1f;color:#fff;font:500 13px system-ui,sans-serif;padding:7px 8px 7px 14px;border-radius:999px;
    box-shadow:0 4px 18px rgba(0,0,0,.35);pointer-events:auto}
  .bar.on{display:flex}
  .dot{width:8px;height:8px;border-radius:50%;background:#f59e0b;animation:blink 1.2s infinite}
  @keyframes blink{50%{opacity:.3}}
  .bar button{all:unset;cursor:pointer;background:#dc2626;color:#fff;font:600 12px system-ui,sans-serif;padding:5px 12px;border-radius:999px}
  .bar button:hover{background:#b91c1c}
</style>
<div class="glow"></div>
<svg class="cursor" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7 1.6-3.6 6.9z" fill="#ea580c" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>
<div class="bar"><span class="dot"></span><span class="label">Agent is using this tab</span><button>Stop</button></div>`;
    glow = root.querySelector(".glow");
    cursor = root.querySelector(".cursor");
    stopBar = root.querySelector(".bar");
    stopBar.querySelector("button").addEventListener("click", (e) => {
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: "stop" }).catch(() => {});
      setActive(false, "");
    });
    (document.documentElement || document).appendChild(host);
  }

  function setActive(on, label) {
    ensure();
    glow.classList.toggle("on", on);
    stopBar.classList.toggle("on", on);
    if (label) stopBar.querySelector(".label").textContent = label;
    if (!on) cursor.classList.remove("on");
  }

  function moveCursor(x, y) {
    ensure();
    if (cx == null) {
      cx = innerWidth / 2;
      cy = innerHeight / 2;
      cursor.style.transition = "none";
      cursor.style.transform = `translate(${cx - 3}px,${cy - 2}px)`;
      cursor.getBoundingClientRect();
      cursor.style.transition = "";
    }
    cursor.classList.add("on");
    cursor.style.transform = `translate(${x - 3}px,${y - 2}px)`;
    cx = x;
    cy = y;
  }

  function ripple(x, y) {
    if (hidden) return;
    const r = document.createElement("div");
    r.className = "ripple";
    r.style.left = x + "px";
    r.style.top = y + "px";
    root.appendChild(r);
    setTimeout(() => r.remove(), 600);
  }

  chrome.runtime.onMessage.addListener((m, _s, send) => {
    if (!m || !m.ab) return;
    switch (m.ab) {
      case "active":
        setActive(m.on, m.label);
        break;
      case "cursor":
        moveCursor(m.x, m.y);
        if (m.click) setTimeout(() => ripple(m.x, m.y), 300);
        break;
      case "hide":
        // hide everything for a clean screenshot, answer after the next paint
        hidden = true;
        if (host) host.style.display = "none";
        requestAnimationFrame(() => requestAnimationFrame(() => send(true)));
        return true;
      case "show":
        hidden = false;
        if (host) host.style.display = "";
        break;
    }
    send(true);
  });
})();
