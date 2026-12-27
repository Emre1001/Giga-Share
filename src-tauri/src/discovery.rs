//! LAN discovery over UDP.
//! Hello:  `GIGASHARE_V3:{instance_id}|{name}|{device_type}|{port}|{os_type}[|{p2p_id}]`
//! Extra:  `GIGASHARE_X1:{instance_id}|{quic_port}` (since 1.2: encrypted LAN transfers; older versions ignore it)
//! Bye:    `GIGASHARE_BYE:{instance_id}` (sent on exit so peers vanish immediately)
//!
//! Broadcast alone is unreliable (routers, access points and phones drop it), so there are four ways to meet:
//! 1. broadcast (global + per subnet) and multicast every few seconds,
//! 2. a direct answer to every hello, so one working direction is enough for both sides,
//! 3. direct hellos to devices added by address,
//! 4. a direct hello to every address of the subnet while nobody has been found.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket};
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use crate::state::{device_type, os_type, AppState, Peer, PeerEntry};

pub const PORT: u16 = 52525;
const GROUP: Ipv4Addr = Ipv4Addr::new(239, 255, 52, 52);
const INTERVAL: Duration = Duration::from_secs(2);
/// Without a window nobody watches the list: save battery.
const INTERVAL_BACKGROUND: Duration = Duration::from_secs(6);
/// Screen off: just often enough that others do not drop us (they wait `PEER_TIMEOUT`).
const INTERVAL_SCREEN_OFF: Duration = Duration::from_secs(11);
const PEER_TIMEOUT: Duration = Duration::from_secs(14);
const REPLY_EVERY: Duration = Duration::from_secs(3);
const SWEEP_EVERY: Duration = Duration::from_secs(25);
const MAX_PEERS: usize = 128;

/// Debug builds can run several instances on one machine (see `state::dev_var`).
pub fn port() -> u16 {
    crate::state::dev_var("GIGASHARE_DISCOVERY_PORT").and_then(|p| p.parse().ok()).unwrap_or(PORT)
}

#[derive(serde::Serialize, Clone, PartialEq, Default, Debug)]
pub struct LanStatus {
    pub ips: Vec<String>,
    /// The system refuses LAN traffic (Android local-network permission, VPN kill switch, firewall).
    pub blocked: bool,
    pub vpn: bool,
}

struct Net {
    ip: Ipv4Addr,
    prefix: u8,
    broadcast: Ipv4Addr,
}

fn is_vpn_name(name: &str) -> bool {
    let n = name.to_lowercase();
    ["tun", "wg", "ppp", "utun", "mullvad", "nordlynx", "proton", "tailscale", "wireguard", "openvpn", "zerotier"].iter().any(|v| n.starts_with(v))
}

fn is_mobile_data(name: &str) -> bool {
    ["rmnet", "ccmni", "pdp", "clat", "v4-", "r_rmnet"].iter().any(|v| name.starts_with(v))
}

/// Real LAN interfaces (Wi-Fi, Ethernet, hotspot) and whether a VPN is up.
fn networks() -> (Vec<Net>, bool) {
    let mut vpn = false;
    let mut out = Vec::new();
    for i in if_addrs::get_if_addrs().unwrap_or_default() {
        let if_addrs::IfAddr::V4(v4) = &i.addr else { continue };
        if v4.ip.is_loopback() || v4.ip.is_link_local() || is_mobile_data(&i.name) {
            continue;
        }
        if is_vpn_name(&i.name) {
            vpn = true;
            continue;
        }
        let mask = u32::from(v4.netmask);
        out.push(Net {
            ip: v4.ip,
            prefix: mask.count_ones() as u8,
            broadcast: v4.broadcast.unwrap_or_else(|| Ipv4Addr::from(u32::from(v4.ip) | !mask)),
        });
    }
    // Private addresses first: that is the one people can type in on the other device.
    out.sort_by_key(|n| !n.ip.is_private());
    (out, vpn)
}

pub fn status(app: &AppHandle) -> LanStatus {
    let st = app.state::<AppState>().lan_status.lock().unwrap().clone();
    if st.ips.is_empty() {
        let (nets, vpn) = networks();
        return LanStatus { ips: nets.iter().map(|n| n.ip.to_string()).collect(), vpn, ..st };
    }
    st
}

