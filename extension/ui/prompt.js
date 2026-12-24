const id = new URLSearchParams(location.search).get("id");
const $ = (x) => document.getElementById(x);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function button(label, choice, cls) {
  const b = document.createElement("button");
  b.textContent = label;
  if (cls) b.className = cls;
  b.onclick = async () => {
    await chrome.runtime.sendMessage({ type: "promptReply", id, choice });
    window.close();
  };
  $("btns").appendChild(b);
}

(async () => {
  const info = await chrome.runtime.sendMessage({ type: "promptInfo", id });
  if (!info) {
    $("body").textContent = "This request has expired.";
    setTimeout(() => window.close(), 1500);
    return;
  }
  if (info.kind === "plan") {
    $("title").textContent = `${info.agent} proposes a plan`;
    $("body").innerHTML =
      `<div class="box"><b>Sites it will use</b><ul>${info.domains.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>` +
      `<b>Approach</b><ol>${info.approach.map((a) => `<li>${esc(a)}</li>`).join("")}</ol></div>` +
      `<small>The agent wrote this plan. If you approve, it can act on these sites without asking again in this session.</small>`;
    button("Approve", "session", "primary");
    button("Approve and always allow", "always");
    button("Reject", "decline", "no");
  } else {
    $("title").textContent = `Allow ${info.agent} to act on this site?`;
    $("body").innerHTML =
      `<div class="box">The agent wants to <b>${esc(info.action)}</b> on<br><span class="host">${esc(info.host)}</span>` +
      `<br><small>${esc(info.url.slice(0, 160))}</small></div>` +
      `<small>It acts as you, with your logins on this site.</small>`;
    button("Allow for this session", "session", "primary");
    button("Always allow", "always");
    button("Decline", "decline", "no");
  }
  $("foot").textContent = 'Turn off these questions in the Agent Browser popup ("Act without asking").';
})();
