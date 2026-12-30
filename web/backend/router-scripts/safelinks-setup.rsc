# =============================================================================
# SAFE_Links router setup - the ONE script every installer path runs.
# Served filled-in by GET /api/setup/<PAIRING-CODE>.rsc. Run on the router:
#   /tool fetch url="<API>/api/setup/<CODE>.rsc" dst-path=safelinks-setup.rsc check-certificate=no; /import safelinks-setup.rsc
# Idempotent: safe to run again on an already-configured router.
# Targets RouterOS 7.x and 6.x (tested on 7.25, 6.49 and 6.42). Commands that exist on only some routers
# (wireless vs wifi packages, routerboard) are compiled at run time with
# :parse or wrapped in on-error, so one missing menu never aborts the import.
# =============================================================================
:global slApi "__API__"
:global slPortal "__PORTAL__"
:global slRid "__RID__"
:global slCode "__CODE__"
:global slSsid "__SSID__"
:global slWifiPass "__WIFIPASS__"
:global slWanMode "__WANMODE__"
:global slWanIf "__WANIF__"
:global slWanUser "__WANUSER__"
:global slWanPass "__WANPASS__"
:global slAdminMac "__ADMINMAC__"
:global slHosts "__HOSTS__"
:local lanIp "192.168.88.1"
:log info "safelinks: setup start"
# The router makes its own admin password; it is sent only to SafeLinks when
# pairing succeeds (Super Admin can see it, resellers can't). Made with
# [:parse] so RouterOS versions without :rndstr (before 7) still run the
# rest; those use a random one SafeLinks put in this one-time script.
:global slNewPass ""
:do {
    :local g [:parse ":return [:rndstr length=20 from=\"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789\"]"]
    :set slNewPass [$g]
} on-error={}
:if ([:len $slNewPass] < 12) do={ :set slNewPass "__SPAREPASS__" }

