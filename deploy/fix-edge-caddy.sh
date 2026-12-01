#!/usr/bin/env bash
# Point a shared Caddy container (default: edge-caddy) at SAFE_Links.
# - joins Caddy to the SAFE_Links docker network
# - makes the safelinks.name.ng / www site block proxy to safelinks_frontend:80
#   (the frontend's nginx already forwards /api, /uploads, /downloads, /ws to the backend)
# - backs up the Caddyfile, validates, reloads; rolls back if anything fails.
# Other sites in the Caddyfile are not touched.
set -euo pipefail
CADDY="${CADDY:-edge-caddy}"
DOMAINS="${SITE_DOMAINS:-safelinks.name.ng, www.safelinks.name.ng}"

docker inspect "$CADDY" >/dev/null 2>&1 || { echo "No container named $CADDY. Run: docker ps --format '{{.Names}}' | grep -i caddy"; exit 1; }
NET=$(docker inspect safelinks_frontend --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' | awk '{print $1}')
[ -n "$NET" ] || { echo "safelinks_frontend is not running. Start it: cd ~/safelinks-app && docker compose -f docker-compose.vps.yml --env-file .env up -d"; exit 1; }
echo "SAFE_Links network: $NET"
docker network connect "$NET" "$CADDY" 2>/dev/null && echo "Joined $CADDY to $NET" || echo "$CADDY already on $NET"

# Find the Caddyfile on the host
SRC=$(docker inspect "$CADDY" --format '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}')
if [ -z "$SRC" ]; then
  DIR=$(docker inspect "$CADDY" --format '{{range .Mounts}}{{if eq .Destination "/etc/caddy"}}{{.Source}}{{end}}{{end}}')
  [ -n "$DIR" ] && SRC="$DIR/Caddyfile"
fi
[ -n "$SRC" ] && [ -f "$SRC" ] || { echo "Can't find $CADDY's Caddyfile on the host (not bind-mounted?)."; exit 1; }
echo "Caddyfile: $SRC"
BAK="$SRC.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$SRC" "$BAK"; echo "Backup: $BAK"

python3 - "$SRC" "$DOMAINS" <<'PY'
import sys, re
path, domains = sys.argv[1], sys.argv[2]
s = open(path).read()
block = f"""{domains} {{
\tencode gzip
\treverse_proxy safelinks_frontend:80 {{
\t\theader_up X-Forwarded-For {{remote_host}}
\t}}
}}
"""
lines = s.split("\n")
out, i, replaced = [], 0, False
while i < len(lines):
    ln = lines[i]
    # a site block header mentioning safelinks.name.ng at brace depth 0
    if not replaced and "safelinks.name.ng" in ln and ln.rstrip().endswith("{") and not ln.startswith((" ", "\t")):
        depth = ln.count("{") - ln.count("}")
        i += 1
        while i < len(lines) and depth > 0:
            depth += lines[i].count("{") - lines[i].count("}")
            i += 1
        out.append(block.rstrip("\n")); replaced = True
        continue
    out.append(ln); i += 1
s2 = "\n".join(out)
if not replaced:
    s2 = s2.rstrip("\n") + "\n\n" + block
open(path, "w").write(s2)
print("Site block", "replaced" if replaced else "added")
PY

restore() { echo "Rolling back"; cat "$BAK" > "$SRC"; docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || true; exit 1; }
docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || { docker exec "$CADDY" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 | tail -3; restore; }
docker exec "$CADDY" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile || restore
sleep 3
CODE=$(curl -s -o /dev/null -w '%{http_code}' --resolve "safelinks.name.ng:443:127.0.0.1" https://safelinks.name.ng/health || true)
echo "safelinks.name.ng/health -> $CODE"
[ "$CODE" = "200" ] && echo "SAFE_Links is back up." || echo "Still not 200: run  docker logs --tail 30 $CADDY"
echo
echo "To keep this after $CADDY is recreated, add the network '$NET' (external: true) to $CADDY's docker-compose file."
