#!/usr/bin/env bash
# Run in the hosting panel's Terminal, inside the SAFE_Links app folder,
# AFTER "Run NPM Install":   bash setup.sh
# Writes .env. Works with an outside PostgreSQL database (Supabase, Neon:
# paste its connection string) or a PostgreSQL database on the same hosting.
# If the VPS export (safelinks-export.tar.gz or the safelinks-export folder)
# is next to this file, its settings (keys, super admin) are reused, and a
# database on this hosting is restored from it. (An outside database is
# filled straight from the VPS instead; see README.txt.)
set -uo pipefail
cd "$(dirname "$0")"
DOMAIN_DEFAULT="safelinks.name.ng"

ask() { local p="$1" d="${2:-}" v; read -r -p "$p${d:+ [$d]}: " v; echo "${v:-$d}"; }
asks() { local p="$1" v; read -r -s -p "$p: " v; echo >&2; echo "$v"; }

command -v node >/dev/null || { echo "node isn't available. First paste the 'Enter to the virtual environment' command from Setup Node.js App."; exit 1; }
[ -d node_modules/pg ] || { echo "Press 'Run NPM Install' in Setup Node.js App first, then run this again."; exit 1; }

# Connects with node (no psql needed). Prints "<version> <tables> <resellers>".
dbcheck() {
  node -e '
    const { Client } = require("pg");
    const url = process.argv[1], ssl = process.argv[2] === "1";
    const c = new Client({ connectionString: ssl ? url.replace(/([?&])sslmode=[^&]*&?/, "$1").replace(/[?&]$/, "") : url, ssl: ssl ? { rejectUnauthorized: false } : undefined, connectionTimeoutMillis: 15000 });
    (async () => {
      await c.connect();
      const v = (await c.query("show server_version_num")).rows[0].server_version_num;
      const t = (await c.query("select count(*)::int n from information_schema.tables where table_schema = $1", ["public"])).rows[0].n;
      let r = 0; try { r = (await c.query("select count(*)::int n from resellers")).rows[0].n; } catch (_) {}
      console.log(v, t, r); await c.end();
    })().catch((e) => { console.error("ERROR: " + e.message); process.exit(1); });
  ' "$1" "$2"
}

echo "SAFE_Links setup"
echo
DB_URL=$(ask "Outside database connection string (Supabase/Neon), or Enter for a database on this hosting")
SSL=0
if [ -n "$DB_URL" ]; then
  SSL=1
  case "$DB_URL" in *"[YOUR-PASSWORD]"*) echo "Replace [YOUR-PASSWORD] in the connection string with your database password."; exit 1;; esac
else
  DB_NAME=$(ask "Database name (with the prefix, e.g. myuser_safelinks)")
  DB_USER=$(ask "Database user")
  DB_PASS=$(asks "Database user's password")
  DB_HOST=$(ask "Database host" "localhost")
  ENC_PASS=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$DB_PASS")
  DB_URL="postgresql://$DB_USER:$ENC_PASS@$DB_HOST:5432/$DB_NAME"
fi
echo "== Testing the database connection"
INFO=$(dbcheck "$DB_URL" "$SSL") || { echo "Can't connect. Check the connection string / password, and that this hosting allows outgoing database connections."; exit 1; }
read -r VER TABLES RESELLERS <<<"$INFO"
echo "   Connected: PostgreSQL $((VER / 10000)), $TABLES tables, $RESELLERS resellers."
[ "$VER" -lt 120000 ] && echo "WARNING: PostgreSQL older than 12."

DOMAIN=$(ask "Site address (no https://)" "$DOMAIN_DEFAULT")

[ -f safelinks-export.tar.gz ] && [ ! -d safelinks-export ] && tar -xzf safelinks-export.tar.gz
OLD=safelinks-export/vps.env
[ -f "$OLD" ] && echo "== Reusing settings from the VPS export"
get() { [ -f "$OLD" ] && grep -E "^$1=" "$OLD" | head -1 | cut -d= -f2- ; }
val() { local v; v=$(get "$1"); echo "${v:-$2}"; }

JWT=$(val JWT_SECRET "$(node -e 'console.log(require("crypto").randomBytes(48).toString("hex"))')")
SA_EMAIL=$(val SUPER_ADMIN_EMAIL "")
SA_PASS=$(val SUPER_ADMIN_PASSWORD "")
[ -z "$SA_EMAIL" ] && SA_EMAIL=$(ask "Super admin email")
[ -z "$SA_PASS" ] && SA_PASS=$(asks "Super admin password")

[ -f .env ] && cp .env ".env.bak-$(date +%Y%m%d-%H%M%S)"
umask 077
cat > .env <<EOF
NODE_ENV=production
DATABASE_URL=$DB_URL
DATABASE_SSL=$([ "$SSL" = 1 ] && echo require || echo off)
JWT_SECRET=$JWT
SUPER_ADMIN_EMAIL=$SA_EMAIL
SUPER_ADMIN_PASSWORD=$SA_PASS
APP_URL=https://$DOMAIN
PUBLIC_API_URL=https://$DOMAIN
BACKEND_URL=https://$DOMAIN
PAYSTACK_SECRET_KEY=$(val PAYSTACK_SECRET_KEY "")
PLATFORM_FEE_PCT=$(val PLATFORM_FEE_PCT 5)
TERMII_API_KEY=$(val TERMII_API_KEY "")
TERMII_SENDER_ID=$(val TERMII_SENDER_ID SafeLinks)
TERMII_CHANNEL=$(val TERMII_CHANNEL generic)
SMTP_HOST=$(val SMTP_HOST "")
SMTP_PORT=$(val SMTP_PORT 587)
SMTP_USER=$(val SMTP_USER "")
SMTP_PASS=$(val SMTP_PASS "")
SMTP_FROM=$(val SMTP_FROM "")
GOOGLE_CLIENT_ID=$(val GOOGLE_CLIENT_ID "")
GOOGLE_CLIENT_SECRET=$(val GOOGLE_CLIENT_SECRET "")
BUSINESS_TZ=$(val BUSINESS_TZ Africa/Lagos)
BUSINESS_TZ_OFFSET=$(val BUSINESS_TZ_OFFSET 1)
EOF
echo "== Wrote .env"

# Restore into a database on this hosting (needs psql). Outside databases
# are filled from the VPS instead.
if [ "$SSL" = 0 ] && [ -f safelinks-export/database.sql ] && [ "$TABLES" = "0" ]; then
  if command -v psql >/dev/null; then
    echo "== Restoring the database"
    PGPASSWORD="$DB_PASS" psql -q -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" -f safelinks-export/database.sql 2> restore-errors.log >/dev/null
    echo "   Errors: $(grep -c ERROR restore-errors.log || true) (see restore-errors.log)"
  else
    echo "psql isn't installed here, so the database wasn't restored."
  fi
fi
if [ -d safelinks-export/uploads ] && [ -n "$(ls -A safelinks-export/uploads 2>/dev/null)" ]; then
  mkdir -p uploads && cp -rn safelinks-export/uploads/. uploads/ 2>/dev/null && echo "== Copied $(find uploads -type f | wc -l) uploaded files"
fi
rm -rf safelinks-export
echo
echo "Done. In Setup Node.js App press Restart, then open https://$DOMAIN/health"
echo "Delete safelinks-export.tar.gz from this hosting once the site works (it holds your keys)."