# --- 1. WAN: find where the internet comes in ---------------------------
# "auto" (the default): whichever port gets an address from the internet
# side (port 1 first, then SFP/combo ports, then any other), else a 4G/LTE
# SIM. A reseller never has to know which socket is "WAN".
:global slLte ""
:if ($slWanIf = "auto") do={
    :set slWanIf ""
    # Already set up before (setup run again): keep its internet port.
    :local old [/ip dhcp-client find comment="SafeLinks WAN"]
    :if ([:len $old] > 0) do={ :set slWanIf [/ip dhcp-client get ($old->0) interface] }
}
# 4G/LTE: pick the APN from the SIM's network (Nigeria), compiled at run
# time so routers without LTE skip it. Done early: the modem needs the right
# APN before it can connect.
:do {
    [:parse ":global slLte; :local l [/interface lte find]; :if ([:len \$l] > 0) do={ :set slLte [/interface lte get (\$l->0) name]; :local imsi \"\"; :do { :set imsi ([/interface lte monitor (\$l->0) once as-value]->\"imsi\") } on-error={}; :if ([:len \$imsi] = 0) do={ :do { :set imsi ([/interface lte info (\$l->0) once as-value]->\"imsi\") } on-error={} }; :local apn \"internet\"; :local op [:pick \$imsi 0 5]; :if (\$op = \"62130\") do={ :set apn \"web.gprs.mtnnigeria.net\" }; :if (\$op = \"62120\") do={ :set apn \"internet.ng.airtel.com\" }; :if (\$op = \"62150\") do={ :set apn \"gloflat\" }; :if (\$op = \"62160\") do={ :set apn \"9mobile\" }; :do { /interface lte apn remove [find name=safelinks] } on-error={}; /interface lte apn add name=safelinks apn=\$apn add-default-route=yes use-peer-dns=yes; /interface lte set \$l apn-profiles=safelinks disabled=no; :log info (\"safelinks: LTE SIM \" . \$op . \", APN \" . \$apn) }"]
} on-error={}
:if ([:len $slWanIf] = 0) do={
    :for t from=1 to=45 do={
        :if ([:len $slWanIf] = 0) do={
            :if ($slWanMode = "pppoe") do={
                # PPPoE: the first port with a cable in, port 1 first.
                :foreach i in=[/interface ethernet find running=yes] do={
                    :local n [/interface ethernet get $i name]
                    :if ($n = "ether1" || [:len $slWanIf] = 0) do={ :set slWanIf $n }
                }
            } else={
                # Ask for an address on every free port with a cable in.
                :foreach i in=[/interface ethernet find running=yes] do={
                    :local n [/interface ethernet get $i name]
                    :if ([:len [/ip dhcp-client find interface=$n]] = 0 && [:len [/interface bridge port find interface=$n]] = 0) do={
                        :do { /ip dhcp-client add interface=$n disabled=no comment="SafeLinks probe" } on-error={}
                    }
                }
                :local best 9
                :foreach c in=[/ip dhcp-client find status=bound] do={
                    :local n [/ip dhcp-client get $c interface]
                    :local rank 2
                    :if ([:len [/interface bridge port find interface=$n]] > 0) do={ :set rank 9 }
                    :if ($n ~ "sfp|combo") do={ :set rank 1 }
                    :if ($n = "ether1") do={ :set rank 0 }
                    :if ($rank < $best) do={ :set best $rank; :set slWanIf $n }
                }
            }
            # No cable internet after ~20s: use the SIM if it is connected.
            :if ([:len $slWanIf] = 0 && $t > 10 && [:len $slLte] > 0) do={
                :do { :if ([[:parse (":return [/interface lte get [find name=\"" . $slLte . "\"] running]")]]) do={ :set slWanIf $slLte } } on-error={}
            }
            :if ([:len $slWanIf] = 0) do={ :delay 2s }
        }
    }
    :if ([:len $slWanIf] = 0) do={
        :if ([:len $slLte] > 0) do={ :set slWanIf $slLte } else={ :set slWanIf "ether1" }
        :log warning ("safelinks: internet not found yet, using " . $slWanIf)
    }
}
:do { /ip dhcp-client remove [find comment="SafeLinks probe" interface!=$slWanIf] } on-error={}
:do { /ip dhcp-client set [find interface=$slWanIf] comment="SafeLinks WAN" } on-error={}
:log info ("safelinks: internet port " . $slWanIf)
:do { /interface bridge port remove [find interface=$slWanIf] } on-error={}
:if ($slWanIf = $slLte) do={
    # The SIM gives the address and route itself; no DHCP or PPPoE.
} else={
:if ($slWanMode = "pppoe") do={
    :do { /interface pppoe-client remove [find name="safelinks-pppoe"] } on-error={}
    /interface pppoe-client add name="safelinks-pppoe" interface=$slWanIf user=$slWanUser password=$slWanPass add-default-route=yes use-peer-dns=yes disabled=no
} else={
    :if ([:len [/ip dhcp-client find interface=$slWanIf]] = 0) do={
        /ip dhcp-client add interface=$slWanIf disabled=no comment="SafeLinks WAN"
    } else={
        /ip dhcp-client enable [find interface=$slWanIf]
    }
}
}

# Wait for the internet (after a reset this script runs at boot, before the
# WAN has an address). Up to ~2 minutes.
:local slApiHost [:pick $slApi ([:find $slApi "//"] + 2) [:len $slApi]]
:if ([:typeof [:find $slApiHost ":"]] != "nil") do={ :set slApiHost [:pick $slApiHost 0 [:find $slApiHost ":"]] }
:if ([:typeof [:find $slApiHost "/"]] != "nil") do={ :set slApiHost [:pick $slApiHost 0 [:find $slApiHost "/"]] }
:local slOnline false
:for i from=1 to=60 do={
    :if (!$slOnline) do={
        :if ([:len [/ip route find dst-address=0.0.0.0/0 active=yes]] > 0) do={
            :do { :resolve $slApiHost; :set slOnline true } on-error={
                :if ($slApiHost ~ "^[0-9.]+\$") do={ :set slOnline true }
            }
        }
        :if (!$slOnline) do={ :delay 2s }
    }
}
:if (!$slOnline) do={ :log warning "safelinks: no internet yet, continuing" }

