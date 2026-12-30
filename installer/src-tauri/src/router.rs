//! MikroTik router provisioning over SSH (russh, pure Rust - no libssh2).

use std::sync::Arc;
use std::time::Duration;

use russh::client::{self, Handle};
use russh::ChannelMsg;
use russh_keys::key::PublicKey;
use serde::Serialize;


const SL_BACKEND: &str = "https://safelinks.com.ng";

struct AcceptAllKeys;

#[async_trait::async_trait]
impl client::Handler for AcceptAllKeys {
    type Error = russh::Error;
    async fn check_server_key(&mut self, _key: &PublicKey) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

/// MikroTik logs in as "admin", OpenWrt / GL.iNet as "root". A reseller
/// should not have to know which, so "admin" falls back to "root".
async fn connect(ip: &str, user: &str, password: &str) -> Result<Handle<AcceptAllKeys>, String> {
    match connect_as(ip, user, password).await {
        Ok(s) => Ok(s),
        Err(e) if user == "admin" && e.starts_with("Authentication rejected") => {
            connect_as(ip, "root", password).await.map_err(|_| e)
        }
        Err(e) => Err(e),
    }
}

/// "openwrt" or "mikrotik", read from the router itself.
async fn detect_platform(session: &mut Handle<AcceptAllKeys>) -> &'static str {
    let out = exec_raw(session, "cat /etc/openwrt_release").await.unwrap_or_default();
    if out.contains("DISTRIB_ID") { "openwrt" } else { "mikrotik" }
}

async fn connect_as(ip: &str, user: &str, password: &str) -> Result<Handle<AcceptAllKeys>, String> {
    let addr = format!("{}:22", ip);
    let mut preferred = russh::Preferred::default();
    preferred.kex = std::borrow::Cow::Borrowed(&[
        russh::kex::DH_G1_SHA1,
        russh::kex::DH_G14_SHA1,
        russh::kex::DH_G14_SHA256,
        russh::kex::DH_G16_SHA512,
        russh::kex::ECDH_SHA2_NISTP256,
        russh::kex::ECDH_SHA2_NISTP384,
        russh::kex::ECDH_SHA2_NISTP521,
        russh::kex::CURVE25519,
        russh::kex::CURVE25519_PRE_RFC_8731,
    ]);
    // RouterOS 6 before 6.45 only has SHA-1 RSA host keys ("ssh-rsa").
    preferred.key = std::borrow::Cow::Borrowed(&[
        russh_keys::key::ED25519,
        russh_keys::key::ECDSA_SHA2_NISTP256,
        russh_keys::key::RSA_SHA2_256,
        russh_keys::key::RSA_SHA2_512,
        russh_keys::key::SSH_RSA,
    ]);
    let mut cfg_inner = client::Config::default();
    cfg_inner.preferred = preferred;
    let cfg = Arc::new(cfg_inner);

    let mut session = tokio::time::timeout(
        Duration::from_secs(15),
        client::connect(cfg, addr.as_str(), AcceptAllKeys),
    )
    .await
    .map_err(|_| format!("Timed out connecting to {}", addr))?
    .map_err(|e| format!("SSH connect failed: {}", e))?;

    let auth = tokio::time::timeout(
        Duration::from_secs(10),
        session.authenticate_password(user, password),
    )
    .await
    .map_err(|_| "Auth timed out".to_string())?
    .map_err(|e| format!("Auth error: {}", e))?;

    if !auth {
        return Err(format!("Authentication rejected for user '{}'", user));
    }
    Ok(session)
}

// ---------------------------------------------------------------------------
// Old MikroTik routers. The setup script is tested down to RouterOS 6.42.
// Anything older (RouterOS 3, 4, 5 and early 6) is first moved to RouterOS
// 6.49 long-term, MikroTik's free update: the router downloads MikroTik's own
// signed package (RouterOS checks the signature) and restarts. RouterOS 5
// and older only accept Telnet from this app, so that is used for this step.
// ---------------------------------------------------------------------------
const OLDEST_TESTED: (u32, u32) = (6, 42);
const UPGRADE_TO: &str = "6.49.19";

enum Console {
    Ssh(Handle<AcceptAllKeys>),
    Telnet(crate::ros_telnet::Telnet),
}

impl Console {
    async fn run(&mut self, cmd: &str, wait: Duration) -> Result<String, String> {
        match self {
            Console::Ssh(h) => tokio::time::timeout(wait, exec_raw(h, cmd))
                .await
                .map_err(|_| "The router stopped answering".to_string())?,
            Console::Telnet(t) => t.run(cmd, wait).await,
        }
    }
}

