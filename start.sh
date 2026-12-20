#!/usr/bin/env sh
# Start Tidewinds on macOS or Linux. Then open http://localhost:3000 in a browser.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18 or newer is required. Install it from https://nodejs.org"
  exit 1
fi
exec node server.js