# --- 2. LAN bridge (reuse factory "bridge" so its IP + MAC survive) ------
:if ([:len [/interface bridge find name="safelinks-bridge"]] = 0) do={
    :if ([:len [/interface bridge find name="bridge"]] > 0) do={
        /interface bridge set [find name="bridge"] name="safelinks-bridge"
    } else={
        /interface bridge add name="safelinks-bridge" comment="SafeLinks LAN"
    }
}
:foreach i in=[/interface ethernet find] do={
    :local n [/interface ethernet get $i name]
    :if ($n != $slWanIf && [:len [/interface bridge port find interface=$n]] = 0) do={
        :do { /interface bridge port add bridge="safelinks-bridge" interface=$n } on-error={}
    }
}

# Ports now on the customer side can't also ask for internet.
:foreach c in=[/ip dhcp-client find] do={
    :if ([:len [/interface bridge port find interface=[/ip dhcp-client get $c interface]]] > 0) do={ /ip dhcp-client remove $c }
}

# --- 3. WiFi: SSID + WPA2 + bridge membership, legacy and new packages ---
:do {
    [:parse ":global slSsid; :global slWifiPass; :foreach w in=[/interface wireless find] do={ :local n [/interface wireless get \$w name]; :if ([:len [/interface bridge port find interface=\$n]] = 0) do={ /interface bridge port add bridge=safelinks-bridge interface=\$n } }; :if ([:len [/interface wireless find]] > 0) do={ :do { /interface wireless security-profiles remove [find name=safelinks-sec] } on-error={}; :if ([:len \$slWifiPass] >= 8) do={ /interface wireless security-profiles add name=safelinks-sec mode=dynamic-keys authentication-types=wpa2-psk wpa2-pre-shared-key=\$slWifiPass } else={ /interface wireless security-profiles add name=safelinks-sec mode=none }; /interface wireless set [find] ssid=\$slSsid security-profile=safelinks-sec mode=ap-bridge disabled=no }"]
} on-error={ :log info "safelinks: no legacy wireless package" }
:do {
    [:parse ":global slSsid; :global slWifiPass; :foreach w in=[/interface wifi find] do={ :local n [/interface wifi get \$w name]; :if ([:len [/interface bridge port find interface=\$n]] = 0) do={ /interface bridge port add bridge=safelinks-bridge interface=\$n } }; :if ([:len [/interface wifi find]] > 0) do={ :do { /interface wifi security remove [find name=safelinks-sec] } on-error={}; :if ([:len \$slWifiPass] >= 8) do={ /interface wifi security add name=safelinks-sec authentication-types=wpa2-psk,wpa3-psk passphrase=\$slWifiPass } else={ /interface wifi security add name=safelinks-sec }; /interface wifi set [find] configuration.ssid=\$slSsid security=safelinks-sec disabled=no }"]
} on-error={ :log info "safelinks: no wifi package" }

# --- 4. LAN IP, DHCP, DNS, NAT (added only when missing) ------------------
:if ([:len [/ip address find interface="safelinks-bridge"]] = 0) do={
    /ip address add address=($lanIp . "/24") interface="safelinks-bridge" comment="SafeLinks LAN"
}
:do { /ip pool remove [find name="safelinks-pool"] } on-error={}
/ip pool add name="safelinks-pool" ranges=192.168.88.10-192.168.88.254
:do { /ip dhcp-server remove [find interface="safelinks-bridge"] } on-error={}
/ip dhcp-server add name="safelinks-dhcp" interface="safelinks-bridge" address-pool="safelinks-pool" lease-time=1h disabled=no
:if ([:len [/ip dhcp-server network find address="192.168.88.0/24"]] = 0) do={
    /ip dhcp-server network add address=192.168.88.0/24 gateway=$lanIp dns-server=$lanIp comment="SafeLinks LAN"
}
/ip dns set allow-remote-requests=yes servers=1.1.1.1,8.8.8.8
:if ([:len [/ip firewall nat find chain=srcnat action=masquerade]] = 0) do={
    /ip firewall nat add chain=srcnat out-interface=$slWanIf action=masquerade comment="SafeLinks NAT"
}
:if ($slWanMode = "pppoe" && [:len [/ip firewall nat find out-interface="safelinks-pppoe"]] = 0) do={
    /ip firewall nat add chain=srcnat out-interface="safelinks-pppoe" action=masquerade comment="SafeLinks NAT"
}