/// (version text, major, minor, architecture, board) as the router reports.
async fn ros_info(c: &mut Console) -> Result<(String, u32, u32, String, String), String> {
    // "SL" . "V=" so the echoed command itself never matches.
    let out = c
        .run(":put (\"SL\" . \"V=\" . [/system resource get version] . \";\" . [/system resource get architecture-name] . \";\" . [/system resource get board-name])", Duration::from_secs(20))
        .await?;
    let line = out
        .lines()
        .find_map(|l| l.trim().strip_prefix("SLV=").map(|x| x.to_string()))
        .ok_or_else(|| "This MikroTik is too old to read its version (RouterOS 3 or older). SafeLinks needs RouterOS 6 or newer.".to_string())?;
    let mut p = line.split(';');
    let ver = p.next().unwrap_or("").trim().to_string();
    let arch = p.next().unwrap_or("").trim().to_string();
    let board = p.next().unwrap_or("").trim().to_string();
    let num: Vec<u32> = ver
        .split(|ch: char| !ch.is_ascii_digit())
        .filter(|x| !x.is_empty())
        .take(2)
        .filter_map(|x| x.parse().ok())
        .collect();
    Ok((ver, *num.first().unwrap_or(&0), *num.get(1).unwrap_or(&0), arch, board))
}

/// RouterOS 6 package name for this hardware; None when it can't run 6.
fn v6_arch(arch: &str) -> Option<&'static str> {
    match arch.to_ascii_lowercase().as_str() {
        "x86" | "i386" | "x86_64" => Some("x86"),
        "mipsbe" => Some("mipsbe"),
        "powerpc" | "ppc" => Some("ppc"),
        "tile" => Some("tile"),
        "arm" => Some("arm"),
        "mmips" => Some("mmips"),
        "smips" => Some("smips"),
        _ => None, // e.g. mipsle (RB500 series) stopped at RouterOS 5
    }
}

/// SSH, or Telnet when the router's SSH is too old for this app.
async fn open_console(ip: &str, user: &str, password: &str) -> Result<Console, String> {
    match connect(ip, user, password).await {
        Ok(h) => Ok(Console::Ssh(h)),
        Err(e) if e.contains("No common") || e.contains("Timed out connecting") => {
            let mut t = crate::ros_telnet::Telnet::connect(ip, 23).await.map_err(|_| e.clone())?;
            t.login(user, password).await?;
            Ok(Console::Telnet(t))
        }
        Err(e) => Err(e),
    }
}

/// Makes sure a MikroTik runs RouterOS 6.42 or newer, updating it if needed.
/// Ok(true) when it was updated. Leaves no connection open.
async fn ensure_modern_routeros(ip: &str, user: &str, password: &str, log: &mut Vec<String>) -> Result<bool, String> {
    let mut c = open_console(ip, user, password).await?;
    if let Console::Ssh(h) = &mut c {
        if detect_platform(h).await == "openwrt" {
            if let Console::Ssh(h) = c { let _ = h.disconnect(russh::Disconnect::ByApplication, "", "").await; }
            return Ok(false);
        }
    }
    let (ver, major, minor, arch, board) = ros_info(&mut c).await?;
    if (major, minor) >= OLDEST_TESTED {
        if let Console::Ssh(h) = c { let _ = h.disconnect(russh::Disconnect::ByApplication, "", "").await; }
        return Ok(false);
    }
    let pkg_arch = v6_arch(&arch).ok_or_else(|| format!(
        "This MikroTik ({}, RouterOS {}) is too old to run RouterOS 6, which SafeLinks needs. Use a newer MikroTik model.", board, ver))?;
    log.push(format!("This MikroTik runs RouterOS {}. Updating it to RouterOS {} first (free MikroTik update, about 5 minutes). Keep it plugged in.", ver, UPGRADE_TO));
    let file = format!("routeros-{}-{}.npk", pkg_arch, UPGRADE_TO);
    // download.mikrotik.com over http: RouterOS 5 has no https, and RouterOS
    // verifies the package's MikroTik signature before installing it.
    let out = c
        .run(&format!("/tool fetch url=\"http://download.mikrotik.com/routeros/{}/{}\" dst-path=\"{}\"", UPGRADE_TO, file, file), Duration::from_secs(900))
        .await?;
    if !out.contains("finished") {
        let why = out.lines().map(|l| l.trim()).filter(|l| !l.is_empty() && !l.starts_with("status:")).last().unwrap_or("").to_string();
        return Err(format!("The router could not download the RouterOS update. Check its internet cable. {}", why));
    }
    let _ = c.run("/system script remove [find name=\"safelinks-update\"]", Duration::from_secs(10)).await;
    let _ = c.run("/system script add name=\"safelinks-update\" source=\"/system reboot\"", Duration::from_secs(10)).await;
    let _ = c.run("/system script run safelinks-update", Duration::from_secs(5)).await;
    drop(c);
    log.push("Router is installing the update and restarting...".to_string());
    tokio::time::sleep(Duration::from_secs(60)).await;
    for _ in 0..48 {
        if let Ok(mut c) = open_console(ip, user, password).await {
            if let Ok((v, ma, mi, _, _)) = ros_info(&mut c).await {
                let _ = c.run("/system script remove [find name=\"safelinks-update\"]", Duration::from_secs(10)).await;
                if let Console::Ssh(h) = c { let _ = h.disconnect(russh::Disconnect::ByApplication, "", "").await; }
                if (ma, mi) >= OLDEST_TESTED {
                    log.push(format!("Router updated to RouterOS {}.", v));
                    return Ok(true);
                }
                return Err(format!("The router restarted but is still on RouterOS {}; its licence may not allow updates. Update it to RouterOS 6 or 7 in Winbox, then click Set up again.", v));
            }
        }
        tokio::time::sleep(Duration::from_secs(10)).await;
    }
    Err("The router has not come back after the update. Wait 5 minutes, then click Set up again.".to_string())
}

