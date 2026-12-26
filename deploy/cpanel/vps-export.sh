#!/usr/bin/env bash
# Run on the VPS. Packs everything SAFE_Links needs to move to cPanel into
# ~/safelinks-export.tar.gz: the database, uploaded files (receipts, logos,
# voice notes) and the settings file (.env, with your secret keys).
# Keep that file private: it contains passwords and API keys.
set -euo pipefail
APP="${APP:-$HOME/safelinks-app}"
OUT="$HOME/safelinks-export"
rm -rf "$OUT"; mkdir -p "$OUT"
echo "== Database"
docker exec safelinks_db sh -c 'pg_dump --no-owner --no-acl -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$OUT/database.sql"
echo "   $(wc -l < "$OUT/database.sql") lines, $(grep -c '^COPY ' "$OUT/database.sql") tables"
echo "== Uploaded files"
docker cp safelinks_backend:/app/uploads "$OUT/uploads" 2>/dev/null || mkdir -p "$OUT/uploads"
echo "   $(find "$OUT/uploads" -type f | wc -l) files"
echo "== Settings"
cp "$APP/.env" "$OUT/vps.env"
tar -czf "$HOME/safelinks-export.tar.gz" -C "$HOME" safelinks-export
rm -rf "$OUT"
chmod 600 "$HOME/safelinks-export.tar.gz"
ls -lh "$HOME/safelinks-export.tar.gz"
echo "Done. Download it to your PC, then upload it to the SAFE_Links app folder in cPanel."