# --- 5. Hotspot -----------------------------------------------------------
# Customers log in with their voucher (http-pap from the portal's redirect,
# chap from the router page, cookie to re-connect). No MAC login: a MAC is
# visible to everyone on the WLAN. "login.wifi" instead of *.local, which
# iOS/Android captive-portal detection treats specially.
:local html "hotspot"
:if ([:len [/file find name="flash"]] > 0) do={ :set html "flash/hotspot" }
:do { /ip hotspot remove [find interface="safelinks-bridge"] } on-error={}
:do { /ip hotspot remove [find name="safelinks-hotspot"] } on-error={}
:do { /ip hotspot profile remove [find name="safelinks-profile"] } on-error={}
/ip hotspot profile add name="safelinks-profile" hotspot-address=$lanIp dns-name="login.wifi" html-directory=$html login-by=cookie,http-chap,http-pap http-cookie-lifetime=1d
/ip hotspot add name="safelinks-hotspot" interface="safelinks-bridge" address-pool="safelinks-pool" profile="safelinks-profile" disabled=no
:delay 2s
# Pages come from the backend: works on v6 (no /file add) and keeps the
# portal URL in one place. Each page just hands off to the SAFE_Links portal.
:foreach p in={"login.html";"alogin.html";"status.html";"logout.html"} do={
    :do {
        /tool fetch url=($slApi . "/api/setup/page/" . $p . "?rid=" . $slRid) dst-path=($html . "/" . $p) check-certificate=no
    } on-error={ :log error ("safelinks: could not fetch hotspot page " . $p) }
}

# --- 6. Pre-login access: portal + payment hosts only ---------------------
:if ([:len $slAdminMac] > 0) do={
    :do { /ip hotspot ip-binding remove [find comment="SafeLinks admin bypass"] } on-error={}
    /ip hotspot ip-binding add mac-address=$slAdminMac type=bypassed comment="SafeLinks admin bypass"
}
:do { /ip hotspot walled-garden remove [find comment="SafeLinks"] } on-error={}
:do { /ip hotspot walled-garden ip remove [find comment~"SafeLinks"] } on-error={}
:do { /ip firewall address-list remove [find list="safelinks-portal"] } on-error={}
:foreach h in=[:toarray $slHosts] do={
    /ip hotspot walled-garden add dst-host=$h action=allow comment="SafeLinks"
    :do { /ip firewall address-list add list="safelinks-portal" address=$h comment="SafeLinks" } on-error={}
}
/ip hotspot walled-garden ip add action=accept dst-address-list="safelinks-portal" comment="SafeLinks portal"