fn is_ros_error(s: &str) -> bool {
    let lower = s.to_lowercase();
    let trimmed = s.trim_start();
    lower.contains("no such item")
        || lower.contains("syntax error")
        || lower.contains("bad command name")
        || lower.contains("invalid value")
        || lower.contains("script error")
        || lower.contains("failure:")
        || trimmed.starts_with('!')
}

async fn exec(session: &mut Handle<AcceptAllKeys>, cmd: &str) -> Result<String, String> {
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("channel open failed: {}", e))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("exec failed: {}", e))?;

    let mut out: Vec<u8> = Vec::new();
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Data { ref data }) => out.extend_from_slice(data),
            Some(ChannelMsg::ExtendedData { ref data, .. }) => out.extend_from_slice(data),
            Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => break,
            _ => {}
        }
    }
    let s = String::from_utf8_lossy(&out).into_owned();
    if is_ros_error(&s) {
        return Err(s.trim().to_string());
    }
    Ok(s)
}


async fn run_script_via_shell(
    session: &mut Handle<AcceptAllKeys>,
    script: &str,
) -> Result<String, String> {
    // RouterOS exec mode collapses everything to one line. Interactive shell
    // mode accepts newline-separated multi-line scripts. We open a shell
    // channel, dump the whole script, then read until output goes idle.
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("shell channel open failed: {}", e))?;

    channel
        .request_shell(true)
        .await
        .map_err(|e| format!("request_shell failed: {}", e))?;

    // Let RouterOS print its first prompt
    tokio::time::sleep(Duration::from_millis(900)).await;

    // Drain the initial banner
    let mut pre: Vec<u8> = Vec::new();
    loop {
        match tokio::time::timeout(Duration::from_millis(400), channel.wait()).await {
            Ok(Some(ChannelMsg::Data { ref data })) => pre.extend_from_slice(data),
            _ => break,
        }
    }

    // Send the whole script. \n works in shell mode.
    let mut payload = String::new();
    payload.push_str(script);
    if !script.ends_with('\n') { payload.push('\n'); }

    channel
        .data(payload.as_bytes())
        .await
        .map_err(|e| format!("write failed: {}", e))?;

    // Read until output goes quiet for 3 consecutive seconds, or 90s hard cap.
    let hard_deadline = tokio::time::Instant::now() + Duration::from_secs(90);
    let mut out: Vec<u8> = Vec::new();

    loop {
        let now = tokio::time::Instant::now();
        if now >= hard_deadline { break; }

        let wait_for = Duration::from_secs(3);
        match tokio::time::timeout(wait_for, channel.wait()).await {
            Ok(Some(ChannelMsg::Data { ref data })) => out.extend_from_slice(data),
            Ok(Some(ChannelMsg::ExtendedData { ref data, .. })) => out.extend_from_slice(data),
            Ok(Some(ChannelMsg::Eof)) | Ok(Some(ChannelMsg::Close)) | Ok(None) => break,
            Ok(Some(_)) => {}
            Err(_) => break, // idle timeout - script has finished
        }
    }

    let _ = channel.close().await;
    Ok(String::from_utf8_lossy(&out).into_owned())
}
async fn exec_raw(session: &mut Handle<AcceptAllKeys>, cmd: &str) -> Result<String, String> {
    // Like exec() but does NOT reject on RouterOS runtime error strings.
    // Script transport wants the raw output so we can look for STATUS OK.
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| format!("channel open failed: {}", e))?;

    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("exec failed: {}", e))?;

    let mut out: Vec<u8> = Vec::new();
    loop {
        match channel.wait().await {
            Some(ChannelMsg::Data { ref data }) => out.extend_from_slice(data),
            Some(ChannelMsg::ExtendedData { ref data, .. }) => out.extend_from_slice(data),
            Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => break,
            _ => {}
        }
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}
fn escape_ros(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn count_ros_entries(s: &str) -> usize {
    s.lines()
        .filter(|l| {
            let t = l.trim_start();
            t.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false)
        })
        .count()
}


