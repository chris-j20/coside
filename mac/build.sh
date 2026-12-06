#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

port="${COSIDE_PORT:-4317}"
if ! [[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] || (( port > 65535 )); then
  printf 'COSIDE_PORT must be an integer from 1 to 65535.\n' >&2
  exit 1
fi

app="build/Coside.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources/"{dist,server,src/lib}
swiftc -parse-as-library -module-cache-path "${TMPDIR:-/tmp}/coside-swift-modules" -O -swift-version 5 -target "$(uname -m)-apple-macos13.0" mac/Coside.swift -o "$contents/MacOS/Coside"
/usr/bin/rsync -a --delete dist/ "$contents/Resources/dist/"
/usr/bin/rsync -a --delete server/ "$contents/Resources/server/"
cp src/lib/claude-import.mjs "$contents/Resources/src/lib/"
cp mac/Coside.icns "$contents/Resources/"
cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Coside</string>
  <key>CFBundleIdentifier</key><string>local.coside.sidebar</string>
  <key>CFBundleName</key><string>Coside</string>
  <key>CFBundleIconFile</key><string>Coside.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
plutil -insert CosideNodePath -string "$(command -v node)" "$contents/Info.plist"
plutil -insert CosidePort -integer "$port" "$contents/Info.plist"
codesign --force --sign - "$app"
# Update the bundle timestamp so Launch Services can detect the rebuild.
touch "$app"
printf 'Built %s/%s\n' "$PWD" "$app"