# --- 6b. Lock the router --------------------------------------------------
# RouterOS reads a whole script before running it, so a command one version
# lacks would stop everything: version-specific lines are compiled with
# [:parse] at the moment they run and simply skipped where missing.
# Trust the built-in certificate authorities so HTTPS checks can verify sites (v7).
:do { [:parse "/certificate settings set builtin-trust-anchors=trusted"] } on-error={}
# Only what SafeLinks needs stays on; no unused ways in.
:foreach s in={"telnet";"ftp";"api";"api-ssl"} do={ :do { /ip service set [find name=$s] disabled=yes } on-error={} }
:do { [:parse "/tool mac-server set allowed-interface-list=none"] } on-error={ :do { [:parse "/tool mac-server set [find] disabled=yes"] } on-error={} }
:do { [:parse "/tool mac-server mac-winbox set allowed-interface-list=none"] } on-error={ :do { [:parse "/tool mac-server mac-winbox set [find] disabled=yes"] } on-error={} }
:do { [:parse "/ip neighbor discovery-settings set discover-interface-list=none"] } on-error={}
:do { [:parse "/tool bandwidth-server set enabled=no"] } on-error={}
# One paid login = one device: packets to customers leave with TTL 1, so a
# second router or phone hotspot behind a customer can't share the plan.
:do { /ip firewall mangle remove [find comment="SafeLinks no-sharing"] } on-error={}
/ip firewall mangle add chain=postrouting out-interface="safelinks-bridge" action=change-ttl new-ttl=set:1 passthrough=yes comment="SafeLinks no-sharing"
:do { [:parse "/ipv6 settings set disable-ipv6=yes"] } on-error={}

# --- 7. Agent: pairing, 15s check-in, commands, metrics -------------------
:do { /system scheduler remove [find name~"^safelinks"] } on-error={}
:do { /system script remove [find name~"^safelinks"] } on-error={}

/system script add name="safelinks-register" policy=read,write,policy,test,reboot source={
    :global slApi
    :global slCode
    :local hw ""
    :do { :set hw [/system routerboard get serial-number] } on-error={}
    :if ([:len $hw] = 0) do={ :do { :set hw [[:parse ":return [/system license get system-id]"]] } on-error={} }
    :if ([:len $hw] = 0) do={ :do { :set hw [[:parse ":return [/system license get software-id]"]] } on-error={} }
    :local model "x86"
    :do { :set model [/system routerboard get model] } on-error={}
    :global slNewPass
    :local data ("code=" . $slCode . "&model=" . $model . "&firmware=" . [/system resource get version] . "&identity=" . [/system identity get name] . "&hw=" . $hw . "&admin_pass=" . $slNewPass)
    :local r ""
    # output=user came in RouterOS 6.43; older ones save the reply to a file.
    :do {
        :set r [[:parse ":return ([/tool fetch url=\$u http-method=post http-data=\$d check-certificate=no as-value output=user]->\"data\")"] u=($slApi . "/api/agent/register") d=$data]
    } on-error={
        :do { /file remove [find name="safelinks-r.txt"] } on-error={}
        /tool fetch url=($slApi . "/api/agent/register") http-method=post http-data=$data check-certificate=no dst-path="safelinks-r.txt"
        :delay 1s
        :set r [/file get [find name="safelinks-r.txt"] contents]
        /file remove [find name="safelinks-r.txt"]
    }
    :if ([:typeof [:find $r "STATUS OK"]] = "nil") do={ :log error ("safelinks: register failed " . $r); :error "register failed" }
    :local rid ""
    :local key ""
    :local a [:find $r "ROUTER_ID "]
    :if ([:typeof $a] != "nil") do={ :local e [:find $r "\n" $a]; :set rid [:pick $r ($a + 10) $e] }
    :local b [:find $r "API_KEY "]
    :if ([:typeof $b] != "nil") do={ :local e [:find $r "\n" $b]; :set key [:pick $r ($b + 8) $e] }
    :if ([:len $rid] = 0 || [:len $key] = 0) do={ :error "register: bad response" }
    :do { /system script remove [find name="safelinks-cred"] } on-error={}
    # Globals are wiped on reboot: everything check-in needs is persisted here.
    /system script add name="safelinks-cred" policy=read,write,test source=(":global slRouterId \"" . $rid . "\"; :global slKey \"" . $key . "\"; :global slApi \"" . $slApi . "\"")
    /system script run safelinks-cred
    :if ([:len $slNewPass] >= 12) do={ /user set [find name="admin"] password=$slNewPass }
    :set slNewPass ""
    :log info ("safelinks: paired as " . $rid)
    :put ("Paired as " . $rid)
}