/// Compress a .rsc file into one top-level statement per line, preserving
/// block structure. RouterOS exec mode rejects multi-line :do{} and
/// :if ... do={} blocks - they must be on one line with balanced braces.
/// Bare ":global NAME" declarations are dropped (they are set by the preamble).
fn compress_rsc_to_statements(rsc: &str) -> Vec<String> {
    let mut statements: Vec<String> = Vec::new();
    let mut pending = String::new();
    let mut depth: i32 = 0;

    for raw in rsc.lines() {
        let t = raw.trim();
        if t.is_empty() { continue; }
        if t.starts_with('#') { continue; }

        // Skip bare ":global NAME" - set by preamble instead.
        if t.starts_with(":global ") {
            let parts: Vec<&str> = t.split_whitespace().collect();
            if parts.len() == 2 { continue; }
        }

        for ch in t.chars() {
            match ch {
                '{' => depth += 1,
                '}' => depth -= 1,
                _ => {}
            }
        }

        if !pending.is_empty() { pending.push(' '); }
        pending.push_str(t);

        if depth <= 0 {
            statements.push(pending.clone());
            pending.clear();
            depth = 0;
        }
    }

    if !pending.is_empty() { statements.push(pending); }
    statements
}

/// Count RouterOS error markers. "no such item" is deliberately NOT counted -
/// it is benign output from remove commands when the target did not exist.
fn count_ros_errors(s: &str) -> usize {
    let lower = s.to_lowercase();
    let patterns = [
        "syntax error",
        "bad parameter name",
        "expected closing brace",
        "expected end of command",
        "invalid value",
        "input does not match",
        "script error",
        "failure:",
        "bad command name",
    ];
    patterns.iter().map(|p| lower.matches(p).count()).sum()
}
#[derive(Serialize)]
pub struct TestSshResult {
    pub ok: bool,
    pub ip: String,
    pub identity: String,
    pub resource: String,
}

#[derive(Serialize)]
pub struct ApplyResult {
    pub ok: bool,
    pub ssid: String,
    pub applied: usize,
    pub failed: usize,
    pub log: Vec<String>,
}

#[derive(Serialize)]
pub struct StatusCheck {
    pub label: String,
    pub ok: bool,
    pub warn_only: bool,
    pub detail: String,
}

#[derive(Serialize)]
pub struct RouterStatus {
    pub ssh_ok: bool,
    pub overall_ok: bool,
    pub checks: Vec<StatusCheck>,
}

