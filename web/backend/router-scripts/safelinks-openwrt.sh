#!/bin/sh
# SafeLinks setup for OpenWrt (incl. GL.iNet and other OpenWrt-based routers).
# Served filled-in by GET /api/setup/<PAIRING-CODE>.sh. Run on the router:
#   wget -qO /tmp/sl.sh --no-check-certificate "<API>/api/setup/<CODE>.sh" && sh /tmp/sl.sh
#
# What it does (no extra packages needed, works on OpenWrt 22.03 and later):
#  - names the WiFi
#  - a firewall table (nftables) that holds back phones that haven't paid and
#    sends their web traffic to the SafeLinks portal; payment pages stay open
#  - a small login page on the router (port 2080) that the portal hands the
#    phone to with its voucher, exactly like a MikroTik hotspot login
#  - an agent that checks in with SafeLinks every 15 s and applies the same
#    commands MikroTik routers get (create / extend / disable users ...)
# Time limits are enforced by the firewall itself: a phone's access expires
# on the router even if the internet to SafeLinks is down.

SL_API="__API__"
SL_PORTAL="__PORTAL__"
SL_RID="__RID__"
SL_CODE="__CODE__"
SL_SSID="__SSID__"
SL_WIFIPASS="__WIFIPASS__"
SL_ADMINMAC="__ADMINMAC__"
SL_HOSTS="__HOSTS__"

say() { echo "SAFE_Links: $*"; logger -t safelinks "$*" 2>/dev/null; }
fail() { say "ERROR: $*"; exit 1; }

[ -f /etc/openwrt_release ] || fail "this is not an OpenWrt router"
command -v nft >/dev/null 2>&1 || fail "this OpenWrt is too old (needs 22.03 or later with nftables)"
command -v uhttpd >/dev/null 2>&1 || {
  say "installing the web server (uhttpd)..."
  { opkg update && opkg install uhttpd; } >/dev/null 2>&1 || apk add uhttpd >/dev/null 2>&1 || fail "could not install uhttpd"
}

mkdir -p /etc/safelinks/users /usr/lib/safelinks /www-safelinks/cgi-bin
chmod 700 /etc/safelinks

# ---------------------------------------------------------------- settings
cat > /etc/safelinks/conf <<EOF
SL_API='$SL_API'
SL_PORTAL='$SL_PORTAL'
SL_RID='$SL_RID'
SL_HOSTS='$SL_HOSTS'
SL_ADMINMAC='$SL_ADMINMAC'
EOF

