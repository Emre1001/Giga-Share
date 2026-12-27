//! The encrypted endpoint (iroh, QUIC with TLS 1.3) used for everything between two devices: files, messages,
//! friend requests and presence, on the LAN as well as over the internet.
//! One endpoint per app, created once; its secret key is the device identity.

use iroh::endpoint::{presets, ConnectOptions, Connection, ConnectionError, QuicTransportConfig, VarInt};
use iroh::protocol::{AcceptError, ProtocolHandler, Router};
use iroh::{Endpoint, EndpointAddr, PublicKey, SecretKey, Watcher};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{BufReader, BufWriter};

use crate::friends::{encode_code, Friend, Link as FriendLink};
use crate::protocol::{self, clean_text, Bundle, Source, Via};
use crate::state::AppState;

pub(crate) const ALPN: &[u8] = b"giga-share/4";
/// Versions before 1.2.
pub(crate) const ALPN_OLD: &[u8] = b"giga-share/3";
const FRIEND_ALPN: &[u8] = b"giga-share/friend/1";
const PING_ALPN: &[u8] = b"giga-share/ping/2";
const PING_ALPN_OLD: &[u8] = b"giga-share/ping/1";
const BUF: usize = 256 * 1024;

/// A connection as the transfer code sees it.
pub(crate) struct Conn(pub Connection);

impl protocol::Link for Conn {
    fn closed(&self) -> bool {
        matches!(self.0.close_reason(), Some(ConnectionError::ApplicationClosed(_)))
    }
    fn route(&self) -> Option<&'static str> {
        route(&self.0).map(|r| r.0)
    }
}

/// "direct" or "relay" and the round-trip time of the path in use.
pub(crate) fn route(conn: &Connection) -> Option<(&'static str, u64)> {
    let paths = conn.paths();
    let p = paths.iter().find(|p| p.is_selected())?;
    Some((if p.is_relay() { "relay" } else { "direct" }, p.rtt().as_millis() as u64))
}

#[derive(Debug, Clone)]
struct Handler {
    app: AppHandle,
}

impl ProtocolHandler for Handler {
    async fn accept(&self, conn: Connection) -> Result<(), AcceptError> {
        let remote = hex::encode(conn.remote_id().as_bytes());
        let state = self.app.state::<AppState>();
        let friend = state.friend(&remote).map(|f| f.display_name);
        let nearby = state.nearby(&remote);
        if friend.is_none() && nearby.is_none() && !state.mesh.knows(&remote) && state.settings().friends_only {
            log::info!("refused a stranger: {}…", &remote[..8]);
            conn.close(403u32.into(), b"not a friend");
            return Ok(());
        }
        if !state.allow(&format!("xfer:{remote}"), 20, Duration::from_secs(60)) {
            conn.close(429u32.into(), b"slow down");
            return Ok(());
        }
        let Ok(opened) = tokio::time::timeout(Duration::from_secs(20), conn.accept_bi()).await else { return Ok(()) };
        let (send, recv) = opened?;
        let src = Source {
            known: friend.is_some(),
            peer: friend.or(nearby.as_ref().map(|p| p.name.clone())).or_else(|| state.mesh.member_name(&remote)).unwrap_or_default(),
            key: remote.clone(),
            peer_id: Some(remote),
            via: if nearby.is_some() { Via::Lan } else { Via::Online },
            secure: true,
            closed: Some(Arc::new(Conn(conn.clone()))),
        };
        let ok = protocol::incoming(self.app.clone(), BufReader::with_capacity(BUF, recv), BufWriter::with_capacity(BUF, send), src).await;
        if ok {
            // Give the sender time to read our final byte before the connection drops.
            let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
        }
        conn.close(1u32.into(), b"ended");
        Ok(())
    }
}