#[tauri::command]
pub async fn installer_router_test_ssh(
    ip: String,
    user: String,
    password: String,
) -> Result<TestSshResult, String> {
    let mut session = match connect(&ip, &user, &password).await {
        Ok(s) => s,
        Err(e) if e.contains("No common") => {
            // RouterOS 5 or older: readable over Telnet, updated during setup.
            let mut t = crate::ros_telnet::Telnet::connect(&ip, 23).await.map_err(|_| e.clone())?;
            t.login(&user, &password).await?;
            let mut c = Console::Telnet(t);
            let (ver, _, _, arch, board) = ros_info(&mut c).await?;
            let note = if v6_arch(&arch).is_some() {
                format!("RouterOS {}: SafeLinks will update it to RouterOS {} during setup.", ver, UPGRADE_TO)
            } else {
                format!("RouterOS {}: this model is too old for SafeLinks (it can't run RouterOS 6).", ver)
            };
            return Ok(TestSshResult { ok: true, ip, identity: format!("MikroTik {}", board), resource: note });
        }
        Err(e) => return Err(e),
    };
    let (identity, resource) = if detect_platform(&mut session).await == "openwrt" {
        let rel = exec_raw(&mut session, "cat /etc/openwrt_release; cat /tmp/sysinfo/model 2>/dev/null").await.unwrap_or_default();
        (format!("OpenWrt router ({})", exec_raw(&mut session, "uci -q get system.@system[0].hostname").await.unwrap_or_default().trim()), rel)
    } else {
        (exec(&mut session, "/system identity print").await?, exec(&mut session, "/system resource print").await?)
    };
    let _ = session
        .disconnect(russh::Disconnect::ByApplication, "", "")
        .await;
    Ok(TestSshResult {
        ok: true,
        ip,
        identity: identity.trim().to_string(),
        resource: resource.trim().to_string(),
    })
}

#[tauri::command]
pub async fn installer_router_apply_config(
    ip: String,
    user: String,
    password: String,
    ssid: String,
    wifi_password: String,
    reseller_id: Option<String>,
    admin_mac: Option<String>,
    auth_token: Option<String>,
    pairing_code: Option<String>,
) -> Result<ApplyResult, String> {
    if ssid.is_empty() || ssid.len() > 32 {
        return Err("SSID must be 1..32 characters".into());
    }
    // Hotspot WiFi is always open (customers go straight to the payment
    // page); the backend ignores any password an older app sends.
    let _ = &wifi_password;

    let mut log: Vec<String> = Vec::new();
    let mut applied = 0usize;
    let mut failed = 0usize;
    if let Err(e) = ensure_modern_routeros(&ip, &user, &password, &mut log).await {
        log.push(format!("ERROR: {}", e));
        return Ok(ApplyResult { ok: false, ssid, applied, failed: 1, log });
    }
    let mut session = connect(&ip, &user, &password).await?;

    // The router setup script lives ONLY on the backend. We ask it for a
    // setup code bound to this reseller + WiFi settings, then run the one
    // line that makes the router download and import the current script.
    // An old copy of this app therefore still applies today's script.
    let _ = reseller_id; // the backend derives the reseller from auth_token
    let _ = pairing_code;
    let auth = auth_token.unwrap_or_default();
    if auth.is_empty() {
        failed = 1;
        log.push("ERROR: not signed in. Sign out and sign in again.".to_string());
        let _ = session.disconnect(russh::Disconnect::ByApplication, "", "").await;
        return Ok(ApplyResult { ok: false, ssid, applied, failed, log });
    }
    let platform = detect_platform(&mut session).await;
    log.push(format!("Router type: {}", if platform == "openwrt" { "OpenWrt / GL.iNet" } else { "MikroTik" }));
    let (code, command) = match request_setup_command(&auth, &ssid, &wifi_password, admin_mac.as_deref().unwrap_or(""), platform).await {
        Ok(v) => v,
        Err(e) => {
            failed = 1;
            log.push(format!("Could not get a setup code from SAFE_Links: {}", e));
            let _ = session.disconnect(russh::Disconnect::ByApplication, "", "").await;
            return Ok(ApplyResult { ok: false, ssid, applied, failed, log });
        }
    };
    if platform == "openwrt" {
        // OpenWrt keeps its settings (no reset): the script runs to the end
        // over this connection and prints DONE.
        log.push(format!("Setup code {} created. Setting up the router (about a minute)...", code));
        let out = exec_raw(&mut session, &command).await.unwrap_or_else(|e| format!("(connection closed: {})", e));
        let _ = session.disconnect(russh::Disconnect::ByApplication, "", "").await;
        for line in out.lines().filter(|l| l.contains("SAFE_Links")).take(12) { log.push(line.trim().to_string()); }
        if out.contains("SAFE_Links: DONE") && wait_for_pairing(&auth, &code, 60).await {
            applied = 1;
            log.push("SUCCESS: router configured, paired and serving the portal.".to_string());
        } else {
            failed = 1;
            if !out.contains("SAFE_Links") {
                log.push("The router could not download the setup. Is its internet (WAN) cable plugged in?".to_string());
                for line in out.lines().filter(|l| !l.trim().is_empty()).take(6) { log.push(line.trim().to_string()); }
            }
        }
        return Ok(ApplyResult { ok: failed == 0, ssid, applied, failed, log });
    }
    log.push(format!("Setup code {} created. Resetting the router and setting it up...", code));
    // The reset drops this connection; that is expected.
    let out = exec_raw(&mut session, &command).await.unwrap_or_else(|e| format!("(connection closed: {})", e));
    let _ = session.disconnect(russh::Disconnect::ByApplication, "", "").await;
    if out.contains("failure") && !out.contains("RESETTING") {
        failed = 1;
        log.push("The router could not download the setup. Is its internet cable in port 1 (ether1)?".to_string());
        for line in out.lines().filter(|l| !l.trim().is_empty()).take(8) { log.push(line.trim().to_string()); }
    } else {
        log.push("Router is restarting with SafeLinks. Waiting for it to come online (up to 5 minutes)...".to_string());
        match wait_for_pairing(&auth, &code, 300).await {
            true => { applied = 1; log.push("SUCCESS: router configured, paired and serving the portal.".to_string()); }
            false => { failed = 1; log.push("The router has not come online yet. Check its internet cable, then look at your dashboard in a few minutes.".to_string()); }
        }
    }

    Ok(ApplyResult {
        ok: failed == 0,
        ssid,
        applied,
        failed,
        log,
    })
}

