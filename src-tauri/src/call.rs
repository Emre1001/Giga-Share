//! Voice and video calls between two devices.
//!
//! The webview does the media with WebRTC (Opus, echo cancellation, jitter buffer, SRTP). It is not given any
//! address of the other side: instead each app opens a small UDP relay on its own machine and tells its webview
//! that *that* is the other end. Packets are carried between the two relays over the same iroh connection that
//! everything else uses, so calls work wherever files arrive (LAN, internet, relay), need no STUN or TURN
//! server of a third party, and are encrypted twice (SRTP inside QUIC).

use iroh::endpoint::Connection;
use iroh::protocol::{AcceptError, ProtocolHandler};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::net::UdpSocket;
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::messages::{self, Kind, Message};
use crate::protocol::{clean_text, read_json, write_json};
use crate::state::AppState;

pub const ALPN: &[u8] = b"giga-share/call/1";
const RING: Duration = Duration::from_secs(45);
const MAX_PACKET: usize = 64 * 1024;

#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "t", rename_all = "lowercase")]
enum Sig {
    Invite { video: bool, name: String },
    Answer { accept: bool, busy: bool },
    /// Whatever the two webviews say to each other (session descriptions, mute).
    Signal { data: serde_json::Value },
    Bye,
}

struct Active {
    id: String,
    signals: mpsc::Sender<Sig>,
    /// Incoming and not answered yet.
    answer: Option<oneshot::Sender<bool>>,
    end: CancellationToken,
    /// What the UI needs to show it, if it starts while the call is going on.
    info: serde_json::Value,
    /// The relay, once it is open.
    relay: Option<Relay>,
}

#[derive(Default)]
pub struct Calls(Mutex<Option<Active>>);

impl Calls {
    pub fn info(&self) -> Option<serde_json::Value> {
        self.0.lock().unwrap().as_ref().map(|a| a.info.clone())
    }
}

/// Where the webview has to send to.
#[derive(Serialize, Clone)]
pub struct Relay {
    pub ip: String,
    pub port: u16,
}

#[derive(Serialize)]
pub struct Started {
    pub id: String,
    pub relay: Relay,
}

/// The address of this machine that its own webview will use.
fn own_ip() -> Ipv4Addr {
    // No packet is sent: this only asks the system which interface it would take.
    let routed = std::net::UdpSocket::bind("0.0.0.0:0").and_then(|s| {
        s.connect("192.0.2.1:9")?;
        s.local_addr()
    });
    if let Ok(SocketAddr::V4(a)) = routed {
        if !a.ip().is_unspecified() && !a.ip().is_loopback() {
            return *a.ip();
        }
    }
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .find_map(|i| match i.addr {
            if_addrs::IfAddr::V4(v) if !v.ip.is_loopback() && !v.ip.is_link_local() => Some(v.ip),
            _ => None,
        })
        .unwrap_or(Ipv4Addr::LOCALHOST)
}

async fn open_relay() -> Result<(Arc<UdpSocket>, Relay), String> {
    let ip = own_ip();
    let sock = UdpSocket::bind((ip, 0)).await.map_err(|e| format!("Cannot start the call: {e}"))?;
    let port = sock.local_addr().map_err(|e| e.to_string())?.port();
    Ok((Arc::new(sock), Relay { ip: ip.to_string(), port }))
}

