//! Friends show each other their profile picture and the name they call themselves.
//!
//! One bi-stream of length-prefixed JSON: each side says which picture it has and which of the other's it
//! already holds, and sends its own only if that one is missing. Friends only, and encrypted like
//! everything else.

use base64::Engine;
use iroh::endpoint::Connection;
use iroh::protocol::{AcceptError, ProtocolHandler};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

use crate::friends::{Friend, Link};
use crate::protocol::{clean_text, read_json, write_json};
use crate::state::AppState;

pub const ALPN: &[u8] = b"giga-share/profile/1";
pub const MAX_PICTURE: usize = 128 * 1024;
const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

#[derive(Serialize, Deserialize, Default)]
struct Card {
    name: String,
    #[serde(default)]
    os: String,
    #[serde(default)]
    kind: String,
    /// Hash of the sender's picture, if it has one.
    #[serde(default)]
    avatar: Option<String>,
    /// Hash of the receiver's picture that the sender holds.
    #[serde(default)]
    have: Option<String>,
    /// The sender's picture, if the receiver does not have it.
    #[serde(default)]
    data: Option<String>,
}

fn friend(app: &AppHandle, id: &str) -> Option<Friend> {
    app.state::<AppState>().friend(id).filter(|f| f.link != Link::Declined)
}

fn mine(app: &AppHandle, theirs: &Friend) -> Card {
    let state = app.state::<AppState>();
    let s = state.settings();
    let kind = crate::state::device_type(state.tv.load(std::sync::atomic::Ordering::SeqCst));
    Card { name: s.device_name, os: crate::state::os_type().into(), kind: kind.into(), avatar: s.avatar, have: theirs.avatar.clone(), data: None }
}

fn picture(app: &AppHandle, hash: Option<&str>) -> Option<String> {
    let state = app.state::<AppState>();
    let bytes = state.vault.read(&crate::messages::media_path(&state, hash?)?)?;
    Some(B64.encode(bytes))
}

/// Keeps what a friend sent: their name, and their picture once its bytes match the hash they named.
fn take(app: &AppHandle, id: &str, card: &Card) {
    let state = app.state::<AppState>();
    let name = Some(clean_text(&card.name, 40)).filter(|n| !n.is_empty());
    let stored = card.data.as_ref().and_then(|d| B64.decode(d).ok()).and_then(|bytes| {
        let right = bytes.len() <= MAX_PICTURE && crate::commands::image_type(&bytes).is_some();
        let hash = blake3::hash(&bytes).to_hex().to_string();
        (right && card.avatar.as_ref() == Some(&hash)).then(|| crate::messages::save_media(&state, &bytes).ok()).flatten()
    });
    let mut list = state.friends.lock().unwrap();
    let Some(f) = list.iter_mut().find(|f| f.id == id) else { return };
    let before = (f.real_name.clone(), f.avatar.clone(), f.os.clone(), f.kind.clone());
    // Only the known words are kept.
    if ["windows", "macos", "linux", "android", "ios"].contains(&card.os.as_str()) {
        f.os = Some(card.os.clone());
    }
    if ["mobile", "desktop", "tv"].contains(&card.kind.as_str()) {
        f.kind = Some(card.kind.clone());
    }
    f.real_name = name.or(f.real_name.take());
    f.avatar = match &card.avatar {
        None => None,
        Some(hash) if stored.as_ref() == Some(hash) || f.avatar.as_ref() == Some(hash) => Some(hash.clone()),
        Some(_) => f.avatar.take(),
    };
    if before != (f.real_name.clone(), f.avatar.clone(), f.os.clone(), f.kind.clone()) {
        if let Err(e) = state.save_friends(&list) {
            log::warn!("friends.json: {e}");
        }
        let _ = app.emit("friends_changed", list.clone());
    }
}

/// Exchanges cards with a friend, at most every ten minutes unless ours changed.
pub fn sync_soon(app: &AppHandle, peer: &str) {
    let state = app.state::<AppState>();
    let Some(f) = friend(app, peer) else { return };
    let s = state.settings();
    let key = format!("profile:{peer}:{}:{}", s.device_name, s.avatar.unwrap_or_default());
    if state.router.get().is_none() || !state.allow(&key, 1, Duration::from_secs(600)) {
        return;
    }
    let (app, peer) = (app.clone(), f.id);
    tauri::async_runtime::spawn(async move {
        if let Ok(Err(e)) = tokio::time::timeout(Duration::from_secs(30), meet(&app, &peer)).await {
            log::debug!("profile of {}…: {e}", &peer[..peer.len().min(8)]);
        }
    });
}

pub fn sync_all(app: &AppHandle) {
    let ids: Vec<String> = app.state::<AppState>().friends.lock().unwrap().iter().map(|f| f.id.clone()).collect();
    for id in ids {
        sync_soon(app, &id);
    }
}

async fn meet(app: &AppHandle, peer: &str) -> Result<(), String> {
    let e = |e: crate::protocol::Fail| e.msg;
    let conn = crate::p2p::dial(app, peer, ALPN, &[], Duration::from_secs(12)).await?;
    let f = friend(app, peer).ok_or("not a friend")?;
    let (mut tx, mut rx) = conn.open_bi().await.map_err(|e| e.to_string())?;
    write_json(&mut tx, &mine(app, &f)).await.map_err(e)?;
    let theirs: Card = read_json(&mut rx).await.map_err(e)?;
    take(app, peer, &theirs);
    let s = app.state::<AppState>().settings();
    let data = (theirs.have != s.avatar).then(|| picture(app, s.avatar.as_deref())).flatten();
    write_json(&mut tx, &Card { data, ..mine(app, &f) }).await.map_err(e)?;
    let _ = tx.finish();
    // The other side closes once it has read everything.
    let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
    Ok(())
}

#[derive(Debug, Clone)]
pub struct Handler {
    pub app: AppHandle,
}

impl ProtocolHandler for Handler {
    async fn accept(&self, conn: Connection) -> Result<(), AcceptError> {
        let app = &self.app;
        let remote = hex::encode(conn.remote_id().as_bytes());
        let Some(f) = friend(app, &remote) else {
            conn.close(403u32.into(), b"not a friend");
            return Ok(());
        };
        if !app.state::<AppState>().allow(&format!("card:{remote}"), 12, Duration::from_secs(60)) {
            conn.close(429u32.into(), b"slow down");
            return Ok(());
        }
        let work = async {
            let e = |e: crate::protocol::Fail| e.msg;
            let (mut tx, mut rx) = conn.accept_bi().await.map_err(|e| e.to_string())?;
            let theirs: Card = read_json(&mut rx).await.map_err(e)?;
            let s = app.state::<AppState>().settings();
            let data = (theirs.have != s.avatar).then(|| picture(app, s.avatar.as_deref())).flatten();
            write_json(&mut tx, &Card { data, ..mine(app, &f) }).await.map_err(e)?;
            let last: Card = read_json(&mut rx).await.map_err(e)?;
            take(app, &remote, &last);
            Ok::<_, String>(())
        };
        let _ = tokio::time::timeout(Duration::from_secs(30), work).await;
        conn.close(0u32.into(), b"done");
        Ok(())
    }
}