fn load_or_create_key(app: &AppHandle) -> Result<SecretKey, String> {
    let path = app.state::<AppState>().config_dir.join("p2p.key");
    match std::fs::read(&path) {
        Ok(bytes) => {
            if let Ok(arr) = <[u8; 32]>::try_from(bytes.as_slice()) {
                return Ok(SecretKey::from_bytes(&arr));
            }
            log::error!("p2p.key is damaged, creating a new identity");
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        // Locked or unreadable for a moment: never replace the identity because of that.
        Err(e) => return Err(format!("Cannot read P2P key: {e}")),
    }
    let key = SecretKey::generate();
    crate::state::write_private(&path, &key.to_bytes()).map_err(|e| format!("Cannot save P2P key: {e}"))?;
    Ok(key)
}

/// Bigger windows than the default: fast connections with some latency are not held back by them.
fn transport() -> QuicTransportConfig {
    QuicTransportConfig::builder()
        .stream_receive_window(VarInt::from_u32(16 << 20))
        .receive_window(VarInt::from_u32(24 << 20))
        .send_window(24 << 20)
        .build()
}

async fn bind(app: &AppHandle) -> Result<Router, String> {
    let ep = Endpoint::builder(presets::N0)
        .secret_key(load_or_create_key(app)?)
        .crypto_provider(crate::secure::provider())
        .transport_config(transport())
        .bind()
        .await
        .map_err(|e| format!("P2P start failed: {e}"))?;
    let files = Handler { app: app.clone() };
    // Order matters: of what both sides speak, the first one here wins.
    Ok(Router::builder(ep)
        .accept(crate::swarm::ALPN, crate::swarm::Handler { app: app.clone() })
        .accept(ALPN, files.clone())
        .accept(ALPN_OLD, files)
        .accept(crate::mesh::ALPN, crate::mesh::Handler { app: app.clone() })
        .accept(crate::messages::ALPN, crate::messages::Handler { app: app.clone() })
        .accept(crate::call::ALPN, crate::call::Handler { app: app.clone() })
        .accept(crate::profile::ALPN, crate::profile::Handler { app: app.clone() })
        .accept(FRIEND_ALPN, FriendHandler { app: app.clone() })
        .accept(PING_ALPN, PingHandler)
        .accept(PING_ALPN_OLD, PingHandlerOld)
        .spawn())
}

pub async fn start(app: AppHandle) {
    let state = app.state::<AppState>();
    let mut wait = 2;
    let ep = loop {
        match bind(&app).await {
            Ok(router) => {
                let ep = router.endpoint().clone();
                let _ = state.router.set(router);
                *state.p2p_error.lock().unwrap() = None;
                break ep;
            }
            Err(e) => {
                log::error!("{e}");
                *state.p2p_error.lock().unwrap() = Some(e);
                let _ = app.emit("p2p_status", status(&app));
                tokio::time::sleep(Duration::from_secs(wait)).await;
                wait = (wait * 2).min(60);
            }
        }
    };
    // Nearby devices learn our id and port right away.
    crate::discovery::scan_now(&app);
    let _ = app.emit("p2p_status", status(&app));
    tauri::async_runtime::spawn(upkeep(app.clone()));

    let mut relays = ep.home_relay_status();
    loop {
        let online = relays.get().iter().any(|r| r.is_connected());
        if state.p2p_online.swap(online, Ordering::SeqCst) != online {
            let _ = app.emit("p2p_status", status(&app));
        }
        if relays.updated().await.is_err() {
            return;
        }
    }
}

/// Tells the node that Wi-Fi / mobile data changed (Android does not let it see that by itself).
pub fn network_changed(app: &AppHandle) {
    if let Ok(ep) = endpoint(app) {
        tauri::async_runtime::spawn(async move { ep.network_change().await });
    }
}

/// Delivers what is waiting: queued messages and friend requests nobody has answered yet.
async fn upkeep(app: AppHandle) {
    loop {
        tokio::time::sleep(Duration::from_secs(60)).await;
        let mut ids = crate::messages::queued_peers(&app);
        ids.extend(crate::mesh::waiting_members(&app));
        ids.extend(app.state::<AppState>().friends.lock().unwrap().iter().filter(|f| f.link == FriendLink::Pending).map(|f| f.id.clone()));
        for id in ids {
            tauri::async_runtime::spawn(probe(app.clone(), id));
        }
    }
}

#[derive(serde::Serialize, Clone)]
pub struct P2pStatus {
    pub friend_code: Option<String>,
    pub error: Option<String>,
    /// Reachable from the internet.
    pub online: bool,
}

pub fn status(app: &AppHandle) -> P2pStatus {
    let state = app.state::<AppState>();
    let friend_code = state.router.get().map(|r| encode_code(&hex::encode(r.endpoint().id().as_bytes())));
    let error = state.p2p_error.lock().unwrap().clone();
    P2pStatus { friend_code, error, online: state.p2p_online.load(Ordering::SeqCst) }
}

/// Connects to a device: straight to its LAN address when it is nearby, otherwise over the internet.
pub async fn dial(app: &AppHandle, id_hex: &str, alpn: &[u8], older: &[&[u8]], timeout: Duration) -> Result<Connection, String> {
    let ep = endpoint(app)?;
    let mut addr = EndpointAddr::from(parse_key(id_hex)?);
    if let Some(p) = app.state::<AppState>().nearby(id_hex) {
        if let (Ok(ip), Some(port)) = (p.ip.parse::<std::net::IpAddr>(), p.quic_port) {
            addr = addr.with_ip_addr((ip, port).into());
        }
    }
    let opts = ConnectOptions::new().with_additional_alpns(older.iter().map(|a| a.to_vec()).collect());
    let connect = async { ep.connect_with_opts(addr, alpn, opts).await.map_err(|e| e.to_string())?.await.map_err(|e| e.to_string()) };
    tokio::time::timeout(timeout, connect).await.map_err(|_| "not reachable".to_string())?
}

/// Sends files to a friend or nearby device, reconnecting and resuming when the network drops.
pub fn send_files(app: AppHandle, id_hex: String, peer: String, via: Via, what: Arc<Bundle>, group: Option<String>) -> Result<String, String> {
    endpoint(&app)?;
    let id = uuid::Uuid::new_v4().to_string();
    let (app2, id2) = (app.clone(), id.clone());
    let fut = async move {
        let session = uuid::Uuid::new_v4().simple().to_string();
        let job = protocol::Job { id: &id2, session: &session, peer: &peer, via, secure: true, proto: 4, group: group.as_deref() };
        protocol::send_started(&app2, &job, &what);
        deliver(&app2, &id_hex, job, &what, None).await
    };
    protocol::spawn_transfer(app, id.clone(), fut);
    Ok(id)
}

/// The classic one-to-one send, also for receivers that are too old to take part in a group send.
/// `first`: a connection that already stands.
pub(crate) async fn deliver(app: &AppHandle, id_hex: &str, mut job: protocol::Job<'_>, what: &Bundle, mut first: Option<Connection>) -> Result<protocol::Outcome, String> {
    let peer = job.peer;
    let mut failures = 0u32;
    loop {
        let dialled = match first.take() {
            Some(c) => Ok(c),
            None => dial(app, id_hex, ALPN, &[ALPN_OLD], Duration::from_secs(25)).await,
        };
        let err = match dialled {
            Err(_) if failures == 0 => return Err(format!("{peer} is not reachable. Is Giga-Share open there?")),
            Err(e) => e,
            Ok(conn) => {
                job.proto = if conn.alpn() == ALPN { 4 } else { 3 };
                let link = Conn(conn.clone());
                let began = std::time::Instant::now();
                let res = match conn.open_bi().await {
                    Ok((send, recv)) => {
                        let (r, w) = (BufReader::with_capacity(BUF, recv), BufWriter::with_capacity(BUF, send));
                        protocol::send_linked(app, r, w, &job, what, Some(&link)).await
                    }
                    Err(e) => Err(protocol::Fail { msg: e.to_string(), retry: true }),
                };
                let reason = conn.close_reason();
                match res {
                    Ok(o) => {
                        conn.close(0u32.into(), b"done");
                        return Ok(o);
                    }
                    Err(f) => {
                        if let Some(ConnectionError::ApplicationClosed(c)) = &reason {
                            return Err(closed_by(peer, c.error_code.into_inner()));
                        }
                        if !f.retry || job.proto < 4 {
                            return Err(f.msg);
                        }
                        // It worked for a while: count from the start again.
                        if began.elapsed() > Duration::from_secs(30) {
                            failures = 0;
                        }
                        f.msg
                    }
                }
            }
        };
        failures += 1;
        if failures > 8 {
            return Err(err);
        }
        log::warn!("transfer to {}… interrupted ({err}), attempt {failures}", &id_hex[..8]);
        protocol::reconnecting(app, job.id);
        tokio::time::sleep(Duration::from_secs((1 << failures.min(4)).min(12))).await;
    }
}

/// The other side closed the connection on purpose.
pub(crate) fn closed_by(peer: &str, code: u64) -> String {
    match code {
        403 => format!("{peer} only accepts friends. Send a friend request first."),
        _ => format!("{peer} stopped the transfer"),
    }
}

/// Friend or nearby device → where a send would go.
pub fn target_of(app: &AppHandle, friend_id: &str) -> Result<(String, String, Via), String> {
    let state = app.state::<AppState>();
    let f = state.friend(friend_id).ok_or("Unknown friend")?;
    let via = if state.nearby(friend_id).is_some() { Via::Lan } else { Via::Online };
    Ok((f.id, f.display_name, via))
}

// ── Friend requests ─────────────────────────────────────────────────────────
// Requester opens a bi-stream, sends {name}; the other side asks its user and
// answers {accepted, name}. Both sides then store each other, so pairing is mutual.

#[derive(serde::Serialize, serde::Deserialize)]
struct FriendHello {
    name: String,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct FriendAnswer {
    accepted: bool,
    name: String,
}

#[derive(serde::Serialize, Clone)]
struct FriendRequestEvent<'a> {
    id: &'a str,
    from: &'a str,
    name: &'a str,
}

#[derive(Debug, Clone)]
struct FriendHandler {
    app: AppHandle,
}

impl ProtocolHandler for FriendHandler {
    async fn accept(&self, conn: Connection) -> Result<(), AcceptError> {
        let remote = hex::encode(conn.remote_id().as_bytes());
        let (mut send, mut recv) = conn.accept_bi().await?;
        let Ok(Ok(bytes)) = tokio::time::timeout(Duration::from_secs(10), recv.read_to_end(4096)).await else {
            return Ok(());
        };
        let Ok(hello) = serde_json::from_slice::<FriendHello>(&bytes) else { return Ok(()) };
        let name = Some(clean_text(&hello.name, 40)).filter(|n| !n.is_empty()).unwrap_or_else(|| encode_code(&remote)[..14].to_string());
        let app = &self.app;
        let state = app.state::<AppState>();
        let accepted = if state.friend(&remote).is_some() {
            // We asked them earlier; now they asked us. That is a yes.
            set_link(app, &remote, FriendLink::Ok);
            true
        } else if !state.allow(&format!("friend:{remote}"), 2, Duration::from_secs(600)) || !state.allow("friend", 10, Duration::from_secs(600)) {
            false
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            let (tx, rx) = tokio::sync::oneshot::channel();
            state.pending.lock().unwrap().insert(id.clone(), tx);
            let ev = FriendRequestEvent { id: &id, from: &remote, name: &name };
            crate::desktop::on_friend_request(app, &id, serde_json::to_value(&ev).unwrap_or_default(), &name);
            let _ = app.emit("friend_request", ev);
            let ok = tokio::select! {
                r = tokio::time::timeout(Duration::from_secs(120), rx) => matches!(r, Ok(Ok(true))),
                _ = conn.closed() => false,
            };
            state.pending.lock().unwrap().remove(&id);
            crate::desktop::friend_request_closed(app, &id);
            let _ = app.emit("friend_request_closed", &id);
            if ok {
                let _ = upsert_friend(app, &remote, &name, false, FriendLink::Ok);
            }
            ok
        };
        let me = state.settings().device_name;
        let answer = serde_json::to_vec(&FriendAnswer { accepted, name: me }).unwrap_or_default();
        let _ = send.write_all(&answer).await;
        let _ = send.finish();
        let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
        Ok(())
    }
}

/// Adds a friend, or (with `rename`) updates the name of an existing one. Emits `friends_changed`.
pub fn upsert_friend(app: &AppHandle, id: &str, name: &str, rename: bool, link: FriendLink) -> Result<Friend, String> {
    let state = app.state::<AppState>();
    let mut list = state.friends.lock().unwrap();
    let name = Some(clean_text(name, 40)).filter(|n| !n.is_empty()).unwrap_or_else(|| format!("Friend {}", &id[..4].to_uppercase()));
    let friend = match list.iter_mut().find(|f| f.id == id) {
        Some(f) => {
            if rename {
                f.display_name = name;
            }
            f.link = link;
            f.clone()
        }
        None => {
            let f = Friend { id: id.to_string(), display_name: name, added_at: crate::state::now_ms() / 1000, link, close: false, real_name: None, avatar: None, photo: None, os: None, kind: None };
            list.push(f.clone());
            f
        }
    };
    state.save_friends(&list)?;
    let _ = app.emit("friends_changed", list.clone());
    Ok(friend)
}

fn set_link(app: &AppHandle, id: &str, link: FriendLink) {
    let state = app.state::<AppState>();
    let mut list = state.friends.lock().unwrap();
    if let Some(f) = list.iter_mut().find(|f| f.id == id && f.link != link) {
        f.link = link;
        let _ = state.save_friends(&list);
        let _ = app.emit("friends_changed", list.clone());
    }
}

pub(crate) fn endpoint(app: &AppHandle) -> Result<Endpoint, String> {
    app.state::<AppState>()
        .router
        .get()
        .map(|r| r.endpoint().clone())
        .ok_or_else(|| "The secure connection is still starting. Try again in a moment.".to_string())
}

pub fn parse_key(id_hex: &str) -> Result<PublicKey, String> {
    let bytes: [u8; 32] = hex::decode(id_hex).ok().and_then(|b| b.try_into().ok()).ok_or("Invalid friend id")?;
    PublicKey::from_bytes(&bytes).map_err(|_| "Invalid friend id".to_string())
}

/// Asks `id_hex` to become friends. Returns their answer and their device name.
async fn request_friend(app: &AppHandle, id_hex: &str) -> Result<(bool, String), String> {
    let conn = dial(app, id_hex, FRIEND_ALPN, &[], Duration::from_secs(20)).await?;
    let (mut send, mut recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
    let me = app.state::<AppState>().settings().device_name;
    send.write_all(&serde_json::to_vec(&FriendHello { name: me }).unwrap_or_default()).await.map_err(|e| e.to_string())?;
    send.finish().map_err(|e| e.to_string())?;
    let bytes = tokio::time::timeout(Duration::from_secs(130), recv.read_to_end(4096))
        .await
        .map_err(|_| "No answer".to_string())?
        .map_err(|e| e.to_string())?;
    conn.close(0u32.into(), b"bye");
    let ans: FriendAnswer = serde_json::from_slice(&bytes).map_err(|_| "Bad answer".to_string())?;
    Ok((ans.accepted, clean_text(&ans.name, 40)))
}

/// Sends the friend request and reports the answer to the UI. Unreachable friends stay "pending" and are asked
/// again as soon as they come online.
pub async fn ask_friend(app: AppHandle, id: String, take_name: bool) {
    if !app.state::<AppState>().asking.lock().unwrap().insert(id.clone()) {
        return;
    }
    let res = request_friend(&app, &id).await;
    app.state::<AppState>().asking.lock().unwrap().remove(&id);
    // Removed in the meantime: do not bring them back.
    if app.state::<AppState>().friend(&id).is_none() {
        return;
    }
    let ev = match res {
        Ok((accepted, name)) => {
            if accepted {
                let _ = upsert_friend(&app, &id, &name, take_name && !name.is_empty(), FriendLink::Ok);
            } else {
                set_link(&app, &id, FriendLink::Declined);
            }
            serde_json::json!({ "id": id, "accepted": accepted, "name": name })
        }
        Err(e) => serde_json::json!({ "id": id, "accepted": false, "error": e }),
    };
    let _ = app.emit("friend_answer", ev);
}

// ── Presence ────────────────────────────────────────────────────────────────

/// Keeps the connection open for a moment so the other side can see which path it takes.
#[derive(Debug, Clone)]
struct PingHandler;

impl ProtocolHandler for PingHandler {
    async fn accept(&self, conn: Connection) -> Result<(), AcceptError> {
        let _ = tokio::time::timeout(Duration::from_secs(8), conn.closed()).await;
        Ok(())
    }
}

#[derive(Debug, Clone)]
struct PingHandlerOld;

impl ProtocolHandler for PingHandlerOld {
    async fn accept(&self, conn: Connection) -> Result<(), AcceptError> {
        // Reaching us is the whole answer.
        conn.close(0u32.into(), b"pong");
        Ok(())
    }
}

#[derive(serde::Serialize, Clone)]
struct PresenceEvent {
    id: String,
    online: bool,
    route: Option<&'static str>,
    rtt: Option<u64>,
}

async fn probe(app: AppHandle, id: String) {
    let res = dial(&app, &id, PING_ALPN, &[PING_ALPN_OLD], Duration::from_secs(12)).await;
    let mut ev = PresenceEvent { id: id.clone(), online: res.is_ok(), route: None, rtt: None };
    if let Ok(conn) = res {
        if conn.alpn() == PING_ALPN {
            // The first packets often take the relay; a direct path usually follows within a second.
            for _ in 0..6 {
                tokio::time::sleep(Duration::from_millis(250)).await;
                if let Some((r, ms)) = route(&conn) {
                    (ev.route, ev.rtt) = (Some(r), Some(ms));
                    if r == "direct" {
                        break;
                    }
                }
            }
        }
        conn.close(0u32.into(), b"bye");
    }
    let online = ev.online;
    let _ = app.emit("presence", ev);
    if online {
        crate::messages::flush(&app, &id);
        crate::mesh::sync_soon(&app, &id);
        crate::profile::sync_soon(&app, &id);
        if app.state::<AppState>().friend(&id).is_some_and(|f| f.link == FriendLink::Pending) {
            ask_friend(app, id, false).await;
        }
    }
}

/// Probes every friend in parallel; emits one `presence` event per friend.
pub fn check_presence(app: AppHandle) {
    let ids: Vec<String> = app.state::<AppState>().friends.lock().unwrap().iter().map(|f| f.id.clone()).collect();
    for id in ids {
        tauri::async_runtime::spawn(probe(app.clone(), id));
    }
}
