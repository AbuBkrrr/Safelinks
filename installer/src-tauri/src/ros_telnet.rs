//! Telnet fallback for MikroTik routers older than RouterOS 6. Their SSH
//! offers only ssh-dss and CBC ciphers (russh can't connect) and their API
//! is off by default, but Telnet is on. Used once, on the local cable to a
//! factory router, to move it to RouterOS 6; the setup script then turns
//! Telnet off.

use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{timeout, Instant};

const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;

pub struct Telnet {
    s: TcpStream,
    buf: String,
}

impl Telnet {
    pub async fn connect(ip: &str, port: u16) -> Result<Telnet, String> {
        let s = timeout(Duration::from_secs(8), TcpStream::connect((ip, port)))
            .await
            .map_err(|_| format!("Timed out connecting to {}:{}", ip, port))?
            .map_err(|e| format!("Telnet connect failed: {}", e))?;
        Ok(Telnet { s, buf: String::new() })
    }

    /// Reads what's available, answering option negotiation with "no".
    async fn pump(&mut self, wait: Duration) -> Result<(), String> {
        let mut raw = [0u8; 4096];
        let n = match timeout(wait, self.s.read(&mut raw)).await {
            Err(_) => return Ok(()),
            Ok(r) => r.map_err(|e| e.to_string())?,
        };
        if n == 0 {
            return Err("The router closed the connection".into());
        }
        let mut out = Vec::new();
        let mut reply = Vec::new();
        let mut i = 0;
        while i < n {
            if raw[i] == IAC && i + 1 < n {
                match raw[i + 1] {
                    DO | DONT if i + 2 < n => {
                        reply.extend_from_slice(&[IAC, WONT, raw[i + 2]]);
                        i += 3;
                    }
                    WILL | WONT if i + 2 < n => {
                        reply.extend_from_slice(&[IAC, DONT, raw[i + 2]]);
                        i += 3;
                    }
                    SB => {
                        while i < n && !(raw[i] == IAC && i + 1 < n && raw[i + 1] == SE) {
                            i += 1;
                        }
                        i += 2;
                    }
                    IAC => {
                        out.push(IAC);
                        i += 2;
                    }
                    _ => i += 2,
                }
            } else {
                out.push(raw[i]);
                i += 1;
            }
        }
        if !reply.is_empty() {
            self.s.write_all(&reply).await.map_err(|e| e.to_string())?;
        }
        // Plain text only: drop NULs and terminal escape sequences.
        let text = String::from_utf8_lossy(&out).replace('\0', "");
        let mut clean = String::with_capacity(text.len());
        let mut it = text.chars().peekable();
        while let Some(ch) = it.next() {
            if ch == '\x1b' {
                if it.peek() == Some(&'[') {
                    it.next();
                    while let Some(&n) = it.peek() {
                        it.next();
                        if n.is_ascii_alphabetic() { break; }
                    }
                } else {
                    it.next();
                }
            } else {
                clean.push(ch);
            }
        }
        self.buf.push_str(&clean);
        Ok(())
    }

    /// Waits until the received text contains one of `marks`; returns the
    /// text up to and including it and keeps the rest.
    async fn until(&mut self, marks: &[&str], total: Duration) -> Result<String, String> {
        let end = Instant::now() + total;
        loop {
            for m in marks {
                if let Some(p) = self.buf.find(m) {
                    let cut = p + m.len();
                    let got = self.buf[..cut].to_string();
                    self.buf = self.buf[cut..].to_string();
                    return Ok(got);
                }
            }
            if Instant::now() >= end {
                return Err("The router stopped answering".into());
            }
            self.pump(Duration::from_millis(500)).await?;
        }
    }

    async fn send(&mut self, line: &str) -> Result<(), String> {
        self.s
            .write_all(format!("{}\r\n", line).as_bytes())
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn login(&mut self, user: &str, pass: &str) -> Result<(), String> {
        self.until(&["ogin: "], Duration::from_secs(15)).await?;
        // +c: no colours, +t: no terminal detection (plain text replies).
        self.send(&format!("{}+ct", user)).await?;
        self.until(&["assword: "], Duration::from_secs(10)).await?;
        self.send(pass).await?;
        loop {
            let got = self
                .until(&["] > ", "ogin: ", "to continue!", "[Y/n]", "[y/N]"], Duration::from_secs(20))
                .await?;
            if got.ends_with("ogin: ") {
                return Err("Login failed: wrong username or password".into());
            }
            if got.ends_with("] > ") {
                // Extra prompts (after "press Enter") arrive a moment later:
                // drop them so each command's reply lines up.
                tokio::time::sleep(Duration::from_millis(1500)).await;
                self.pump(Duration::from_millis(500)).await?;
                self.buf.clear();
                return Ok(());
            }
            // First-login license question or "press Enter".
            self.send(if got.ends_with("[Y/n]") { "n" } else { "" }).await?;
        }
    }

    /// Runs one console command and returns what it printed.
    pub async fn run(&mut self, cmd: &str, wait: Duration) -> Result<String, String> {
        self.send(cmd).await?;
        let out = self.until(&["] > "], wait).await?;
        let body = out.trim_end_matches("] > ");
        let body = match body.rfind('[') {
            Some(p) => &body[..p],
            None => body,
        };
        // Drop the echoed command line.
        Ok(match body.find('\n') {
            Some(p) => body[p + 1..].replace('\r', ""),
            None => String::new(),
        })
    }
}
