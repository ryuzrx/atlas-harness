#!/bin/bash
# Puts VS Code's open-source editor (code-server's build of it, MIT) into apps/ide/build/editor for Atlas IDE.
# Usage: scripts/get_editor.sh [macos-arm64|macos-amd64|linux-amd64]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION=4.151.0
case "$(uname -s)-$(uname -m)" in Darwin-arm64) HERE=macos-arm64 ;; Darwin-x86_64) HERE=macos-amd64 ;; *) HERE=linux-amd64 ;; esac
WANT="${1:-$HERE}"
case "$WANT" in
  macos-arm64) SUM=8c52d4e66586bd2ba4c5d29ebd013d9a6a6f0e66f4d7ce65f56c9d09aa78cdc5 ;;
  macos-amd64) SUM=91fd50e7cc3671f37975b97d4ae47fd91d8e5a4a65fcc4a8c6b15dfa6b8457f8 ;;
  linux-amd64) SUM=91df6a8166151ff511b353a9e6b55eb07ac510c72f22d1ec2b6283e97a3bdd1a ;;
  *) echo "No editor build for $WANT"; exit 1 ;;
esac
OUT="$ROOT/apps/ide/build/editor"
CACHE="${ATLAS_CACHE:-$ROOT/.tools}/editor-$VERSION-$WANT.tar.gz"
sum() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

if [ ! -f "$CACHE" ] || [ "$(sum "$CACHE")" != "$SUM" ]; then
  echo "==> Downloading the editor (about 215 MB, once)"
  mkdir -p "$(dirname "$CACHE")"
  curl -fSL --retry 3 --progress-bar -o "$CACHE.part" "https://github.com/coder/code-server/releases/download/v$VERSION/code-server-$VERSION-$WANT.tar.gz"
  [ "$(sum "$CACHE.part")" = "$SUM" ] || { echo "The editor download doesn't match its checksum. Stopping."; rm -f "$CACHE.part"; exit 1; }
  mv "$CACHE.part" "$CACHE"
fi

rm -rf "$OUT" "$OUT.tmp"
mkdir -p "$OUT.tmp"
tar xzf "$CACHE" -C "$OUT.tmp" --strip-components 1
mkdir -p "$OUT"
mv "$OUT.tmp/lib/node" "$OUT/node"
mv "$OUT.tmp/lib/vscode" "$OUT/server"
cp "$OUT.tmp/LICENSE" "$OUT/LICENSE.txt"
cp "$OUT.tmp/ThirdPartyNotices.txt" "$OUT/ThirdPartyNotices.txt"
rm -rf "$OUT.tmp"
cd "$OUT/server"
# Microsoft's AI and sign-in parts (not open source, not used here) and leftovers for other systems.
rm -rf node_modules/@microsoft/copilot-sdk-* node_modules/@github/copilot* extensions/copilot extensions/microsoft-authentication extensions/tunnel-forwarding
rm -f extensions/ms-vscode.js-debug/src/*win32*.node
find . -name '*.map' -type f -delete
# Plugins look for the search tool where VS Code itself keeps it.
mkdir -p node_modules/@vscode/ripgrep/bin
cp node_modules/@vscode/ripgrep-universal/bin/*/rg node_modules/@vscode/ripgrep/bin/rg
cp -R "$ROOT/backend/atlas/ide/editor_ext" extensions/atlas
"$OUT/node" -e '
  const fs = require("fs"), p = JSON.parse(fs.readFileSync("product.json", "utf8"));
  Object.assign(p, { nameShort: "Atlas IDE", nameLong: "Atlas IDE", applicationName: "atlas-ide", dataFolderName: ".atlas-ide", sharedDataFolderName: ".atlas-ide-shared", enableTelemetry: false, reportIssueUrl: "https://github.com/ryuzrx/atlas-harness/issues/new" });
  for (const k of ["defaultChatAgent", "voiceWsUrl", "aiConfig", "newsletterSignupUrl"]) delete p[k];
  fs.writeFileSync("product.json", JSON.stringify(p, null, 2));
  // These name a browser copy that this build does not ship. Without the entry they run on the computer, as they should.
  for (const name of fs.readdirSync("extensions")) {
    const at = `extensions/${name}/package.json`;
    if (!fs.existsSync(at)) continue;
    const e = JSON.parse(fs.readFileSync(at, "utf8"));
    if (!e.browser || !e.main || ["", ".js"].some((x) => fs.existsSync(`extensions/${name}/${e.browser}${x}`))) continue;
    delete e.browser;
    fs.writeFileSync(at, JSON.stringify(e, null, 2));
  }'
du -sh "$OUT"
