#!/bin/bash
# Builds "Atlas IDE.app" and installs it to ~/Applications (no admin rights needed).
# Requires: Xcode command line tools (python3 >= 3.9), Rust (https://rustup.rs) and Node 22.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IDE="$ROOT/apps/ide"
PARTS="$IDE/build"
DEST="${ATLAS_INSTALL_DIR:-$HOME/Applications}"
[ -d "$ROOT/.tools/node/bin" ] && export PATH="$ROOT/.tools/node/bin:$PATH"
export PATH="$HOME/.cargo/bin:$PATH"
command -v cargo >/dev/null || { echo "Rust is missing. Install it from https://rustup.rs"; exit 1; }
command -v npm >/dev/null || { echo "Node is missing. Run scripts/build_macos_app.sh once, or install Node 22."; exit 1; }

echo "==> Building UI"
(cd "$ROOT/apps/desktop" && { [ -d node_modules ] || npm ci; } && npm run build >/dev/null)

echo "==> Collecting the engine"
rm -rf "$PARTS/backend" "$PARTS/ui" "$PARTS/pylib"
mkdir -p "$PARTS/backend"
cp -R "$ROOT/apps/desktop/dist" "$PARTS/ui"
rsync -a --exclude '__pycache__' "$ROOT/backend/atlas" "$PARTS/backend/"
/usr/bin/python3 -m pip install -q --disable-pip-version-check --no-compile --target "$PARTS/pylib" -r "$ROOT/backend/requirements.txt"
find "$PARTS/pylib" -name '__pycache__' -prune -exec rm -rf {} +

echo "==> Adding the editor"
"$ROOT/scripts/get_editor.sh"

echo "==> Building the app"
(cd "$IDE" && npx --yes @tauri-apps/cli@2 build --bundles app)
APP="$IDE/target/release/bundle/macos/Atlas IDE.app"
rm -rf "$APP/Contents/Resources/editor"
cp -R "$PARTS/editor" "$APP/Contents/Resources/editor"

SIGN_IDENTITY="${ATLAS_CODESIGN_IDENTITY:-$(/usr/bin/security find-identity -v -p codesigning 2>/dev/null | awk -F '"' '/Apple Development:/ { print $2; exit }')}"
codesign --force --deep --sign "${SIGN_IDENTITY:--}" "$APP"

echo "==> Installing to $DEST"
mkdir -p "$DEST"
rm -rf "$DEST/Atlas IDE.app"
cp -R "$APP" "$DEST/"
du -sh "$DEST/Atlas IDE.app"
echo "Done: $DEST/Atlas IDE.app"