fn emit_peers(app: &AppHandle) {
    let _ = app.emit("peers_changed", peers(app));
}

pub fn peers(app: &AppHandle) -> Vec<Peer> {
    let state = app.state::<AppState>();
    let mut list: Vec<Peer> = state.peers.lock().unwrap().values().map(|e| e.peer.clone()).collect();
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.cmp(&b.id)));
    list
}

/// Looks again right now, including the direct sweep over the subnet.
pub fn scan_now(app: &AppHandle) {
    if let Some(tx) = &*app.state::<AppState>().scan.lock().unwrap() {
        let _ = tx.send(());
    }
}

/// `192.168.1.20` or `192.168.1.20:52525`. Only addresses of local networks.
pub fn parse_host(s: &str) -> Option<SocketAddr> {
    let s = s.trim();
    let addr = s.parse::<SocketAddrV4>().or_else(|_| s.parse::<Ipv4Addr>().map(|ip| SocketAddrV4::new(ip, port()))).ok()?;
    is_local(*addr.ip()).then_some(SocketAddr::V4(addr))
}

fn is_local(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    // Private, link-local, CGNAT (Tailscale and friends) and, for tests, loopback.
    ip.is_private() || ip.is_link_local() || (a == 100 && (64..128).contains(&b)) || (cfg!(debug_assertions) && ip.is_loopback())
}

fn hellos(app: &AppHandle) -> [String; 2] {
    let state = app.state::<AppState>();
    let s = state.settings();
    let ep = state.router.get().map(|r| r.endpoint().clone());
    let p2p_id = ep.as_ref().map(|e| hex::encode(e.id().as_bytes())).unwrap_or_default();
    let quic = ep.and_then(|e| e.bound_sockets().into_iter().find(|a| a.is_ipv4()).map(|a| a.port())).unwrap_or(0);
    [
        format!(
            "GIGASHARE_V3:{}|{}|{}|{}|{}|{}",
            state.instance_id,
            s.device_name.replace('|', " "),
            device_type(state.tv.load(Ordering::SeqCst)),
            s.port,
            os_type(),
            p2p_id
        ),
        format!("GIGASHARE_X1:{}|{}", state.instance_id, quic),
    ]
}

pub fn start(app: AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel();
    *app.state::<AppState>().scan.lock().unwrap() = Some(tx);
    std::thread::spawn(move || {
        // Another program (or an old instance that is still closing) may hold the port: keep trying.
        let mut told = false;
        let sock = loop {
            match UdpSocket::bind(("0.0.0.0", port())) {
                Ok(s) => break s,
                Err(e) => {
                    if !told {
                        told = true;
                        let msg = format!("LAN discovery unavailable (UDP {}): {e}", port());
                        log::error!("{msg}");
                        let _ = app.emit("app_error", msg);
                    }
                    std::thread::sleep(Duration::from_secs(5));
                }
            }
        };
        let _ = sock.set_broadcast(true);
        let _ = sock.set_multicast_loop_v4(false);
        let _ = sock.set_multicast_ttl_v4(1);
        match sock.try_clone() {
            Ok(sender) => {
                let app2 = app.clone();
                std::thread::spawn(move || announce(app2, sender, rx));
            }
            Err(e) => log::error!("clone udp socket: {e}"),
        }
        listen(app, sock);
    });
}

fn denied(e: &std::io::Error) -> bool {
    // EPERM / EACCES, WSAEACCES
    e.kind() == std::io::ErrorKind::PermissionDenied || matches!(e.raw_os_error(), Some(1 | 13 | 10013))
}