async fn build_status(session: &mut Handle<AcceptAllKeys>) -> RouterStatus {
    let mut checks: Vec<StatusCheck> = Vec::new();

    let id_out = exec(session, "/system identity print").await.unwrap_or_default();
    let id_val = id_out
        .lines()
        .find(|l| l.trim_start().starts_with("name:"))
        .map(|l| l.trim().to_string())
        .unwrap_or_else(|| "unknown".to_string());
    checks.push(StatusCheck {
        label: "Router identity".into(),
        ok: true,
        warn_only: false,
        detail: id_val,
    });

    let hs_out = exec(session, "/ip hotspot print").await.unwrap_or_default();
    let hs_count = count_ros_entries(&hs_out);
    checks.push(StatusCheck {
        label: "Hotspot server".into(),
        ok: hs_count > 0,
        warn_only: false,
        detail: if hs_count > 0 {
            format!("{} active", hs_count)
        } else {
            "Not found - captive portal will not redirect".into()
        },
    });

    let dhcp_out = exec(session, "/ip dhcp-server print").await.unwrap_or_default();
    let dhcp_count = count_ros_entries(&dhcp_out);
    checks.push(StatusCheck {
        label: "DHCP server".into(),
        ok: dhcp_count > 0,
        warn_only: false,
        detail: if dhcp_count > 0 {
            format!("{} active", dhcp_count)
        } else {
            "Not found - clients will not get an IP".into()
        },
    });

    let wg_out = exec(session, "/ip hotspot walled-garden print").await.unwrap_or_default();
    let wg_count = count_ros_entries(&wg_out);
    let has_safelinks = wg_out.contains("safelinks.com.ng");
    let has_backend = wg_out.contains("backend-services-production");
    checks.push(StatusCheck {
        label: "Walled garden".into(),
        ok: wg_count >= 2 && has_safelinks && has_backend,
        warn_only: false,
        detail: if wg_count == 0 {
            "No entries - clients cannot reach the portal".into()
        } else {
            format!(
                "{} entries (portal: {}, backend: {})",
                wg_count,
                if has_safelinks { "yes" } else { "no" },
                if has_backend { "yes" } else { "no" }
            )
        },
    });

    let wlan_out = exec(session, "/interface print where type=wlan").await.unwrap_or_default();
    let wlan_count = count_ros_entries(&wlan_out);
    checks.push(StatusCheck {
        label: "WiFi radio".into(),
        ok: wlan_count > 0,
        warn_only: true,
        detail: if wlan_count > 0 {
            format!("{} radio(s) detected", wlan_count)
        } else {
            "No wireless interface - wired-only deploy".into()
        },
    });

    let overall_ok = checks.iter().filter(|c| !c.warn_only).all(|c| c.ok);

    RouterStatus {
        ssh_ok: true,
        overall_ok,
        checks,
    }
}