/system script add name="safelinks-checkin" policy=ftp,read,write,policy,test,reboot,sensitive source={
    :global slApi
    :global slRouterId
    :global slKey
    :if ([:len [/system script job find script="safelinks-checkin"]] > 1) do={ :error "busy" }
    :if ([:len $slRouterId] = 0 || [:len $slApi] = 0) do={ :do { /system script run safelinks-cred } on-error={ :error "not paired" } }
    :local auth ("router_id=" . $slRouterId . "&api_key=" . $slKey)
    :local r ""
    :do {
        # output=user came in RouterOS 6.43; older ones save the reply to a file.
        :do {
            :set r [[:parse ":return ([/tool fetch url=\$u http-method=post http-data=\$d check-certificate=no as-value output=user]->\"data\")"] u=($slApi . "/api/agent/checkin") d=$auth]
        } on-error={
            :do { /file remove [find name="safelinks-r.txt"] } on-error={}
            /tool fetch url=($slApi . "/api/agent/checkin") http-method=post http-data=$auth check-certificate=no dst-path="safelinks-r.txt"
            :delay 1s
            :set r [/file get [find name="safelinks-r.txt"] contents]
            /file remove [find name="safelinks-r.txt"]
        }
    } on-error={ :log warning "safelinks: check-in failed" }
    :if ([:typeof [:find $r "NEXT_CHECKIN"]] != "nil") do={
        :do { :if ([/system scheduler get [find name="safelinks-watchdog"] comment] != "0") do={ /system scheduler set [find name="safelinks-watchdog"] comment="0" } } on-error={}
        :local hu [/ip hotspot user find where comment="SafeLinks-held"]
        :if ([:len $hu] > 0) do={ /ip hotspot user set $hu disabled=no comment="SafeLinks"; :log warning "safelinks: contact restored, customers back online" }
        :local hb [/ip hotspot ip-binding find where comment="SafeLinks device-held"]
        :if ([:len $hb] > 0) do={ /ip hotspot ip-binding set $hb disabled=no comment="SafeLinks device" }
    }
    :local doReboot false
    :local doReset ""
    :local pos 0
    :while ($pos < [:len $r]) do={
        :local nl [:find $r "\n" ($pos - 1)]
        :if ([:typeof $nl] = "nil") do={ :set nl [:len $r] }
        :local line [:pick $r $pos $nl]
        :set pos ($nl + 1)
        :if ([:pick $line 0 2] = "C,") do={
            :local s [:pick $line 2 [:len $line]]
            :local f [:toarray ""]
            :local q 0
            :while ($q <= [:len $s]) do={
                :local c [:find $s "," ($q - 1)]
                :if ([:typeof $c] = "nil") do={ :set c [:len $s] }
                :set f ($f, [:pick $s $q $c])
                :set q ($c + 1)
            }
            :local cid ($f->0)
            :local t ($f->1)
            :local u ($f->2)
            :local st "executed"
            :do {
                :if ($t = "extend_user" && [:len [/ip hotspot user find name=$u]] > 0) do={
                    /ip hotspot user set [find name=$u] limit-uptime=($f->6) disabled=no
                    :do { /ip hotspot user reset-counters [find name=$u] } on-error={}
                    :set t "done"
                }
                :if ($t = "create_user" || $t = "extend_user") do={
                    :local prof ("sl-" . ($f->5) . "M-" . ($f->4) . "u")
                    :if ([:len [/ip hotspot user profile find name=$prof]] = 0) do={
                        /ip hotspot user profile add name=$prof rate-limit=(($f->5) . "M/" . ($f->5) . "M") shared-users=[:tonum ($f->4)] add-mac-cookie=yes
                    }
                    :do { /ip hotspot user remove [find name=$u] } on-error={}
                    /ip hotspot user add name=$u password=($f->3) profile=$prof limit-uptime=($f->6) server=all comment="SafeLinks"
                    :if ([:tonum ($f->7)] > 0) do={ /ip hotspot user set [find name=$u] limit-bytes-total=([:tonum ($f->7)] * 1048576) }
                }
                :if ($t = "disable_user") do={
                    :do { /ip hotspot user disable [find name=$u] } on-error={}
                    :do { /ip hotspot active remove [find user=$u] } on-error={}
                    :do { /ip hotspot cookie remove [find user=$u] } on-error={}
                }
                :if ($t = "enable_user") do={ /ip hotspot user enable [find name=$u] }
                :if ($t = "delete_user") do={
                    :do { /ip hotspot active remove [find user=$u] } on-error={}
                    :do { /ip hotspot user remove [find name=$u] } on-error={}
                }
                :if ($t = "kick_user") do={ :do { /ip hotspot active remove [find user=$u] } on-error={} }
                :if ($t = "disconnect_user") do={ :do { /ip hotspot active remove [find mac-address=$u] } on-error={} }
                :if ($t = "bind_mac") do={
                    :do { /ip hotspot ip-binding remove [find mac-address=$u comment!="SafeLinks admin bypass"] } on-error={}
                    /ip hotspot ip-binding add mac-address=$u type=bypassed comment="SafeLinks device"
                }
                :if ($t = "unbind_mac") do={
                    :do { /ip hotspot active remove [find mac-address=$u] } on-error={}
                    :do { /ip hotspot ip-binding remove [find mac-address=$u comment!="SafeLinks admin bypass"] } on-error={}
                }
                :if ($t = "set_ssid") do={
                    :do { [:parse (":foreach w in=[/interface wireless find] do={ /interface wireless set \$w ssid=\"" . $u . "\" }")] } on-error={}
                    :do { [:parse (":foreach w in=[/interface wifi find] do={ /interface wifi set \$w configuration.ssid=\"" . $u . "\" }")] } on-error={}
                }
                :if ($t = "reboot") do={ :set doReboot true }
                :if ($t = "reconfigure") do={ :set doReset $u }
            } on-error={ :set st "failed" }
            :do {
                /tool fetch url=($slApi . "/api/agent/commands/" . $cid . "/ack") http-method=post http-data=($auth . "&status=" . $st) check-certificate=no output=none
            } on-error={}
        }
    }
    :local sess ""
    :foreach a in=[/ip hotspot active find] do={
        :local u [/ip hotspot active get $a user]
        :local tb 0
        :do { :local uid [/ip hotspot user find name=$u]; :set tb ([/ip hotspot user get $uid bytes-in] + [/ip hotspot user get $uid bytes-out]) } on-error={}
        :set sess ($sess . [/ip hotspot active get $a mac-address] . "," . [/ip hotspot active get $a address] . "," . $u . "," . [/ip hotspot active get $a bytes-in] . "," . [/ip hotspot active get $a bytes-out] . "," . [/ip hotspot active get $a uptime] . "," . $tb . ";")
    }
    :local tot [/system resource get total-memory]
    :local used ($tot - [/system resource get free-memory])
    :do {
        /tool fetch url=($slApi . "/api/agent/report") http-method=post http-data=($auth . "&cpu=" . [/system resource get cpu-load] . "&ramUsed=" . $used . "&ramTotal=" . $tot . "&uptime=" . [/system resource get uptime] . "&sessions=" . $sess) check-certificate=no output=none
    } on-error={}
    :if ([:len $doReset] > 0) do={
        :log warning "safelinks: reset and reconfigure requested"
        :local f "safelinks-setup.rsc"
        :if ([:len [/file find name="flash" type="directory"]] > 0) do={ :set f "flash/safelinks-setup.rsc" }
        /tool fetch url=($slApi . "/api/setup/" . $doReset . ".rsc") dst-path=$f check-certificate=no
        :delay 3s
        /system reset-configuration no-defaults=yes skip-backup=yes run-after-reset=$f
    }
    :if ($doReboot) do={ :log warning "safelinks: reboot requested"; :delay 2s; /system reboot }
}