fn announce(app: AppHandle, sock: UdpSocket, rx: Receiver<()>) {
    let mut ips: Vec<Ipv4Addr> = Vec::new();
    let mut last_sweep = Instant::now().checked_sub(SWEEP_EVERY).unwrap_or_else(Instant::now) + Duration::from_secs(5);
    let mut forced = false;
    loop {
        let state = app.state::<AppState>();
        let (nets, vpn) = networks();
        let now: Vec<Ipv4Addr> = nets.iter().map(|n| n.ip).collect();
        if now != ips {
            for ip in now.iter().filter(|ip| !ips.contains(ip)) {
                let _ = sock.join_multicast_v4(&GROUP, ip);
            }
            // Switched networks: look again soon, and let the P2P node re-check its paths.
            if !ips.is_empty() {
                last_sweep = Instant::now().checked_sub(SWEEP_EVERY).unwrap_or(last_sweep);
                crate::p2p::network_changed(&app);
            }
            ips = now;
        }

        let msgs = hellos(&app);
        let (mut ok, mut refused) = (0, 0);
        let mut send = |to: SocketAddr| {
            for m in &msgs {
                match sock.send_to(m.as_bytes(), to) {
                    Ok(_) => ok += 1,
                    Err(e) if denied(&e) => refused += 1,
                    Err(_) => {}
                }
            }
        };
        for n in &nets {
            send(SocketAddr::from((n.broadcast, port())));
        }
        for h in state.settings().lan_hosts.iter().filter_map(|h| parse_host(h)) {
            send(h);
        }
        // Not counted for `blocked`: the global address is refused on some healthy systems.
        for m in &msgs {
            let _ = sock.send_to(m.as_bytes(), (Ipv4Addr::BROADCAST, port()));
            for n in &nets {
                let _ = socket2::SockRef::from(&sock).set_multicast_if_v4(&n.ip);
                let _ = sock.send_to(m.as_bytes(), (GROUP, port()));
            }
        }
        set_status(&app, LanStatus { ips: nets.iter().map(|n| n.ip.to_string()).collect(), blocked: ok == 0 && refused > 0, vpn });

        let ui = state.frontend_ready.load(Ordering::SeqCst);
        let alone = state.peers.lock().unwrap().is_empty();
        if forced || (ui && alone && last_sweep.elapsed() >= SWEEP_EVERY) {
            last_sweep = Instant::now();
            for n in &nets {
                sweep(&sock, n, &msgs[0]);
            }
        }

        let removed = {
            let mut peers = state.peers.lock().unwrap();
            let before = peers.len();
            peers.retain(|_, e| e.seen.elapsed() < PEER_TIMEOUT);
            before != peers.len()
        };
        if removed {
            emit_peers(&app);
        }
        let pause = match (state.screen_on.load(Ordering::SeqCst), ui) {
            (false, _) => INTERVAL_SCREEN_OFF,
            (true, true) => INTERVAL,
            (true, false) => INTERVAL_BACKGROUND,
        };
        forced = match rx.recv_timeout(pause) {
            Ok(()) => {
                while rx.try_recv().is_ok() {}
                true
            }
            Err(RecvTimeoutError::Timeout) => false,
            Err(RecvTimeoutError::Disconnected) => return,
        };
    }
}

/// Hosts of the interface's subnet, at most a /24 around our own address.
fn sweep_targets(ip: Ipv4Addr, prefix: u8) -> impl Iterator<Item = Ipv4Addr> {
    let own = u32::from(ip);
    let prefix = prefix.clamp(24, 32);
    let mask = u32::MAX.checked_shl(32 - prefix as u32).unwrap_or(0);
    let (net, last) = (own & mask, own | !mask);
    (net.saturating_add(1)..last).filter(move |a| *a != own).map(Ipv4Addr::from)
}

fn sweep(sock: &UdpSocket, n: &Net, msg: &str) {
    if !is_local(n.ip) {
        return;
    }
    for (i, ip) in sweep_targets(n.ip, n.prefix).enumerate() {
        let _ = sock.send_to(msg.as_bytes(), (ip, port()));
        if i % 32 == 31 {
            std::thread::sleep(Duration::from_millis(8));
        }
    }
}

fn set_status(app: &AppHandle, new: LanStatus) {
    let state = app.state::<AppState>();
    let mut cur = state.lan_status.lock().unwrap();
    if *cur != new {
        *cur = new.clone();
        drop(cur);
        let _ = app.emit("lan_status", new);
    }
}

