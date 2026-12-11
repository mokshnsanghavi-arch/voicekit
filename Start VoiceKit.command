#!/bin/bash
# Double-click to install, build and run VoiceKit at http://localhost:4321
cd "$(dirname "$0")" || exit 1

# Find Node (Homebrew, nvm, fnm, volta, official installer)
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm:$PATH"
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
command -v fnm >/dev/null 2>&1 && eval "$(fnm env)" >/dev/null 2>&1

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Node.js is not installed. Install Node 22 or newer from https://nodejs.org (LTS),"
  echo "then double-click 'Start VoiceKit' again."
  open "https://nodejs.org/en/download"
  read -r -p "Press Return to close..."
  exit 1
fi

MAJOR=$(node -p 'process.versions.node.split(".")[0]')
echo "Using Node $(node -v)"
if [ "$MAJOR" -lt 22 ]; then
  echo "VoiceKit needs Node 22 or newer. Update from https://nodejs.org, then try again."
  open "https://nodejs.org/en/download"
  read -r -p "Press Return to close..."
  exit 1
fi

set -e
if [ ! -d node_modules ]; then
  echo "Installing packages (first run only, takes a minute or two)..."
  npm install
fi
echo "Building the site..."
npm run build

echo ""
echo "VoiceKit is running at http://localhost:4321  (keep this window open; close it to stop)"
( sleep 2; open "http://localhost:4321/read-aloud/" ) &
npm run preview
