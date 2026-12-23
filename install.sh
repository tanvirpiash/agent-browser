#!/usr/bin/env bash
# Installs the `agent-browser` command. Does not touch any agent CLI config.
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"

if ! command -v bun >/dev/null; then
  if [ -x "$HOME/.bun/bin/bun" ]; then export PATH="$HOME/.bun/bin:$PATH"
  else
    echo "Bun is not installed. Installing it (https://bun.sh)..."
    curl -fsSL https://bun.sh/install | bash
    export PATH="$HOME/.bun/bin:$PATH"
  fi
fi

echo "Installing libraries..."
(cd "$DIR/server" && bun install --production --silent)
chmod +x "$DIR/server/cli.js" "$DIR/server/server.js"

mkdir -p "$HOME/.local/bin"
# small launcher with bun's full path, so it works even where ~/.bun/bin is not on PATH
rm -f "$HOME/.local/bin/agent-browser"
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$(command -v bun)" "$DIR/server/cli.js" > "$HOME/.local/bin/agent-browser"
chmod +x "$HOME/.local/bin/agent-browser"
echo "Installed: $HOME/.local/bin/agent-browser"

case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo
     echo "NOTE: ~/.local/bin is not on your PATH. Add this line to ~/.bashrc or ~/.zshrc, then open a new terminal:"
     echo '  export PATH="$HOME/.local/bin:$PATH"' ;;
esac

echo
echo "Last step: load the extension in your browser:"
echo "  open brave://extensions (or chrome://extensions) -> Developer mode ON -> Load unpacked -> $DIR/extension"
echo "Then test:  agent-browser open example.com && agent-browser snapshot"