fn listen(app: AppHandle, sock: UdpSocket) {
    let mut replied: HashMap<IpAddr, Instant> = HashMap::new();
    let mut buf = [0u8; 1024];
    loop {
        let (n, from) = match sock.recv_from(&mut buf) {
            Ok(r) => r,
            // Windows reports "port unreachable" of an earlier send here; anything else must not spin.
            Err(e) => {
                if e.kind() != std::io::ErrorKind::ConnectionReset {
                    std::thread::sleep(Duration::from_millis(200));
                }
                continue;
            }
        };
        let IpAddr::V4(src) = from.ip().to_canonical() else { continue };
        if !is_local(src) {
            continue;
        }
        let text = String::from_utf8_lossy(&buf[..n]);
        let state = app.state::<AppState>();
        if let Some(id) = text.strip_prefix("GIGASHARE_BYE:") {
            let mut peers = state.peers.lock().unwrap();
            // Only the device itself may sign off.
            if peers.get(id.trim()).is_some_and(|e| e.peer.ip == src.to_string()) {
                peers.remove(id.trim());
                drop(peers);
                emit_peers(&app);
            }
            continue;
        }
        if let Some(rest) = text.strip_prefix("GIGASHARE_X1:") {
            let Some((id, quic)) = rest.trim().split_once('|') else { continue };
            let quic = quic.split('|').next().and_then(|p| p.parse::<u16>().ok()).filter(|p| *p != 0);
            let changed = match state.peers.lock().unwrap().get_mut(id) {
                Some(e) if e.peer.ip == src.to_string() && e.peer.quic_port != quic => {
                    e.peer.quic_port = quic;
                    true
                }
                _ => false,
            };
            if changed {
                emit_peers(&app);
            }
            continue;
        }
        let Some(peer) = parse_hello(&text, from) else { continue };
        if peer.id == state.instance_id {
            continue;
        }
        let p2p = peer.p2p_id.clone();
        let (changed, new) = merge(&mut state.peers.lock().unwrap(), peer);
        if changed {
            emit_peers(&app);
        }
        if let (true, Some(id)) = (new, p2p) {
            crate::messages::flush(&app, &id);
            crate::mesh::sync_soon(&app, &id);
            crate::profile::sync_soon(&app, &id);
        }
        // Answer directly: the other side may never see our broadcasts.
        if replied.get(&from.ip()).is_none_or(|t| t.elapsed() >= REPLY_EVERY) {
            if replied.len() > 512 {
                replied.clear();
            }
            replied.insert(from.ip(), Instant::now());
            for m in hellos(&app) {
                let _ = sock.send_to(m.as_bytes(), from);
            }
        }
    }
}

/// Stores a hello. Returns (visible change, newly seen device).
fn merge(peers: &mut HashMap<String, PeerEntry>, mut peer: Peer) -> (bool, bool) {
    let now = Instant::now();
    if let Some(e) = peers.get_mut(&peer.id) {
        peer.quic_port = e.peer.quic_port;
        e.seen = now;
        if peer.ip != e.peer.ip {
            // On Wi-Fi and Ethernet at once: stay with one address as long as it answers.
            if e.ip_seen.elapsed() < Duration::from_secs(7) {
                return (false, false);
            }
        }
        e.ip_seen = now;
        let changed = e.peer != peer;
        e.peer = peer;
        return (changed, false);
    }
    if peers.len() >= MAX_PEERS {
        return (false, false);
    }
    // The same device after a restart: replace the old entry instead of showing it twice.
    if peer.p2p_id.is_some() {
        peers.retain(|_, e| e.peer.p2p_id != peer.p2p_id);
    }
    peers.insert(peer.id.clone(), PeerEntry { peer, seen: now, ip_seen: now });
    (true, true)
}