/// Carries packets between our webview and the other relay until `end`.
async fn carry(sock: Arc<UdpSocket>, conn: Connection, end: CancellationToken) {
    let Ok(SocketAddr::V4(me)) = sock.local_addr() else { return };
    let webview: Arc<Mutex<Option<SocketAddr>>> = Arc::default();
    let out = {
        let (sock, conn, webview) = (sock.clone(), conn.clone(), webview.clone());
        async move {
            let mut buf = vec![0u8; MAX_PACKET];
            loop {
                let Ok((n, from)) = sock.recv_from(&mut buf).await else {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    continue;
                };
                // Only programs on this machine may talk to the relay.
                if from.ip() != IpAddr::V4(*me.ip()) {
                    continue;
                }
                *webview.lock().unwrap() = Some(from);
                let data = bytes::Bytes::copy_from_slice(&buf[..n]);
                if conn.max_datagram_size().is_some_and(|max| n <= max) {
                    let _ = conn.send_datagram(data);
                } else if let Ok(mut s) = conn.open_uni().await {
                    // Too big for a datagram: a stream of its own, so that it holds nothing else up.
                    if s.write_all(&data).await.is_ok() {
                        let _ = s.finish();
                    }
                }
            }
        }
    };
    let deliver = |data: bytes::Bytes| {
        let to = *webview.lock().unwrap();
        let sock = sock.clone();
        async move {
            if let Some(to) = to {
                let _ = sock.send_to(&data, to).await;
            }
        }
    };
    let small = async {
        while let Ok(data) = conn.read_datagram().await {
            deliver(data).await;
        }
    };
    let large = async {
        while let Ok(mut s) = conn.accept_uni().await {
            if let Ok(data) = s.read_to_end(MAX_PACKET).await {
                deliver(data.into()).await;
            }
        }
    };
    tokio::select! {
        _ = out => {}
        _ = small => {}
        _ = large => {}
        _ = end.cancelled() => {}
        _ = conn.closed() => {}
    }
}

fn emit_state(app: &AppHandle, id: &str, state: &str) {
    let _ = app.emit("call_state", serde_json::json!({ "id": id, "state": state }));
}

/// Removes the call if it still is this one.
fn clear(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    let mut cur = state.calls.0.lock().unwrap();
    if cur.as_ref().is_some_and(|a| a.id == id) {
        *cur = None;
    }
    #[cfg(target_os = "android")]
    crate::android::clear(id);
}

/// The line about the call in the conversation.
fn log_call(app: &AppHandle, peer: &str, name: &str, out: bool, seconds: u64, missed: bool) {
    let mut m = Message::new(peer, name.to_string(), out, Kind::Call, seconds.to_string());
    m.delivery = messages::Delivery::Sent;
    m.read = !missed;
    messages::store(app, m);
}

/// Speaks the signalling of an accepted call until one side ends it.
async fn talk(app: &AppHandle, id: &str, mut tx: iroh::endpoint::SendStream, mut rx: iroh::endpoint::RecvStream, mut out: mpsc::Receiver<Sig>, end: CancellationToken) {
    let (inx, mut incoming) = mpsc::channel(64);
    let reader = tokio::spawn(async move {
        while let Ok(s) = read_json::<_, Sig>(&mut rx).await {
            if inx.send(s).await.is_err() {
                break;
            }
        }
    });
    loop {
        tokio::select! {
            s = incoming.recv() => match s {
                Some(Sig::Signal { data }) => { let _ = app.emit("call_signal", serde_json::json!({ "id": id, "data": data })); }
                Some(Sig::Bye) | None => break,
                Some(_) => {}
            },
            s = out.recv() => match s {
                Some(s) => if write_json(&mut tx, &s).await.is_err() { break },
                None => break,
            },
            _ = end.cancelled() => {
                let _ = write_json(&mut tx, &Sig::Bye).await;
                let _ = tx.finish();
                tokio::time::sleep(Duration::from_millis(200)).await;
                break;
            }
        }
    }
    reader.abort();
    end.cancel();
}

fn reachable_name(app: &AppHandle, peer: &str) -> Option<String> {
    let state = app.state::<AppState>();
    state.friend(peer).map(|f| f.display_name).or_else(|| state.nearby(peer).map(|p| p.name))
}

