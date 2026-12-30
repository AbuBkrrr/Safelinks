#!/usr/bin/env bash
# Builds safelinks-cpanel.zip: one folder to upload as a cPanel Node.js app.
# It holds the backend, the built website (public/), the startup file and setup.sh.
#   bash deploy/cpanel/build-package.sh        -> dist/safelinks-cpanel.zip
# VITE_GOOGLE_CLIENT_ID can be set to show Google sign-in.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/dist/safelinks-cpanel"
rm -rf "$OUT" "$ROOT/dist/safelinks-cpanel.zip"; mkdir -p "$OUT"
echo "== Building the website"
( cd "$ROOT/web/frontend" && { [ -d node_modules ] || npm ci --no-audit --no-fund; } && VITE_API_URL="" npx vite build --logLevel error --outDir "$OUT/public" --emptyOutDir )
echo "== Copying the backend"
cp "$ROOT/web/backend/package.json" "$ROOT/web/backend/package-lock.json" "$ROOT/web/backend/app.cjs" "$OUT/"
mkdir -p "$OUT/src" && ( cd "$ROOT/web/backend/src" && find . -type f -name '*.js' ! -name '*.bak*' ! -path '*.bak*' -exec cp --parents {} "$OUT/src/" \; )
[ -d "$ROOT/web/backend/router-scripts" ] && cp -r "$ROOT/web/backend/router-scripts" "$OUT/"
find "$ROOT/web/backend/src" -type f ! -name '*.js' ! -name '*.bak*' | while read -r f; do rel="${f#$ROOT/web/backend/src/}"; mkdir -p "$OUT/src/$(dirname "$rel")"; cp "$f" "$OUT/src/$rel"; done
cp "$ROOT/deploy/cpanel/setup.sh" "$OUT/"
cp "$ROOT/deploy/cpanel/README.txt" "$OUT/" 2>/dev/null || true
mkdir -p "$OUT/uploads" "$OUT/tmp"
# The repository is private, so GitHub release links don't work for resellers:
# ship the router installer with the server (served at /downloads/...).
# Put the latest CI build at dist/downloads/safelinks-installer.exe first.
if [ -f "$ROOT/dist/downloads/safelinks-installer.exe" ]; then
  mkdir -p "$OUT/downloads" && cp "$ROOT/dist/downloads/safelinks-installer.exe" "$OUT/downloads/"
  echo "== Included the router installer ($(du -h "$ROOT/dist/downloads/safelinks-installer.exe" | cut -f1))"
else
  echo "!! No dist/downloads/safelinks-installer.exe: the Download button will not work on a private repo"
fi
if [ -f "$ROOT/dist/downloads/safelinks-installer.apk" ]; then
  mkdir -p "$OUT/downloads" && cp "$ROOT/dist/downloads/safelinks-installer.apk" "$OUT/downloads/"
  echo "== Included the Android app ($(du -h "$ROOT/dist/downloads/safelinks-installer.apk" | cut -f1))"
else
  echo "!! No dist/downloads/safelinks-installer.apk: the Android download will not work"
fi
( cd "$ROOT/dist" && zip -qr safelinks-cpanel.zip safelinks-cpanel )
ls -lh "$ROOT/dist/safelinks-cpanel.zip"
