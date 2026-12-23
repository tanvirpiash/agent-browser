#!/usr/bin/env bash
# End-to-end test: headless Chromium + extension + agent-browser CLI + MCP mode.
# Usage: test/run-e2e.sh   (set CHROMIUM=/path/to/chromium if needed; branded Chrome ignores --load-extension)
T="$(cd "$(dirname "$0")" && pwd)"; EXT="$T/../extension"; P="$T/profile"
rm -rf "$P"
python3 -m http.server 18799 --bind 127.0.0.1 --directory "$T" >/dev/null 2>&1 & HTTP=$!
"${CHROMIUM:-$(command -v chromium || command -v chromium-browser)}" --headless=new --no-first-run --user-data-dir="$P" --disable-extensions-except="$EXT" --load-extension="$EXT" about:blank >/tmp/ab-chromium.log 2>&1 & CHR=$!
cleanup() { kill $HTTP $CHR 2>/dev/null; pkill -f "^[^ ]*bun [^ ]*server/server.js --daemon"; sleep 1; rm -rf "$P"; }
trap cleanup EXIT
sleep 2
export PATH=/usr/bin:/bin:$HOME/.local/bin
agent-browser open 127.0.0.1:18799/page.html
agent-browser snapshot | tail -5
agent-browser type 1 bun works --submit
agent-browser wait "Submitted: bun works" 5
agent-browser select 2 Blue
agent-browser go example.com
echo "--- hub runtime:"; ps -eo args | grep "[s]erver.js --daemon"
echo "--- web page origin must be refused:"
"$HOME/.bun/bin/bun" -e 'const W=require(process.argv[1]);const ws=new W("ws://127.0.0.1:18765",{headers:{Origin:"https://evil.com"}});ws.on("open",()=>{console.log("ACCEPTED (BAD)");process.exit()});ws.on("error",e=>{console.log("refused:",e.message);process.exit()})' "$T/../server/node_modules/ws"
echo "--- MCP mode under bun (shares the hub as peer):"
timeout 60 "$HOME/.bun/bin/bun" "$T/smoke.mjs" http://127.0.0.1:18799/page.html 2>&1 | grep -E "^tools:|^===|Found|ERROR" | cut -c1-90 | head -14