# Watchdog: if the router can't reach SafeLinks for __WDTICKS__ x 10 minutes
# (for example SafeLinks is blocked upstream), vouchers nobody has started
# yet stop working, so no new sales happen without SafeLinks. Customers who
# already paid keep browsing until their own time runs out. If SafeLinks is
# down for everyone (asked from Supabase, which is hosted separately and
# checked over HTTPS so it can't be faked), nothing is counted at all.
# The count lives in the scheduler's comment so a reboot doesn't reset it.
/system script add name="safelinks-watchdog" policy=ftp,read,write,policy,test,sensitive source={
    :global slApi
    :global slRouterId
    :global slKey
    :if ([:len $slRouterId] = 0) do={ :do { /system script run safelinks-cred } on-error={} }
    :local n 0
    :do { :set n [:tonum [/system scheduler get [find name="safelinks-watchdog"] comment]] } on-error={}
    :if ([:typeof $n] != "num") do={ :set n 0 }
    :if ($n = 0) do={
        # In contact: tell SafeLinks which logins have been used (printed
        # vouchers first used while the router was out of contact count too).
        :local used ""
        :foreach u in=[/ip hotspot user find where comment~"^SafeLinks"] do={
            :if ([/ip hotspot user get $u uptime] > 0s) do={ :set used ($used . [/ip hotspot user get $u name] . ",") }
        }
        :if ([:len $used] > 0) do={
            :do { /tool fetch url=($slApi . "/api/agent/used") http-method=post http-data=("router_id=" . $slRouterId . "&api_key=" . $slKey . "&users=" . $used) check-certificate=no output=none } on-error={}
        }
    }
    :local down false
    :if ($n > 0 && [:len "__STATUSURL__"] > 0) do={
        :local s ""
        :do {
            # Compiled at run time: RouterOS before 6.43 lacks these options
            # and simply skips this check.
            :local cc "no"
            :if ([:pick "__STATUSURL__" 0 6] = "https:") do={ :set cc "yes" }
            :set s [[:parse (":return ([/tool fetch url=\"__STATUSURL__\" http-header-field=\"apikey: __STATUSKEY__\" check-certificate=" . $cc . " as-value output=user]->\"data\")")]]
        } on-error={}
        :local p [:find $s "\"age\":"]
        :if ([:typeof $p] != "nil") do={
            :local e [:find $s "}" $p]
            :local age [:tonum [:pick $s ($p + 6) $e]]
            :if ([:typeof $age] = "num" && $age > 600) do={ :set down true }
        }
    }
    :if ($down) do={
        :log warning "safelinks: SafeLinks is down for everyone, customers kept online"
    } else={
        :set n ($n + 1)
        /system scheduler set [find name="safelinks-watchdog"] comment=[:tostr $n]
    }
    :if ($n >= __WDTICKS__) do={
        :local held 0
        :foreach u in=[/ip hotspot user find where comment="SafeLinks" disabled=no] do={
            :local nm [/ip hotspot user get $u name]
            :if ([/ip hotspot user get $u uptime] = 0s && [:len [/ip hotspot active find where user=$nm]] = 0) do={
                /ip hotspot user set $u disabled=yes comment="SafeLinks-held"
                :set held ($held + 1)
            }
        }
        :if ($held > 0) do={ :log error ("safelinks: no contact with SafeLinks, " . $held . " unused vouchers paused") }
    }
}
/system scheduler add name="safelinks-watchdog" interval=10m start-time=startup comment="0" on-event="/system script run safelinks-watchdog" policy=ftp,read,write,policy,test,sensitive

:local paired false
:do { /system script run safelinks-register; :set paired true } on-error={ :log error "safelinks: pairing failed" }
/system scheduler add name="safelinks-checkin" interval=15s start-time=startup on-event="/system script run safelinks-checkin" policy=ftp,read,write,policy,test,reboot,sensitive
:do { /system script run safelinks-checkin } on-error={}
:if ($paired) do={ :put "SAFE_Links: STATUS OK" } else={ :put "SAFE_Links: STATUS PAIRING-FAILED (hotspot configured; check internet and pairing code)" }
:log info "safelinks: setup done"
