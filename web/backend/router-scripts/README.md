# Router agent scripts

Real, device-side scripts that make router provisioning zero-touch —
no reseller ever types in a router's model, firmware, or IP by hand.
Both speak the same vendor-agnostic wire protocol
(`POST /api/agent/register`, `/checkin`, `/commands/:id/ack` — plain
`KEY value`-per-line text, documented in `src/routes/agent.js`); only
the script that speaks it differs per platform.

## MikroTik RouterOS (`SAFELINKS-agent.rsc`)

**Status: written against documented RouterOS 7 scripting syntax, not
yet run against real hardware.** There was no RouterOS available to
test against in the environment this was built in — validate on a
spare device or a Cloud Hosted Router (CHR) VM before rolling it out to
production routers. It manages `/ip hotspot user` directly — RouterOS
has its own built-in hotspot user database, so no separate
captive-portal daemon is needed.

## OpenWrt / GL.iNet (`safelinks-openwrt.sh`) — one-click

**Status: tested end to end on OpenWrt 24.10.8 (x86 VM):** setup over SSH,
pairing, unpaid phone redirected to the portal, purchase, router login,
plan speed limit measured (~11 Mbps on a 10 Mbps plan), pause/resume
cut-off, and survival of a reboot with remaining time kept.

Served filled-in by `GET /api/setup/<CODE>.sh`; the installer detects
OpenWrt (`/etc/openwrt_release`, user `root`) and runs:

```sh
wget -qO /tmp/safelinks.sh --no-check-certificate "<API>/api/setup/<CODE>.sh" && sh /tmp/safelinks.sh
```

No extra packages: nftables (OpenWrt 22.03+) holds back unpaid phones and
sends their web traffic to the portal; uhttpd on port 2080 is the router's
login page; a procd service checks in every 15 s with the same protocol as
MikroTik. Time limits live in the firewall (they expire on the router even
offline). Not enforced on OpenWrt yet: per-plan data caps. GL.iNet models
still on firmware based on OpenWrt 21.02 (iptables) need a firmware update.

## TP-Link Omada and Ubiquiti UniFi (controllers) — no script on the device

**Status: built against the published APIs and tested only against stand-in
controllers in the lab (`src/controllers.js`, `src/routes/controllers.js`).
Not yet tried on real Omada or UniFi hardware.**

These brands are run by a controller, so nothing is installed on them. The
reseller connects the controller once (Routers → Run installer → "TP-Link
Omada or Ubiquiti UniFi"), then sets the controller's portal to
"External Portal Server":

- Omada: URL `https://safelinks.com.ng/hotspot/<controller id>`; the
  account is a Hotspot Manager operator. SafeLinks calls
  `/{omadacId}/api/v2/hotspot/login` then `/extPortal/auth` (EAP or gateway
  body, `time` = expiry in microseconds; per-controller `time_unit` = `ms`
  for controllers that want milliseconds). Omada has no operator call to
  cut a phone off early: pause takes effect when the given time runs out.
- UniFi: external portal server `safelinks.com.ng`; phones arrive at
  `/guest/s/<site>/`. SafeLinks logs in (UniFi OS `/api/auth/login`, or
  classic `/api/login`) and sends `cmd/stamgr` `authorize-guest` with the
  plan's minutes, speed (kbps) and data cap (MB); pause/expiry send
  `unauthorize-guest`. Give each UniFi site a unique name.

The controller must be reachable from the internet (Omada cloud controller,
or a port opened). Private/loopback addresses are refused (set
`ALLOW_PRIVATE_CONTROLLERS=1` only for a lab). Controller passwords are
stored encrypted and never sent back to the browser.

## Generic Linux — OpenWRT, EdgeOS, any Debian/Ubuntu gateway (`SAFELINKS-agent-linux.sh`)

**Status: registration and check-in genuinely tested end-to-end**
against a live SAFELINKS backend — real HTTP calls, real credential
persistence to disk, real command dispatch and ack, not simulated.
**The default command-execution backend (CoovaChilli via
`chilli_query`) has NOT been tested** — no CoovaChilli install was
available either, so that one function was verified with a stand-in
script that just logged its arguments, confirming the *shape* of the
calls is right but not that a real `chilli_query` accepts them exactly
as written. Review `apply_command()` against your actual install.

Unlike MikroTik, most Linux-based router platforms don't have a
built-in hotspot user database — they're normally paired with a
separate captive-portal daemon (CoovaChilli is the most common
open-source one). So the script is split into two parts on purpose:
generic transport logic (registration, check-in, ack — works
identically regardless of what's managing your hotspot) and one
isolated `apply_command()` function you swap out for whatever your box
actually runs (a different `chilli_query` version, a RADIUS user table
via `radclient`, OpenNDS, etc).

**Usage:**
```sh
# 1. Generate a pairing code from the reseller dashboard (Routers -> "Pair a router")
# 2. Edit SAFELINKS_API_URL in the script if not using the default domain
./SAFELINKS-agent-linux.sh register PAIRING_CODE

# 3. Add to cron for 30-second check-ins (cron has no sub-minute
#    granularity, so two offset entries get you there):
#   * * * * *          /path/to/SAFELINKS-agent-linux.sh checkin
#   * * * * * sleep 30; /path/to/SAFELINKS-agent-linux.sh checkin
```

## What "universal" actually means here

Between the two scripts: MikroTik natively, plus any Linux-based
router platform that can run a POSIX shell script and cron (OpenWRT,
EdgeOS's underlying shell, generic Linux gateways) — which covers the
large majority of routers capable of running custom firmware at all.
What's still genuinely out of reach: closed consumer firmware with no
shell/scripting access whatsoever (stock Netgear/TP-Link firmware,
for example) — there's no code to run on those at all without
flashing different firmware first, which is a hardware decision, not
a software gap this project can close.