#[tauri::command]
pub async fn call_start(app: AppHandle, peer: String, video: bool) -> Result<Started, String> {
    crate::p2p::parse_key(&peer)?;
    let name = reachable_name(&app, &peer).ok_or("Unknown friend")?;
    let (sock, relay) = open_relay().await?;
    let id = uuid::Uuid::new_v4().to_string();
    let (signals, out) = mpsc::channel(64);
    let end = CancellationToken::new();
    {
        let state = app.state::<AppState>();
        let mut cur = state.calls.0.lock().unwrap();
        if cur.is_some() {
            return Err("A call is already running".into());
        }
        *cur = Some(Active {
            id: id.clone(),
            signals,
            answer: None,
            end: end.clone(),
            info: serde_json::json!({ "id": id, "peer": peer, "name": name, "video": video, "incoming": false }),
            relay: Some(relay.clone()),
        });
    }
    let (app2, id2) = (app.clone(), id.clone());
    tauri::async_runtime::spawn(async move {
        let mut connected: Option<Instant> = None;
        let work = async {
            let conn = crate::p2p::dial(&app2, &peer, ALPN, &[], Duration::from_secs(20)).await.map_err(|_| "unreachable")?;
            let (mut tx, mut rx) = conn.open_bi().await.map_err(|_| "unreachable")?;
            let me = app2.state::<AppState>().settings().device_name;
            write_json(&mut tx, &Sig::Invite { video, name: me }).await.map_err(|_| "unreachable")?;
            emit_state(&app2, &id2, "ringing");
            let answer = tokio::select! {
                a = tokio::time::timeout(RING + Duration::from_secs(5), read_json::<_, Sig>(&mut rx)) => a,
                _ = end.cancelled() => {
                    conn.close(0u32.into(), b"cancelled");
                    return Err("ended");
                }
            };
            match answer {
                Ok(Ok(Sig::Answer { accept: true, .. })) => {}
                Ok(Ok(Sig::Answer { busy: true, .. })) => return Err("busy"),
                _ => return Err("declined"),
            }
            connected = Some(Instant::now());
            emit_state(&app2, &id2, "accepted");
            let carrying = tokio::spawn(carry(sock, conn.clone(), end.clone()));
            talk(&app2, &id2, tx, rx, out, end.clone()).await;
            carrying.abort();
            conn.close(0u32.into(), b"bye");
            Ok::<_, &str>(())
        };
        let res = work.await;
        clear(&app2, &id2);
        emit_state(&app2, &id2, res.err().unwrap_or("ended"));
        log_call(&app2, &peer, &name, true, connected.map_or(0, |t| t.elapsed().as_secs().max(1)), false);
    });
    Ok(Started { id, relay })
}

/// Answers the ringing call. The relay for our webview comes back.
#[tauri::command]
pub async fn call_accept(app: AppHandle, id: String) -> Result<Relay, String> {
    let (sock, relay) = open_relay().await?;
    let answer = {
        let state = app.state::<AppState>();
        let mut cur = state.calls.0.lock().unwrap();
        let a = cur.as_mut().filter(|a| a.id == id).ok_or("The call is over")?;
        a.relay = Some(relay.clone());
        a.answer.take().ok_or("The call is over")?
    };
    // The socket travels to the task that owns the connection.
    PENDING_SOCKET.lock().unwrap().replace((id, sock));
    let _ = answer.send(true);
    Ok(relay)
}

static PENDING_SOCKET: Mutex<Option<(String, Arc<UdpSocket>)>> = Mutex::new(None);

#[tauri::command]
pub async fn call_signal(app: AppHandle, id: String, data: serde_json::Value) -> Result<(), String> {
    if data.to_string().len() > 256 * 1024 {
        return Err("Too large".into());
    }
    let tx = app.state::<AppState>().calls.0.lock().unwrap().as_ref().filter(|a| a.id == id).map(|a| a.signals.clone());
    tx.ok_or("The call is over")?.send(Sig::Signal { data }).await.map_err(|_| "The call is over".to_string())
}

/// Hangs up, or declines a ringing call.
#[tauri::command]
pub fn call_end(app: AppHandle, id: String) {
    end_call(&app, &id);
}

