const s = document.getElementById("s");
async function refresh() {
  const { connected } = await chrome.runtime.sendMessage({ type: "status" });
  s.textContent = connected ? "connected" : "not connected";
  s.className = connected ? "on" : "off";
}
document.getElementById("r").onclick = async () => {
  await chrome.runtime.sendMessage({ type: "reconnect" });
  setTimeout(refresh, 800);
};
refresh();