# ---------------------------------------------------------------- WiFi
say "setting up the WiFi \"$SL_SSID\"..."
i=0
while uci -q get wireless.@wifi-device[$i] >/dev/null; do uci set wireless.@wifi-device[$i].disabled='0'; i=$((i+1)); done
i=0
while uci -q get wireless.@wifi-iface[$i] >/dev/null; do
  uci set wireless.@wifi-iface[$i].ssid="$SL_SSID"
  uci set wireless.@wifi-iface[$i].disabled='0'
  if [ ${#SL_WIFIPASS} -ge 8 ]; then
    uci set wireless.@wifi-iface[$i].encryption='psk2'; uci set wireless.@wifi-iface[$i].key="$SL_WIFIPASS"
  else
    uci set wireless.@wifi-iface[$i].encryption='none'; uci -q delete wireless.@wifi-iface[$i].key
  fi
  i=$((i+1))
done
[ $i -gt 0 ] && { uci commit wireless; wifi reload >/dev/null 2>&1; } || say "no WiFi radio found (wired only)"

# ---------------------------------------------------------------- firewall
cat > /usr/lib/safelinks/fw.sh <<'EOF'
#!/bin/sh
# (Re)creates the SafeLinks firewall table and restores logged-in phones.
. /etc/safelinks/conf
LAN=$(uci -q get network.lan.device || uci -q get network.lan.ifname || echo br-lan)
LANIP=$(ip -4 -o addr show dev "$LAN" 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1)
[ -n "$LANIP" ] || LANIP=$(uci -q get network.lan.ipaddr | cut -d/ -f1)
echo "$LAN $LANIP" > /tmp/safelinks.lan
nft delete table inet safelinks 2>/dev/null
nft -f - <<NFT
table inet safelinks {
  set auth { type ether_addr; flags timeout; }
  set garden { type ipv4_addr; flags timeout; }
  chain slpre {
    type nat hook prerouting priority dstnat - 5; policy accept;
    iifname "$LAN" ether saddr @auth return
    iifname "$LAN" ip daddr @garden return
    iifname "$LAN" ip daddr $LANIP return
    iifname "$LAN" udp dport 53 dnat ip to $LANIP:53
    iifname "$LAN" tcp dport 80 dnat ip to $LANIP:2080
  }
  chain slfwd {
    type filter hook forward priority filter - 5; policy accept;
    iifname "$LAN" ether saddr @auth accept
    iifname "$LAN" ip daddr @garden accept
    iifname "$LAN" drop
  }
}
NFT
[ -n "$SL_ADMINMAC" ] && nft add element inet safelinks auth "{ $SL_ADMINMAC }" 2>/dev/null
# Phones already logged in before a restart keep their remaining time.
now=$(date +%s)
for f in /etc/safelinks/users/*; do
  [ -f "$f" ] || continue
  . "$f"
  [ "$disabled" = 1 ] && continue
  [ -n "$expires" ] && [ "$expires" -gt "$now" ] || continue
  for m in $macs; do nft add element inet safelinks auth "{ $m timeout $((expires-now))s }" 2>/dev/null; done
  unset pass disabled uptime mbps devices macs expires
done
for f in /etc/safelinks/bound/*; do
  [ -f "$f" ] || continue
  m=$(basename "$f"); e=$(cat "$f")
  if [ "$e" = 0 ]; then nft add element inet safelinks auth "{ $m }" 2>/dev/null
  elif [ "$e" -gt "$now" ]; then nft add element inet safelinks auth "{ $m timeout $((e-now))s }" 2>/dev/null; fi
done
/usr/lib/safelinks/garden.sh
EOF

# Payment and portal sites a phone may open before paying. Re-resolved every
# few minutes because their addresses change.
cat > /usr/lib/safelinks/garden.sh <<'EOF'
#!/bin/sh
. /etc/safelinks/conf
for h in $(echo "$SL_HOSTS" | tr ',' ' '); do
  case "$h" in *[!0-9.]*) ;; *) nft add element inet safelinks garden "{ $h timeout 2h }" 2>/dev/null; continue;; esac
  nslookup "$h" 127.0.0.1 2>/dev/null | awk '/^Address/ && $NF ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ {print $NF}' | grep -v '^127\.' |
  while read -r ip; do nft add element inet safelinks garden "{ $ip timeout 2h }" 2>/dev/null; done
done
EOF

# ---------------------------------------------------------------- login page on the router
cat > /www-safelinks/cgi-bin/sl <<'EOF'
#!/bin/sh
# Every web request from a phone that hasn't paid lands here (port 2080).
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
#   /login?username=&password=&dst=  -> checks the voucher, lets the phone online
#   anything else                    -> sends the phone to the SafeLinks portal
. /etc/safelinks/conf
read -r LAN LANIP < /tmp/safelinks.lan
urldec() { printf '%b' "$(echo "$1" | sed 's/+/ /g; s/%\([0-9A-Fa-f][0-9A-Fa-f]\)/\\x\1/g')"; }
urlenc() { [ -n "$1" ] && echo -n "$1" | hexdump -v -e '/1 "%02x"' | sed 's/../%&/g'; }
# Reached as the 404 page, uhttpd leaves QUERY_STRING empty: use the URI.
case "$REQUEST_URI" in *\?*) QUERY_STRING="${REQUEST_URI#*\?}";; esac
param() { echo "$QUERY_STRING" | tr '&' '\n' | sed -n "s/^$1=//p" | head -1; }
go() { printf 'Status: 302 Found\r\nLocation: %s\r\nCache-Control: no-store\r\nContent-Type: text/html\r\n\r\n<a href="%s">Continue</a>\n' "$1" "$1"; exit 0; }
MAC=$(awk -v ip="$REMOTE_ADDR" '$1 == ip && $4 != "00:00:00:00:00:00" {print toupper($4); exit}' /proc/net/arp)
PORTAL="$SL_PORTAL/portal/$SL_RID"
LOGIN="http://$LANIP:2080/login"
case "$REQUEST_URI" in
  /login*)
    U=$(urldec "$(param username)"); P=$(urldec "$(param password)"); DST=$(urldec "$(param dst)")
    [ -n "$DST" ] || DST="http://neverssl.com"
    back="$PORTAL#mac=$(urlenc "$MAC")&ip=$REMOTE_ADDR&dst=$(urlenc "$DST")&login=$(urlenc "$LOGIN")"
    echo "$U" | grep -qE '^[A-Za-z0-9_.-]{1,64}$' || go "$back&err=$(urlenc "Invalid login")"
    F="/etc/safelinks/users/$U"
    [ -f "$F" ] || go "$back&err=$(urlenc "Login not found yet, try again in a few seconds")"
    . "$F"
    [ "$P" = "$pass" ] || go "$back&err=$(urlenc "Wrong password")"
    [ "$disabled" = 1 ] && go "$back&err=$(urlenc "This plan has ended")"
    [ -n "$MAC" ] || go "$back&err=$(urlenc "Could not identify this device")"
    now=$(date +%s)
    if ! echo " $macs " | grep -q " $MAC "; then
      n=$(echo $macs | wc -w)
      [ "$n" -ge "${devices:-1}" ] && go "$back&err=$(urlenc "Device limit reached for this plan")"
      macs="$macs $MAC"
    fi
    if [ -z "$expires" ]; then  # first login: the plan's time starts now
      expires=$((now + uptime)); echo "$U" >> /tmp/safelinks.used
    fi
    [ "$expires" -gt "$now" ] || go "$back&err=$(urlenc "This plan has ended")"
    cat > "$F" <<REC
pass='$pass'
disabled='$disabled'
uptime='$uptime'
mbps='$mbps'
devices='$devices'
macs='$(echo $macs)'
expires='$expires'
REC
    nft add element inet safelinks auth "{ $MAC timeout $((expires-now))s }" 2>/dev/null ||
      nft add element inet safelinks auth "{ $MAC }"
    /usr/lib/safelinks/speed.sh "$REMOTE_ADDR" "$mbps" "$((expires-now))" 2>/dev/null
    go "$DST"
    ;;
  *)
    HOST=$(echo "$HTTP_HOST" | tr -cd 'A-Za-z0-9.:-')
    DST="http://$HOST$REQUEST_URI"
    go "$PORTAL#mac=$(urlenc "$MAC")&ip=$REMOTE_ADDR&dst=$(urlenc "$DST")&login=$(urlenc "$LOGIN")"
    ;;
esac
EOF
chmod 755 /www-safelinks/cgi-bin/sl
rm -f /www-safelinks/index.html

# Per-device speed limit: one policing rule per plan speed, keyed by the
# phone's IP (download and upload).
cat > /usr/lib/safelinks/speed.sh <<'EOF'
#!/bin/sh
ip="$1"; mbps="$2"; secs="$3"
[ -n "$ip" ] && [ "${mbps:-0}" -gt 0 ] 2>/dev/null || exit 0
s="sp$mbps"; kb=$((mbps * 125))
if ! nft list set inet safelinks "$s" >/dev/null 2>&1; then
  nft add set inet safelinks "$s" "{ type ipv4_addr; flags timeout; }"
  nft insert rule inet safelinks slfwd ip daddr @"$s" meter "${s}d" "{ ip daddr limit rate over $kb kbytes/second burst $((kb*2)) kbytes }" drop
  nft insert rule inet safelinks slfwd ip saddr @"$s" meter "${s}u" "{ ip saddr limit rate over $kb kbytes/second burst $((kb*2)) kbytes }" drop
fi
nft add element inet safelinks "$s" "{ $ip timeout ${secs}s }" 2>/dev/null
EOF

uci -q delete uhttpd.safelinks
uci set uhttpd.safelinks=uhttpd
uci set uhttpd.safelinks.listen_http='0.0.0.0:2080'
uci set uhttpd.safelinks.home='/www-safelinks'
uci set uhttpd.safelinks.cgi_prefix='/cgi-bin'
uci set uhttpd.safelinks.error_page='/cgi-bin/sl'
uci set uhttpd.safelinks.no_dirlists='1'
uci set uhttpd.safelinks.rfc1918_filter='0'
uci commit uhttpd

# ---------------------------------------------------------------- agent
cat > /usr/lib/safelinks/agent.sh <<'EOF'
#!/bin/sh
# Checks in with SafeLinks every 15 s and applies its commands.
. /etc/safelinks/conf
. /etc/safelinks/cred
U=/etc/safelinks/users
post() { wget -qO- -T 20 --no-check-certificate --post-data="$2" "$SL_API$1" 2>/dev/null; }
secs() { # 30m / 3h / 1d / 2w -> seconds
  v="$1"; n=$(echo "$v" | tr -cd 0-9); [ -n "$n" ] || n=1
  case "$v" in *w) echo $((n*604800));; *d) echo $((n*86400));; *h) echo $((n*3600));; *s) echo "$n";; *) echo $((n*60));; esac
}
kick() { # remove a login's phones from the firewall
  [ -f "$U/$1" ] || return
  macs=""; . "$U/$1"
  for m in $macs; do nft delete element inet safelinks auth "{ $m }" 2>/dev/null; done
}
setf() { sed -i "s/^$2=.*/$2='$3'/" "$U/$1"; }
apply() { # C,<id>,<type>,<user>,<pass>,<devices>,<mbps>,<uptime>,<dataMB>
  IFS=, read -r _ id type u p dev mbps up data <<L
$1
L
  case "$type" in
    create_user)
      echo "$u" | grep -qE '^[A-Za-z0-9_.-]{1,64}$' || return 1
      echo "$p" | grep -qE '^[A-Za-z0-9_.@-]{1,64}$' || return 1
      case "$dev$mbps" in *[!0-9]*) return 1;; esac
      kick "$u"
      printf "pass='%s'\ndisabled='0'\nuptime='%s'\nmbps='%s'\ndevices='%s'\nmacs=''\nexpires=''\n" "$p" "$(secs "$up")" "$mbps" "$dev" > "$U/$u" ;;
    extend_user)
      [ -f "$U/$u" ] || return 0
      now=$(date +%s); e=$((now + $(secs "$up"))); macs=""; . "$U/$u"
      setf "$u" uptime "$(secs "$up")"; setf "$u" expires "$e"; setf "$u" disabled 0
      for m in $macs; do nft add element inet safelinks auth "{ $m timeout $((e-now))s }" 2>/dev/null || { nft delete element inet safelinks auth "{ $m }"; nft add element inet safelinks auth "{ $m timeout $((e-now))s }"; }; done ;;
    disable_user) [ -f "$U/$u" ] && { kick "$u"; setf "$u" disabled 1; } ;;
    enable_user)
      [ -f "$U/$u" ] || return 0
      setf "$u" disabled 0; now=$(date +%s); macs=""; expires=""; . "$U/$u"
      [ -n "$expires" ] && [ "$expires" -gt "$now" ] && for m in $macs; do nft add element inet safelinks auth "{ $m timeout $((expires-now))s }" 2>/dev/null; done ;;
    delete_user) kick "$u"; rm -f "$U/$u" ;;
    bind_mac)
      m=$(echo "$u" | tr a-f A-F); mkdir -p /etc/safelinks/bound
      e=$(date -d "$(echo "$p" | cut -c1-19 | tr T ' ')" +%s 2>/dev/null || echo 0)
      echo "$e" > "/etc/safelinks/bound/$m"; now=$(date +%s)
      nft delete element inet safelinks auth "{ $m }" 2>/dev/null
      if [ "$e" -gt "$now" ]; then nft add element inet safelinks auth "{ $m timeout $((e-now))s }"; else nft add element inet safelinks auth "{ $m }"; fi ;;
    unbind_mac) m=$(echo "$u" | tr a-f A-F); rm -f "/etc/safelinks/bound/$m"; nft delete element inet safelinks auth "{ $m }" 2>/dev/null ;;
    set_ssid)
      i=0; while uci -q get wireless.@wifi-iface[$i] >/dev/null; do uci set wireless.@wifi-iface[$i].ssid="$u"; i=$((i+1)); done
      uci commit wireless; wifi reload ;;
    reboot) touch /tmp/safelinks.reboot ;;  # after the ack is sent
    *) : ;;  # MikroTik-only command: nothing to do here
  esac
}
checkin() {
  r=$(post /api/agent/checkin "router_id=$SL_ROUTER_ID&api_key=$SL_KEY") || return
  echo "$r" | grep '^C,' | while read -r line; do
    id=$(echo "$line" | cut -d, -f2)
    if apply "$line"; then st=executed; else st=failed; fi
    post "/api/agent/commands/$id/ack" "router_id=$SL_ROUTER_ID&api_key=$SL_KEY&status=$st" >/dev/null
  done
  [ -f /tmp/safelinks.reboot ] && { rm -f /tmp/safelinks.reboot; sleep 2; reboot; }
}
report() {
  set -- $(free | awk '/Mem:/ {print $2, $3}')
  up=$(cut -d. -f1 /proc/uptime); load=$(awk '{printf "%d", $1*100}' /proc/loadavg)
  post /api/agent/report "rid=$SL_ROUTER_ID&key=$SL_KEY&cpu=$load&ramUsed=$(($2*1024))&ramTotal=$(($1*1024))&uptime=$up" >/dev/null
  if [ -s /tmp/safelinks.used ]; then
    users=$(sort -u /tmp/safelinks.used | tr '\n' ',' | sed 's/,$//')
    post /api/agent/used "router_id=$SL_ROUTER_ID&api_key=$SL_KEY&users=$users" | grep -q "STATUS OK" && : > /tmp/safelinks.used
  fi
}
case "$1" in
  once) checkin; report ;;
  *)
    n=0
    while true; do
      checkin
      n=$((n+1))
      [ $((n % 4)) = 1 ] && report
      [ $((n % 20)) = 1 ] && /usr/lib/safelinks/garden.sh
      sleep 15
    done ;;