#[tauri::command]
pub async fn installer_router_execute_command(
    ip: String,
    user: String,
    password: String,
    command: String,
) -> Result<String, String> {
    let mut session = connect(&ip, &user, &password).await?;
    let out = exec_raw(&mut session, &command).await?;
    let _ = session.disconnect(russh::Disconnect::ByApplication, "", "").await;
    Ok(out)
}

#[tauri::command]
pub async fn installer_router_get_sessions(
    ip: String,
    user: String,
    password: String,
) -> Result<String, String> {
    let mut session = connect(&ip, &user, &password).await?;
    let out = exec_raw(&mut session, "/ip hotspot active print terse").await?;
    let _ = session.disconnect(russh::Disconnect::ByApplication, "", "").await;
    Ok(out)
}

#[tauri::command]
pub async fn installer_router_check_status(
    ip: String,
    user: String,
    password: String,
) -> Result<RouterStatus, String> {
    let mut session = connect(&ip, &user, &password).await?;
    let status = build_status(&mut session).await;
    let _ = session
        .disconnect(russh::Disconnect::ByApplication, "", "")
        .await;
    Ok(status)
}


// ========================================================================
// Option B: save the .rsc to disk for manual Winbox import.
// No SSH, no exec mode, no shell channel. Just writes a file.
// ========================================================================
#[tauri::command]
pub async fn installer_save_rsc(
    ssid: String,
    wifi_password: String,
    reseller_id: String,
    admin_mac: String,
    auth_token: Option<String>,
) -> Result<String, String> {
    let _ = reseller_id;
    let auth = auth_token.unwrap_or_default();
    if auth.is_empty() {
        return Err("Sign in first: the setup command is created by your SAFE_Links account.".into());
    }
    let (code, command) = request_setup_command(&auth, &ssid, &wifi_password, &admin_mac, "mikrotik").await?;
    let body = format!(
        "SAFE_Links router setup (code {}, valid 60 minutes)\r\n\r\nOpen Winbox > New Terminal on the MikroTik and paste this ONE line:\r\n\r\n{}\r\n",
        code, command
    );
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "cannot find home directory".to_string())?;
    let dir = std::path::PathBuf::from(home).join("Documents").join("SAFE_Links");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {}", e))?;
    let path = dir.join("safelinks-setup-command.txt");
    std::fs::write(&path, body.as_bytes()).map_err(|e| format!("write failed: {}", e))?;
    Ok(path.to_string_lossy().to_string())
}

/// Ask the backend for a setup code bound to this reseller and WiFi settings.
/// Returns (code, one-line RouterOS command).
async fn request_setup_command(
    auth_token: &str,
    ssid: &str,
    wifi_password: &str,
    admin_mac: &str,
    platform: &str,
) -> Result<(String, String), String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("http client: {}", e))?;
    let resp = client
        .post(format!("{}/api/reseller/pairing-codes", backend_url()))
        .bearer_auth(auth_token)
        .json(&serde_json::json!({ "ssid": ssid, "wifiPassword": wifi_password, "adminMac": admin_mac, "reset": true }))
        .send()
        .await
        .map_err(|e| format!("network: {}", e))?;
    let status = resp.status();
    let body: serde_json::Value = resp.json().await.map_err(|e| format!("bad response: {}", e))?;
    if !status.is_success() {
        return Err(body.get("error").and_then(|v| v.as_str()).unwrap_or("request failed").to_string());
    }
    let code = body.get("code").and_then(|v| v.as_str()).ok_or("no code in response")?.to_string();
    if platform == "openwrt" {
        let cmd = body.get("openwrtCommand").and_then(|v| v.as_str())
            .ok_or("SAFE_Links has not been updated for OpenWrt routers yet")?.to_string();
        return Ok((code, cmd));
    }
    let url = body.get("setupUrl").and_then(|v| v.as_str()).ok_or("no setupUrl in response")?.to_string();
    // Download the setup script to the router, wipe its old settings and run
    // the script as the router starts up clean. Works the same on a new
    // router and on one somebody configured before.
    let command = format!(
        ":local f \"safelinks-setup.rsc\"; :if ([:len [/file find name=\"flash\" type=\"directory\"]] > 0) do={{ :set f \"flash/safelinks-setup.rsc\" }}; /tool fetch url=\"{}\" dst-path=$f check-certificate=no; :delay 3s; :put \"SAFE_Links: RESETTING\"; /system reset-configuration no-defaults=yes skip-backup=yes run-after-reset=$f",
        url
    );
    Ok((code, command))
}

