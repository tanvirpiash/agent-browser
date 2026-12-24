#!/usr/bin/env bash
# End-to-end test: headless Chromium + extension + agent-browser CLI + MCP mode.
# Usage: test/run-e2e.sh   (set CHROMIUM=/path/to/chromium if needed; branded Chrome ignores --load-extension)
T="$(cd "$(dirname "$0")" && pwd)"; EXT="$T/../extension"; P="$T/profile"
BUN="${BUN:-$(command -v bun || echo "$HOME/.bun/bin/bun")}"
export CDP_PORT=9333 HTTP_PORT=18799
rm -rf "$P"
python3 -m http.server $HTTP_PORT --bind 127.0.0.1 --directory "$T" >/dev/null 2>&1 & HTTP=$!
"${CHROMIUM:-$(command -v chromium || command -v chromium-browser)}" --headless=new --no-first-run --user-data-dir="$P" \
  --remote-debugging-port=$CDP_PORT --disable-extensions-except="$EXT" --load-extension="$EXT" about:blank >/tmp/ab-chromium.log 2>&1 & CHR=$!
cleanup() { kill $HTTP $CHR 2>/dev/null; pkill -f "^[^ ]*bun [^ ]*server/server.js --daemon"; sleep 1; rm -rf "$P"; }
trap cleanup EXIT
sleep 3
"$BUN" "$T/e2e.mjs"