esac
EOF
chmod 755 /usr/lib/safelinks/*.sh

cat > /etc/init.d/safelinks <<'EOF'
#!/bin/sh /etc/rc.common
START=99
USE_PROCD=1
start_service() {
  /usr/lib/safelinks/fw.sh
  procd_open_instance
  procd_set_param command /usr/lib/safelinks/agent.sh
  procd_set_param respawn 3600 5 0
  procd_close_instance
}
stop_service() { nft delete table inet safelinks 2>/dev/null; }
EOF
chmod 755 /etc/init.d/safelinks
# fw4 reloads drop foreign tables only on full restart; re-apply ours after it.
cat > /etc/hotplug.d/iface/99-safelinks <<'EOF'
[ "$ACTION" = ifup ] && [ "$INTERFACE" = lan ] && /etc/init.d/safelinks restart
EOF

# ---------------------------------------------------------------- pair with SafeLinks
if [ -n "$SL_CODE" ]; then
  say "pairing with SafeLinks..."
  . /etc/openwrt_release
  LANDEV=$(uci -q get network.lan.device || echo br-lan)
  HW=$(cat /sys/class/net/eth0/address 2>/dev/null || cat "/sys/class/net/$LANDEV/address" 2>/dev/null)
  MODEL=$(cat /tmp/sysinfo/model 2>/dev/null | tr ' ' '_' | tr -cd 'A-Za-z0-9_.-')
  r=$(wget -qO- -T 30 --no-check-certificate --post-data="code=$SL_CODE&platform=openwrt&model=${MODEL:-OpenWrt}&firmware=OpenWrt_${DISTRIB_RELEASE}&identity=$(uci -q get system.@system[0].hostname)&hw=$HW" "$SL_API/api/agent/register")
  echo "$r" | grep -q "STATUS OK" || fail "pairing failed: $(echo "$r" | tail -1). Create a new setup code in your dashboard."
  RID=$(echo "$r" | sed -n 's/^ROUTER_ID //p'); KEY=$(echo "$r" | sed -n 's/^API_KEY //p')
  [ -n "$RID" ] && [ -n "$KEY" ] || fail "pairing: bad response"
  printf "SL_ROUTER_ID='%s'\nSL_KEY='%s'\n" "$RID" "$KEY" > /etc/safelinks/cred; chmod 600 /etc/safelinks/cred
  rm -f /etc/safelinks/users/*
  say "paired as $RID"
fi

/etc/init.d/uhttpd restart >/dev/null 2>&1
/etc/init.d/safelinks enable
/etc/init.d/safelinks restart >/dev/null 2>&1
sleep 2
nft list chain inet safelinks slfwd >/dev/null 2>&1 || fail "the SafeLinks firewall did not load on this router"
pgrep -f /usr/lib/safelinks/agent.sh >/dev/null || fail "the SafeLinks agent did not start"
/usr/lib/safelinks/agent.sh once
say "DONE. SafeLinks is running on this router."
