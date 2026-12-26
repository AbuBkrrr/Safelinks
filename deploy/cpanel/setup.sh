#!/usr/bin/env bash
# Run in cPanel > Terminal, inside the SAFE_Links app folder:
#   bash setup.sh
# Writes .env for cPanel, and, if safelinks-export.tar.gz (from the VPS) is
# in this folder, restores your database and uploaded files from it.
set -uo pipefail
cd "$(dirname "$0")"
DOMAIN_DEFAULT="safelinks.name.ng"

ask() { local p="$1" d="${2:-}" v; read -r -p "$p${d:+ [$d]}: " v; echo "${v:-$d}"; }
asks() { local p="$1" v; read -r -s -p "$p: " v; echo >&2; echo "$v"; }

echo "SAFE_Links cPanel setup"
echo "First create the database in cPanel > PostgreSQL Databases: a database, a user"
echo "with a password, and add the user to the database (All Privileges)."
echo
DB_NAME=$(ask "Database name (with the cPanel prefix, e.g. myuser_safelinks)")
DB_USER=$(ask "Database user (e.g. myuser_slapp)")
DB_PASS=$(asks "Database user's password")
DB_HOST=$(ask "Database host" "localhost")
DOMAIN=$(ask "Site address (no https://)" "$DOMAIN_DEFAULT")

ENC_PASS=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$DB_PASS")
DB_URL="postgresql://$DB_USER:$ENC_PASS@$DB_HOST:5432/$DB_NAME"
export PGPASSWORD="$DB_PASS"
if ! psql -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" -tAc "select 1" >/dev/null 2>&1; then
  echo "Can't connect to the database. Check the name, user and password, and that the user was added to the database."
  exit 1
fi
VER=$(psql -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" -tAc "show server_version_num")
echo "Connected (PostgreSQL $((VER / 10000)))."
[ "$VER" -lt 120000 ] && echo "WARNING: PostgreSQL older than 12. Ask your host for PostgreSQL 12 or newer if the restore shows errors."

# Settings from the VPS, if provided
if [ -f safelinks-export.tar.gz ]; then
  echo "== Unpacking the VPS export"
  tar -xzf safelinks-export.tar.gz
fi
OLD=safelinks-export/vps.env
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

if [ -f safelinks-export/database.sql ]; then
  HAS=$(psql -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" -tAc "select count(*) from information_schema.tables where table_schema='public'")
  if [ "$HAS" != "0" ]; then
    echo "The database already has $HAS tables, so I'm NOT restoring over it."
    echo "To restore anyway, empty it first (cPanel > phpPgAdmin, or drop and recreate the database), then run this again."
  else
    echo "== Restoring the database (a few warnings about settings are normal)"
    psql -q -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" -f safelinks-export/database.sql 2> restore-errors.log >/dev/null
    N=$(psql -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" -tAc "select count(*) from resellers" 2>/dev/null || echo "?")
    E=$(grep -c "ERROR" restore-errors.log || true)
    echo "   Restored: $N resellers. Errors: $E (details in restore-errors.log)"
  fi
fi
if [ -d safelinks-export/uploads ]; then
  mkdir -p uploads && cp -rn safelinks-export/uploads/. uploads/ 2>/dev/null && echo "== Copied $(find uploads -type f | wc -l) uploaded files"
fi
rm -rf safelinks-export
echo
echo "Next: in cPanel > Setup Node.js App, press 'Run NPM Install', then 'Restart'."
echo "Keep safelinks-export.tar.gz private, and delete it once the site works."