fn parse_hello(text: &str, from: SocketAddr) -> Option<Peer> {
    let body = text.strip_prefix("GIGASHARE_V3:")?;
    let parts: Vec<&str> = body.trim().splitn(6, '|').collect();
    let (id, name, device_type, port, os, p2p) = match parts.as_slice() {
        [a, b, c, d, e] => (a, b, c, d, e, None),
        [a, b, c, d, e, f] => (a, b, c, d, e, Some(*f)),
        _ => return None,
    };
    Some(Peer {
        id: id.chars().take(64).collect(),
        name: crate::protocol::clean_text(name, 40),
        ip: from.ip().to_canonical().to_string(),
        port: port.parse().ok()?,
        device_type: device_type.chars().take(16).collect(),
        os_type: os.chars().take(16).collect(),
        p2p_id: p2p.filter(|h| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())).map(|h| h.to_lowercase()),
        quic_port: None,
    })
}

pub fn say_bye(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Ok(sock) = UdpSocket::bind(("0.0.0.0", 0)) {
        let _ = sock.set_broadcast(true);
        let msg = format!("GIGASHARE_BYE:{}", state.instance_id);
        for n in networks().0 {
            let _ = sock.send_to(msg.as_bytes(), (n.broadcast, port()));
        }
        // And directly, for everyone who only hears us that way.
        for p in peers(app) {
            let _ = sock.send_to(msg.as_bytes(), (p.ip.as_str(), port()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(s: &str) -> SocketAddr {
        s.parse().unwrap()
    }

    #[test]
    fn hello() {
        let from = addr("192.168.1.5:52525");
        let p = parse_hello("GIGASHARE_V3:abc|My PC|desktop|52526|linux", from).unwrap();
        assert_eq!((p.id.as_str(), p.name.as_str(), p.port, p.ip.as_str()), ("abc", "My PC", 52526, "192.168.1.5"));
        assert!(parse_hello("GIGASHARE_V3:abc|x|desktop|notaport|linux", from).is_none());
        let hex_id = "ab".repeat(32);
        let p = parse_hello(&format!("GIGASHARE_V3:abc|x|desktop|1|linux|{hex_id}"), from).unwrap();
        assert_eq!(p.p2p_id.as_deref(), Some(hex_id.as_str()));
        assert_eq!(parse_hello("GIGASHARE_V3:abc|x|desktop|1|linux|", from).unwrap().p2p_id, None);
        assert!(parse_hello("GIGASHARE_V2:x|desktop|1|linux", from).is_none());
    }

    #[test]
    fn sweep_covers_the_subnet_without_us() {
        let all: Vec<_> = sweep_targets(Ipv4Addr::new(192, 168, 1, 20), 24).collect();
        assert_eq!(all.len(), 253);
        assert!(!all.contains(&Ipv4Addr::new(192, 168, 1, 20)) && !all.contains(&Ipv4Addr::new(192, 168, 1, 255)));
        // Big networks are limited to our own /24, tiny ones do not underflow.
        assert_eq!(sweep_targets(Ipv4Addr::new(10, 0, 3, 4), 8).count(), 253);
        assert_eq!(sweep_targets(Ipv4Addr::new(10, 0, 3, 4), 32).count(), 0);
        assert_eq!(sweep_targets(Ipv4Addr::new(192, 168, 1, 1), 30).count(), 1);
    }

    #[test]
    fn two_addresses_do_not_flap_and_restarts_do_not_duplicate() {
        let hex_id = "ab".repeat(32);
        let hello = |id: &str, ip: &str| parse_hello(&format!("GIGASHARE_V3:{id}|PC|desktop|1|linux|{hex_id}"), addr(&format!("{ip}:52525"))).unwrap();
        let mut m = HashMap::new();
        assert_eq!(merge(&mut m, hello("a", "192.168.1.5")), (true, true));
        assert_eq!(merge(&mut m, hello("a", "192.168.1.6")), (false, false));
        assert_eq!(m["a"].peer.ip, "192.168.1.5");
        assert_eq!(merge(&mut m, hello("b", "192.168.1.5")), (true, true));
        assert_eq!(m.len(), 1);
    }

    #[test]
    fn hosts() {
        assert_eq!(parse_host(" 192.168.1.9 ").unwrap().port(), PORT);
        assert_eq!(parse_host("10.0.0.2:5000").unwrap().port(), 5000);
        assert!(parse_host("8.8.8.8").is_none());
        assert!(parse_host("nonsense").is_none());
    }
}
