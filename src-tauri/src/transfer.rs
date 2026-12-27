//! LAN entry points. Current versions talk to each other over the encrypted P2P endpoint, dialled directly
//! at the peer's LAN address. The plain TCP server only remains for versions before 1.2 and runs only when
//! they are allowed (`lan_allow_old`).

use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{BufReader, BufWriter};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;

use crate::protocol::{self, Source, Via};
use crate::state::{AppState, Peer};

const BUF: usize = 256 * 1024;

/// (Re)binds the TCP server on the configured port, or stops it.
pub fn restart_server(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Some(old) = state.lan_server.lock().unwrap().take() {
        old.abort();
    }
    *state.lan_error.lock().unwrap() = None;
    let s = state.settings();
    if !s.lan_allow_old {
        return;
    }
    let app2 = app.clone();
    let port = s.port;
    let handle = tauri::async_runtime::spawn(async move {
        let mut tries = 0;
        let listener = loop {
            match TcpListener::bind(("0.0.0.0", port)).await {
                Ok(l) => break l,
                // The previous listener may need a moment to go away.
                Err(_) if tries < 5 => {
                    tries += 1;
                    tokio::time::sleep(Duration::from_millis(400)).await;
                }
                Err(e) => {
                    let msg = format!("Cannot listen on TCP port {port}: {e}");
                    log::error!("{msg}");
                    *app2.state::<AppState>().lan_error.lock().unwrap() = Some(msg.clone());
                    let _ = app2.emit("app_error", msg);
                    return;
                }
            }
        };
        let slots = Arc::new(Semaphore::new(16));
        loop {
            let Ok((stream, addr)) = listener.accept().await else {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            };
            let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
            let _ = stream.set_nodelay(true);
            let ip = addr.ip().to_canonical().to_string();
            let peer = by_ip(&app2, &ip).map(|p| p.name).unwrap_or_default();
            let (r, w) = stream.into_split();
            let app3 = app2.clone();
            tauri::async_runtime::spawn(async move {
                let src = Source { peer, key: ip, peer_id: None, via: Via::Lan, known: false, secure: false, closed: None };
                protocol::incoming(app3, BufReader::with_capacity(BUF, r), BufWriter::with_capacity(BUF, w), src).await;
                drop(slot);
            });
        }
    });
    *state.lan_server.lock().unwrap() = Some(handle);
}

fn by_ip(app: &AppHandle, ip: &str) -> Option<Peer> {
    let state = app.state::<AppState>();
    let peers = state.peers.lock().unwrap();
    peers.values().find(|e| e.peer.ip == ip).map(|e| e.peer.clone())
}

pub fn send(app: AppHandle, instance: &str, what: Arc<protocol::Bundle>, group: Option<String>) -> Result<String, String> {
    let state = app.state::<AppState>();
    let peer = state.peers.lock().unwrap().get(instance).map(|e| e.peer.clone()).ok_or("Device went offline")?;
    if let (Some(id), Some(_)) = (&peer.p2p_id, peer.quic_port) {
        return crate::p2p::send_files(app.clone(), id.clone(), peer.name.clone(), Via::Lan, what, group);
    }
    if !state.settings().lan_allow_old {
        return Err(format!("{} runs an old version without encryption. Update it, or allow old versions in the settings.", peer.name));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let (app2, id2) = (app.clone(), id.clone());
    let fut = async move {
        let stream = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect((peer.ip.as_str(), peer.port)))
            .await
            .map_err(|_| format!("Cannot reach {} ({}:{}). Same network? Firewall?", peer.name, peer.ip, peer.port))?
            .map_err(|e| format!("Cannot connect to {}: {e}", peer.name))?;
        let _ = stream.set_nodelay(true);
        let (r, w) = stream.into_split();
        let job = protocol::Job { id: &id2, session: "", peer: &peer.name, via: Via::Lan, secure: false, proto: 3, group: group.as_deref() };
        protocol::send_started(&app2, &job, &what);
        protocol::send(&app2, BufReader::with_capacity(BUF, r), BufWriter::with_capacity(BUF, w), &job, &what)
            .await
            .map_err(|f| f.msg)
    };
    protocol::spawn_transfer(app.clone(), id.clone(), fut);
    Ok(id)
}
