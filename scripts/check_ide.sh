#!/bin/bash
# Opens a built "Atlas IDE.app" with empty data, checks that its engine answers, then quits it
# and checks that nothing is left running.
set -euo pipefail
APP="${1:?path to Atlas IDE.app}"
EDITOR="$APP/Contents/Resources/editor"
"$EDITOR/node" "$EDITOR/server/out/server-main.js" --version >/dev/null
DATA="$(mktemp -d)"
ATLAS_DATA_DIR="$DATA" "$APP/Contents/MacOS/atlas-ide" & PID=$!
trap 'kill "$PID" 2>/dev/null || true; rm -rf "$DATA"' EXIT
for _ in $(seq 60); do [ -s "$DATA/port" ] && break; kill -0 "$PID"; sleep 1; done
PORT="$(cat "$DATA/port")"
curl -fsS "http://127.0.0.1:$PORT/" | grep -q '<title>Atlas</title>'
[ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/meta")" = 401 ]
sleep 3
kill -0 "$PID"
ENGINE="$(pgrep -P "$PID" -f atlas.main)"
kill "$PID"
for _ in $(seq 15); do kill -0 "$ENGINE" 2>/dev/null || { echo "Atlas IDE opens, answers and quits cleanly."; exit 0; }; sleep 1; done
echo "The engine kept running after the app quit."; exit 1
