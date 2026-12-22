//! Text messages between friends and nearby devices, over the same encrypted P2P endpoint as files.
//! One bi-stream per message: JSON `Wire` →, ← u8 (1 stored, 0 refused).
//! Messages to someone who is offline stay queued and go out as soon as they are reachable.

use iroh::endpoint::Connection;
use iroh::protocol::{AcceptError, ProtocolHandler};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use crate::protocol::clean_text;
use crate::state::{now_ms, write_json, AppState};

pub const ALPN: &[u8] = b"giga-share/msg/1";
const MAX_TEXT: usize = 16 * 1024;
const MAX_STORED: usize = 3000;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Delivery {
    Queued,
    Sent,
    /// The other side does not accept messages from us.
    Refused,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Message {
    pub id: String,
    /// P2P id of the other side.
    pub peer: String,
    /// Their name when the message was written, for people who are not friends.
    pub name: String,
    pub out: bool,
    pub text: String,
    pub at: u64,
    pub read: bool,
    pub delivery: Delivery,
}

#[derive(Serialize, Deserialize)]
struct Wire {
    id: String,
    name: String,
    text: String,
}

fn store(app: &AppHandle, m: Message) {
    let state = app.state::<AppState>();
    let mut list = state.messages.lock().unwrap();
    match list.iter_mut().find(|x| x.id == m.id && x.out == m.out && x.peer == m.peer) {
        Some(x) => *x = m.clone(),
        None => list.push(m.clone()),
    }
    let extra = list.len().saturating_sub(MAX_STORED);
    list.drain(..extra);
    save(&state, &list);
    drop(list);
    let _ = app.emit("message", m);
}

fn save(state: &AppState, list: &[Message]) {
    if let Err(e) = write_json(&state.config_dir.join("messages.json"), &list) {
        log::error!("messages.json: {e}");
    }
}

fn name_of(app: &AppHandle, peer: &str) -> Option<String> {
    let state = app.state::<AppState>();
    let friend = state.friends.lock().unwrap().iter().find(|f| f.id == peer).map(|f| f.display_name.clone());
    friend.or_else(|| state.nearby(peer).map(|p| p.name))
}

pub fn send(app: &AppHandle, peer: &str, text: &str) -> Result<Message, String> {
    crate::p2p::parse_key(peer)?;
    let text = text.trim();
    if text.is_empty() || text.len() > MAX_TEXT {
        return Err(format!("Messages can have up to {} characters", MAX_TEXT));
    }
    let known = {
        let state = app.state::<AppState>();
        let list = state.messages.lock().unwrap();
        list.iter().rev().find(|m| m.peer == peer && !m.name.is_empty()).map(|m| m.name.clone())
    };
    let m = Message {
        id: uuid::Uuid::new_v4().to_string(),
        peer: peer.to_string(),
        name: name_of(app, peer).or(known).unwrap_or_default(),
        out: true,
        text: text.to_string(),
        at: now_ms(),
        read: true,
        delivery: Delivery::Queued,
    };
    store(app, m.clone());
    flush(app, peer);
    Ok(m)
}

static FLUSHING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Delivers everything queued for `peer`, oldest first. One run per peer at a time.
pub fn flush(app: &AppHandle, peer: &str) {
    if next_queued(app, peer).is_none() || !FLUSHING.lock().unwrap().get_or_insert_with(HashSet::new).insert(peer.to_string()) {
        return;
    }
    let (app, peer) = (app.clone(), peer.to_string());
    tauri::async_runtime::spawn(async move {
        while let Some(m) = next_queued(&app, &peer) {
            match deliver(&app, &m).await {
                Ok(ok) => store(&app, Message { delivery: if ok { Delivery::Sent } else { Delivery::Refused }, ..m }),
                Err(e) => {
                    log::info!("message to {}… stays queued: {e}", &peer[..8]);
                    break;
                }
            }
        }
        if let Some(s) = FLUSHING.lock().unwrap().as_mut() {
            s.remove(&peer);
        }
    });
}

fn next_queued(app: &AppHandle, peer: &str) -> Option<Message> {
    let state = app.state::<AppState>();
    let list = state.messages.lock().unwrap();
    list.iter().find(|m| m.peer == peer && m.out && m.delivery == Delivery::Queued).cloned()
}

/// Everyone who still has mail waiting.
pub fn queued_peers(app: &AppHandle) -> HashSet<String> {
    let state = app.state::<AppState>();
    let list = state.messages.lock().unwrap();
    list.iter().filter(|m| m.out && m.delivery == Delivery::Queued).map(|m| m.peer.clone()).collect()
}

async fn deliver(app: &AppHandle, m: &Message) -> Result<bool, String> {
    let conn = crate::p2p::dial(app, &m.peer, ALPN, &[], Duration::from_secs(15)).await?;
    let work = async {
        let (mut tx, mut rx) = conn.open_bi().await.map_err(|e| e.to_string())?;
        let wire = Wire { id: m.id.clone(), name: app.state::<AppState>().settings().device_name, text: m.text.clone() };
        tx.write_all(&serde_json::to_vec(&wire).map_err(|e| e.to_string())?).await.map_err(|e| e.to_string())?;
        tx.finish().map_err(|e| e.to_string())?;
        let answer = rx.read_to_end(1).await.map_err(|e| e.to_string())?;
        answer.first().map(|b| *b == 1).ok_or_else(|| "no answer".to_string())
    };
    let res = tokio::time::timeout(Duration::from_secs(20), work).await.map_err(|_| "timeout".to_string())?;
    conn.close(0u32.into(), b"done");
    res
}

pub fn mark_read(app: &AppHandle, peer: &str) {
    let state = app.state::<AppState>();
    let mut list = state.messages.lock().unwrap();
    let mut changed = false;
    for m in list.iter_mut().filter(|m| m.peer == peer && !m.read) {
        m.read = true;
        changed = true;
    }
    if changed {
        save(&state, &list);
        drop(list);
        let _ = app.emit("messages_read", peer);
        #[cfg(target_os = "android")]
        crate::android::clear(&format!("chat:{peer}"));
    }
}

pub fn delete_chat(app: &AppHandle, peer: &str) {
    let state = app.state::<AppState>();
    let mut list = state.messages.lock().unwrap();
    list.retain(|m| m.peer != peer);
    save(&state, &list);
    drop(list);
    #[cfg(target_os = "android")]
    crate::android::clear(&format!("chat:{peer}"));
}

#[derive(Debug, Clone)]
pub struct Handler {
    pub app: AppHandle,
}

impl ProtocolHandler for Handler {
    async fn accept(&self, conn: Connection) -> Result<(), AcceptError> {
        let app = &self.app;
        let remote = hex::encode(conn.remote_id().as_bytes());
        let (mut tx, mut rx) = conn.accept_bi().await?;
        let Ok(Ok(bytes)) = tokio::time::timeout(Duration::from_secs(15), rx.read_to_end(MAX_TEXT * 2)).await else { return Ok(()) };
        let ok = self.take(app, &remote, &bytes);
        let _ = tx.write_all(&[ok as u8]).await;
        let _ = tx.finish();
        let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
        Ok(())
    }
}

impl Handler {
    fn take(&self, app: &AppHandle, remote: &str, bytes: &[u8]) -> bool {
        let state = app.state::<AppState>();
        // Strangers cannot write to us: friends, or devices on this network.
        let Some(name) = name_of(app, remote) else { return false };
        if !state.allow(&format!("msg:{remote}"), 30, Duration::from_secs(30)) {
            return false;
        }
        let Ok(w) = serde_json::from_slice::<Wire>(bytes) else { return false };
        let text = clean_message(&w.text);
        if text.is_empty() || w.id.len() > 64 {
            return false;
        }
        // Our answer got lost and they sent it again.
        if state.messages.lock().unwrap().iter().any(|m| !m.out && m.id == w.id && m.peer == remote) {
            return true;
        }
        let m = Message { id: w.id, peer: remote.into(), name: name.clone(), out: false, text, at: now_ms(), read: false, delivery: Delivery::Sent };
        crate::desktop::on_message(app, remote, &name, &m.text);
        store(app, m);
        true
    }
}

fn clean_message(s: &str) -> String {
    s.lines().map(|l| clean_text(l, MAX_TEXT)).collect::<Vec<_>>().join("\n").trim().to_string()
}

/// Simple sliding-window limiter, kept in `AppState`.
#[derive(Default)]
pub struct Rates(std::collections::HashMap<String, Vec<Instant>>);

impl Rates {
    pub fn allow(&mut self, key: &str, max: usize, per: Duration) -> bool {
        if self.0.len() > 1000 {
            self.0.retain(|_, v| v.last().is_some_and(|t| t.elapsed() < per));
        }
        let v = self.0.entry(key.to_string()).or_default();
        v.retain(|t| t.elapsed() < per);
        let ok = v.len() < max;
        if ok {
            v.push(Instant::now());
        }
        ok
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_limit() {
        let mut r = Rates::default();
        assert!((0..3).all(|_| r.allow("a", 3, Duration::from_secs(60))));
        assert!(!r.allow("a", 3, Duration::from_secs(60)));
        assert!(r.allow("b", 3, Duration::from_secs(60)));
    }

    #[test]
    fn messages_keep_lines_but_lose_control_characters() {
        assert_eq!(clean_message("hi\r\nthere\u{202e}\u{7}"), "hi\nthere");
    }
}