/// Poll the dashboard until the router has used its setup code.
async fn wait_for_pairing(auth_token: &str, code: &str, max_secs: u64) -> bool {
    let client = match reqwest::Client::builder().timeout(Duration::from_secs(10)).build() { Ok(c) => c, Err(_) => return false };
    let deadline = tokio::time::Instant::now() + Duration::from_secs(max_secs);
    while tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_secs(10)).await;
        if let Ok(r) = client.get(format!("{}/api/reseller/pairing-codes/{}", backend_url(), code)).bearer_auth(auth_token).send().await {
            if let Ok(v) = r.json::<serde_json::Value>().await {
                if v.get("status").and_then(|s| s.as_str()) == Some("used") { return true; }
            }
        }
    }
    false
}

/// Backend base URL; SAFELINKS_API overrides it for staging/self-hosting.
fn backend_url() -> String {
    std::env::var("SAFELINKS_API")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| SL_BACKEND.to_string())
}

/// Publish the RSC to our backend, then tell the router to pull it via
/// /tool fetch. Avoids RouterOS SFTP (unreliable on several firmware builds).
/// Returns the local path where the router saved the file, ready for /import.
#[allow(dead_code)]
async fn publish_and_fetch_rsc(
    session: &mut Handle<AcceptAllKeys>,
    auth_token: &str,
    rsc_text: &str,
    remote_filename: &str,
    log: &mut Vec<String>,
) -> Result<String, String> {
    let remote_file = remote_filename;

    // Step 1 — POST the RSC to our backend, get a short-lived download URL.
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("reqwest build: {}", e))?;

    let payload = serde_json::json!({ "content": rsc_text });
    let resp = client
        .post(format!("{}/api/installer/rsc-publish", backend_url()))
        .bearer_auth(auth_token)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("publish POST failed: {}", e))?;

    let status = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("publish HTTP {}: {}", status.as_u16(), body_text.trim()));
    }
    let body: serde_json::Value = serde_json::from_str(&body_text)
        .map_err(|e| format!("publish response not JSON: {} — body={}", e, body_text.trim()))?;
    let url = body.get("url").and_then(|v| v.as_str())
        .ok_or_else(|| format!("publish response missing 'url': {}", body_text.trim()))?
        .to_string();
    log.push(format!("RSC published ({} bytes) → {}", rsc_text.len(), url));

    // Step 2 — tell the router to pull the file itself.
    // 1. Force cleanup of old agent scripts
let _ = exec_raw(session, "/system script remove [find name=\"safelinks-checkin\"]").await;
let _ = exec_raw(session, "/system scheduler remove [find name=\"safelinks-checkin\"]").await;

// 2. Retry fetch with verification
let mut fetch_ok = false;
for attempt in 1..=5 {
    let fetch_cmd = format!(
        "/tool fetch url=\"{}\" dst-path=\"{}\" check-certificate=no",
        url, remote_file
    );
    log.push(format!("Attempting to fetch agent (try {})...", attempt));
    
    match exec_raw(session, &fetch_cmd).await {
        Ok(out) => {
            if out.contains("failure:") || out.contains("status: failed") {
                log.push(format!("Fetch failed: {}", out.trim()));
            } else {
                // Wait for the file to actually appear in the filesystem
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                let check_cmd = format!("/file print where name=\"{}\"", remote_file);
                let check_out = exec_raw(session, &check_cmd).await.unwrap_or_default();
                if check_out.contains(remote_file) {
                    fetch_ok = true;
                    log.push(format!("Agent downloaded to {}", remote_file));
                    break;
                } else {
                    log.push("Fetch command succeeded but file is missing.".to_string());
                }
            }
        }
        Err(e) => log.push(format!("Fetch error: {}", e)),
    }
    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
}

if !fetch_ok {
    return Err("CRITICAL: Could not download agent script to router. Check internet access.".to_string());
}

log.push("Agent file verified on router.".to_string());

    // Step 3 — confirm the file exists on the router.
    let check_cmd = format!("/file print where name=\"{}\"", remote_file);
    let check_out = exec_raw(session, &check_cmd).await.unwrap_or_default();
    if !check_out.contains(remote_file) {
        return Err(format!(
            "file '{}' not found after fetch — file print returned: {}",
            remote_file, check_out.trim()
        ));
    }
    let size_line = check_out.lines()
        .find(|l| l.contains(remote_file))
        .unwrap_or("")
        .trim().to_string();
    log.push(format!("Verified on router: {}", size_line));

    Ok(remote_file.to_string())
}