pub fn end_call(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    let mut cur = state.calls.0.lock().unwrap();
    let Some(a) = cur.as_mut().filter(|a| a.id == id) else { return };
    match a.answer.take() {
        Some(answer) => {
            let _ = answer.send(false);
        }
        None => a.end.cancel(),
    }
}

#[derive(Debug, Clone)]
pub struct Handler {
    pub app: AppHandle,
}

impl ProtocolHandler for Handler {
    async fn accept(&self, conn: Connection) -> Result<(), AcceptError> {
        let app = &self.app;
        let remote = hex::encode(conn.remote_id().as_bytes());
        let state = app.state::<AppState>();
        // Only friends and devices on this network may ring.
        let Some(name) = reachable_name(app, &remote) else {
            conn.close(403u32.into(), b"not a friend");
            return Ok(());
        };
        if !state.allow(&format!("call:{remote}"), 6, Duration::from_secs(60)) {
            conn.close(429u32.into(), b"slow down");
            return Ok(());
        }
        let Ok(opened) = tokio::time::timeout(Duration::from_secs(15), conn.accept_bi()).await else { return Ok(()) };
        let (mut tx, mut rx) = opened?;
        let Ok(Ok(Sig::Invite { video, name: theirs })) = tokio::time::timeout(Duration::from_secs(15), read_json::<_, Sig>(&mut rx)).await else { return Ok(()) };
        let name = if name.is_empty() { clean_text(&theirs, 40) } else { name };
        let id = uuid::Uuid::new_v4().to_string();
        let (signals, out) = mpsc::channel(64);
        let (answer, answered) = oneshot::channel();
        let end = CancellationToken::new();
        let info = serde_json::json!({ "id": id, "peer": remote, "name": name, "video": video, "incoming": true });
        let free = {
            let mut cur = state.calls.0.lock().unwrap();
            let free = cur.is_none();
            if free {
                *cur = Some(Active { id: id.clone(), signals, answer: Some(answer), end: end.clone(), info: info.clone(), relay: None });
            }
            free
        };
        if !free {
            let _ = write_json(&mut tx, &Sig::Answer { accept: false, busy: true }).await;
            let _ = tx.finish();
            let _ = tokio::time::timeout(Duration::from_secs(3), conn.closed()).await;
            log_call(app, &remote, &name, false, 0, true);
            return Ok(());
        }
        let _ = app.emit("call_incoming", info);
        crate::desktop::on_call(app, &id, &name, video);
        let accepted = tokio::select! {
            a = tokio::time::timeout(RING, answered) => a.ok().and_then(Result::ok),
            _ = conn.closed() => None,
        };
        if accepted != Some(true) {
            clear(app, &id);
            emit_state(app, &id, "ended");
            let _ = write_json(&mut tx, &Sig::Answer { accept: false, busy: false }).await;
            let _ = tx.finish();
            let _ = tokio::time::timeout(Duration::from_secs(3), conn.closed()).await;
            // Declining is a choice; not answering is a missed call.
            log_call(app, &remote, &name, false, 0, accepted.is_none());
            return Ok(());
        }
        let sock = PENDING_SOCKET.lock().unwrap().take().filter(|(i, _)| *i == id).map(|(_, s)| s);
        let began = Instant::now();
        if let Some(sock) = sock {
            if write_json(&mut tx, &Sig::Answer { accept: true, busy: false }).await.is_ok() {
                let carrying = tokio::spawn(carry(sock, conn.clone(), end.clone()));
                talk(app, &id, tx, rx, out, end).await;
                carrying.abort();
            }
        }
        conn.close(0u32.into(), b"bye");
        clear(app, &id);
        emit_state(app, &id, "ended");
        log_call(app, &remote, &name, false, began.elapsed().as_secs().max(1), false);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signals_have_stable_names() {
        let s = serde_json::to_string(&Sig::Answer { accept: true, busy: false }).unwrap();
        assert_eq!(s, r#"{"t":"answer","accept":true,"busy":false}"#);
        assert!(!own_ip().is_unspecified());
    }
}
