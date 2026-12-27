//! The message history: text, stickers, voice messages, replies and reactions, one to one and in groups.
//! Delivery is done by `mesh`; this module also still speaks the text-only `giga-share/msg/1` of versions
//! before 1.2.5. Messages to someone who is offline stay queued and go out as soon as they are reachable.

use iroh::endpoint::Connection;
use iroh::protocol::{AcceptError, ProtocolHandler};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use crate::protocol::clean_text;
use crate::state::{now_ms, AppState};

pub const ALPN: &[u8] = b"giga-share/msg/1";
pub const MAX_TEXT: usize = 16 * 1024;
pub const MAX_STICKER: usize = 768 * 1024;
pub const MAX_VOICE: usize = 6 << 20;
const MAX_STORED: usize = 3000;
const MAX_REACTIONS: usize = 64;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Delivery {
    Queued,
    Sent,
    /// The other side does not accept messages from us, or is too old for this kind.
    Refused,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    #[default]
    Text,
    Sticker,
    Voice,
    /// A line about a call, only kept locally; `text` holds the length in seconds.
    Call,
}

/// A sticker or voice recording; the bytes lie in `media/<hash>`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Media {
    pub hash: String,
    pub mime: String,
    /// Length of a voice message.
    #[serde(default)]
    pub ms: u64,
    /// Loudness over time, for the waveform.
    #[serde(default)]
    pub peaks: Vec<u8>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Reaction {
    /// P2P id; empty: our own.
    pub by: String,
    pub emoji: String,
    /// Ours, not delivered yet.
    #[serde(default)]
    pub pending: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Message {
    pub id: String,
    /// The conversation: the other side's P2P id, or `g:<group id>`.
    pub peer: String,
    /// Their name when the message was written, for people who are not friends (groups: the author).
    pub name: String,
    pub out: bool,
    pub text: String,
    pub at: u64,
    pub read: bool,
    pub delivery: Delivery,
    #[serde(default)]
    pub kind: Kind,
    /// Who wrote it, in a group.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<Media>,
    /// The message this answers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reactions: Vec<Reaction>,
    /// Ours: who has read it (P2P ids).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub seen_by: Vec<String>,
    /// Theirs, one to one: we still have to tell them that we have read up to here.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub receipt: bool,
}

impl Message {
    /// Something of ours that still has to travel.
    pub fn waiting(&self) -> bool {
        (self.out && self.delivery == Delivery::Queued) || self.receipt || self.reactions.iter().any(|r| r.pending)
    }
}

impl Message {
    pub fn new(peer: &str, name: String, out: bool, kind: Kind, text: String) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            peer: peer.to_string(),
            name,
            out,
            text,
            at: now_ms(),
            read: out,
            delivery: if out { Delivery::Queued } else { Delivery::Sent },
            kind,
            author: None,
            media: None,
            reply: None,
            reactions: Vec::new(),
            seen_by: Vec::new(),
            receipt: false,
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Wire {
    id: String,
    name: String,
    text: String,
}

/// Inserts or replaces a message and tells the UI.
pub fn store(app: &AppHandle, m: Message) {
    let state = app.state::<AppState>();
    let mut list = state.messages.lock().unwrap();
    match list.iter_mut().find(|x| x.id == m.id && x.peer == m.peer) {
        Some(x) => *x = m.clone(),
        None => list.push(m.clone()),
    }
    let extra = list.len().saturating_sub(MAX_STORED);
    let dropped: Vec<Message> = list.drain(..extra).collect();
    save(&state, &list);
    if dropped.iter().any(|d| d.media.is_some()) {
        forget_media(&state, &dropped, &list);
    }
    drop(list);
    let _ = app.emit("message", m);
}

/// Changes one message in place.
pub fn update(app: &AppHandle, peer: &str, id: &str, change: impl FnOnce(&mut Message)) -> Option<Message> {
    let state = app.state::<AppState>();
    let mut list = state.messages.lock().unwrap();
    let m = list.iter_mut().find(|x| x.id == id && x.peer == peer)?;
    change(m);
    let m = m.clone();
    save(&state, &list);
    drop(list);
    let _ = app.emit("message", m.clone());
    Some(m)
}

fn save(state: &AppState, list: &[Message]) {
    if let Err(e) = state.vault.write_json(&state.config_dir.join("messages.json"), &list) {
        log::error!("messages.json: {e}");
    }
}

pub fn media_path(state: &AppState, hash: &str) -> Option<PathBuf> {
    (hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit())).then(|| state.config_dir.join("media").join(hash))
}

pub fn save_media(state: &AppState, bytes: &[u8]) -> Result<String, String> {
    let hash = blake3::hash(bytes).to_hex().to_string();
    let dir = state.config_dir.join("media");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&hash);
    if !path.exists() {
        state.vault.write(&path, bytes)?;
    }
    Ok(hash)
}

/// Removes the files of deleted messages that nothing else points to.
fn forget_media(state: &AppState, gone: &[Message], keep: &[Message]) {
    // Saved stickers and profile pictures live in the same folder.
    let mut used: HashSet<String> = state.vault.read_json::<Vec<serde_json::Value>>(&state.config_dir.join("stickers.json")).unwrap_or_default()
        .iter().filter_map(|s| s.get("hash")?.as_str().map(String::from)).collect();
    used.extend(state.friends.lock().unwrap().iter().flat_map(|f| [f.avatar.clone(), f.photo.clone()]).flatten());
    used.extend(state.settings().avatar);
    for hash in gone.iter().filter_map(|m| m.media.as_ref().map(|x| &x.hash)) {
        if !used.contains(hash) && !keep.iter().any(|m| m.media.as_ref().is_some_and(|x| &x.hash == hash)) {
            if let Some(p) = media_path(state, hash) {
                let _ = std::fs::remove_file(p);
            }
        }
    }
}

pub fn name_of(app: &AppHandle, peer: &str) -> Option<String> {
    let state = app.state::<AppState>();
    if let Some(gid) = peer.strip_prefix("g:") {
        return state.mesh.group(gid).map(|g| g.name);
    }
    let friend = state.friends.lock().unwrap().iter().find(|f| f.id == peer).map(|f| f.display_name.clone());
    friend.or_else(|| state.nearby(peer).map(|p| p.name))
}

/// What a new message of ours carries.
pub struct New {
    pub kind: Kind,
    pub text: String,
    pub reply: Option<String>,
    /// Bytes, type, length and waveform of a sticker or recording.
    pub media: Option<(Vec<u8>, String, u64, Vec<u8>)>,
}

pub fn send(app: &AppHandle, peer: &str, new: New) -> Result<Message, String> {
    let state = app.state::<AppState>();
    match peer.strip_prefix("g:") {
        Some(gid) => {
            state.mesh.group(gid).filter(|g| !g.left).ok_or("You are not in this group")?;
        }
        None => {
            crate::p2p::parse_key(peer)?;
        }
    }
    let text = new.text.trim().to_string();
    let limit = match new.kind {
        Kind::Sticker => MAX_STICKER,
        _ => MAX_VOICE,
    };
    let media = match new.media {
        Some((bytes, mime, ms, mut peaks)) => {
            if bytes.is_empty() || bytes.len() > limit || !media_type_ok(new.kind, &mime) {
                return Err("This sticker or recording is too large".into());
            }
            peaks.truncate(64);
            Some(Media { hash: save_media(&state, &bytes)?, mime, ms, peaks })
        }
        None => None,
    };
    let needs_media = matches!(new.kind, Kind::Sticker | Kind::Voice);
    if (new.kind == Kind::Text && text.is_empty()) || text.len() > MAX_TEXT || needs_media != media.is_some() || new.kind == Kind::Call {
        return Err(format!("Messages can have up to {} characters", MAX_TEXT));
    }
    let known = state.messages.lock().unwrap().iter().rev().find(|m| m.peer == peer && !m.name.is_empty()).map(|m| m.name.clone());
    let name = if peer.starts_with("g:") { String::new() } else { name_of(app, peer).or(known).unwrap_or_default() };
    let mut m = Message::new(peer, name, true, new.kind, text);
    m.media = media;
    m.reply = new.reply.filter(|r| r.len() <= 64);
    store(app, m.clone());
    if peer.starts_with("g:") {
        crate::mesh::post_message(app, &m)?;
    } else {
        flush(app, peer);
    }
    Ok(m)
}

pub fn media_type_ok(kind: Kind, mime: &str) -> bool {
    let base = mime.split(';').next().unwrap_or("").trim();
    match kind {
        Kind::Sticker => matches!(base, "image/webp" | "image/png" | "image/gif" | "image/jpeg"),
        Kind::Voice => matches!(base, "audio/webm" | "audio/ogg" | "audio/mp4"),
        _ => false,
    }
}

/// Sets (or with an empty `emoji` removes) the reaction of `by` on a message.
pub fn set_reaction(m: &mut Message, by: &str, emoji: &str, pending: bool) {
    m.reactions.retain(|r| r.by != by);
    if (!emoji.is_empty() || pending) && m.reactions.len() < MAX_REACTIONS {
        // A removal that still has to travel stays as an entry without an emoji.
        m.reactions.push(Reaction { by: by.to_string(), emoji: emoji.to_string(), pending });
    }
}

/// Emoji as sent by others: short, nothing invisible that could hide text.
pub fn clean_emoji(s: &str) -> String {
    // Digits only belong to the key emoji (1️⃣), which ends in U+20E3.
    let key = s.contains('\u{20E3}');
    s.chars().filter(|c| !c.is_control() && !c.is_whitespace() && !c.is_ascii_alphabetic() && (key || !c.is_ascii_digit())).take(16).collect()
}

pub fn react(app: &AppHandle, peer: &str, target: &str, emoji: &str) -> Result<(), String> {
    let emoji = clean_emoji(emoji);
    if peer.starts_with("g:") {
        return crate::mesh::post_reaction(app, peer, target, &emoji);
    }
    crate::p2p::parse_key(peer)?;
    update(app, peer, target, |m| set_reaction(m, "", &emoji, true)).ok_or("Message not found")?;
    flush(app, peer);
    Ok(())
}

/// Delivers what is queued for `peer`.
pub fn flush(app: &AppHandle, peer: &str) {
    if has_queued(app, peer) {
        crate::mesh::sync_soon(app, peer);
    }
}

pub fn has_queued(app: &AppHandle, peer: &str) -> bool {
    let state = app.state::<AppState>();
    let list = state.messages.lock().unwrap();
    list.iter().any(|m| m.peer == peer && m.waiting())
}

/// Everyone who still has mail waiting.
pub fn queued_peers(app: &AppHandle) -> HashSet<String> {
    let state = app.state::<AppState>();
    let list = state.messages.lock().unwrap();
    list.iter()
        .filter(|m| !m.peer.starts_with("g:") && m.waiting())
        .map(|m| m.peer.clone())
        .collect()
}

/// For versions before 1.2.5: queued texts one by one. Other kinds cannot be shown there.
pub async fn deliver_old(app: &AppHandle, peer: &str, conn: Connection) {
    let mut first = Some(conn);
    loop {
        let next = {
            let state = app.state::<AppState>();
            let list = state.messages.lock().unwrap();
            list.iter().find(|m| m.peer == peer && m.out && m.delivery == Delivery::Queued).cloned()
        };
        let Some(m) = next else { break };
        if m.kind != Kind::Text {
            update(app, peer, &m.id, |m| m.delivery = Delivery::Refused);
            continue;
        }
        let conn = match first.take() {
            Some(c) => c,
            None => match crate::p2p::dial(app, peer, ALPN, &[], Duration::from_secs(15)).await {
                Ok(c) => c,
                Err(_) => return,
            },
        };
        let work = async {
            let (mut tx, mut rx) = conn.open_bi().await.map_err(|e| e.to_string())?;
            let wire = Wire { id: m.id.clone(), name: app.state::<AppState>().settings().device_name, text: m.text.clone() };
            tx.write_all(&serde_json::to_vec(&wire).map_err(|e| e.to_string())?).await.map_err(|e| e.to_string())?;
            tx.finish().map_err(|e| e.to_string())?;
            let answer = rx.read_to_end(1).await.map_err(|e| e.to_string())?;
            answer.first().map(|b| *b == 1).ok_or_else(|| "no answer".to_string())
        };
        let res = tokio::time::timeout(Duration::from_secs(20), work).await.map_err(|_| "timeout".to_string()).and_then(|r| r);
        conn.close(0u32.into(), b"done");
        match res {
            Ok(ok) => {
                update(app, peer, &m.id, |m| m.delivery = if ok { Delivery::Sent } else { Delivery::Refused });
            }
            Err(e) => {
                log::info!("message stays queued: {e}");
                return;
            }
        }
    }
    // Reactions and read receipts do not exist there.
    let state = app.state::<AppState>();
    let mut list = state.messages.lock().unwrap();
    for m in list.iter_mut().filter(|m| m.peer == peer) {
        m.reactions.iter_mut().for_each(|r| r.pending = false);
        m.receipt = false;
    }
    save(&state, &list);
}

pub fn mark_read(app: &AppHandle, peer: &str) {
    let state = app.state::<AppState>();
    let tell = state.settings().read_receipts;
    let mut list = state.messages.lock().unwrap();
    let mut changed = false;
    // The newest one of theirs that is read now: the others learn that we have read up to there.
    let mut newest: Option<(u64, String)> = None;
    for m in list.iter_mut().filter(|m| m.peer == peer && !m.read) {
        m.read = true;
        changed = true;
        if m.kind != Kind::Call && newest.as_ref().is_none_or(|(at, _)| m.at >= *at) {
            newest = Some((m.at, m.id.clone()));
        }
    }
    if !changed {
        return;
    }
    let upto = newest.map(|(_, id)| id).filter(|_| tell);
    if let Some(id) = upto.as_ref().filter(|_| !peer.starts_with("g:")) {
        for m in list.iter_mut().filter(|m| m.peer == peer && !m.out) {
            m.receipt = m.id == *id;
        }
    }
    save(&state, &list);
    drop(list);
    let _ = app.emit("messages_read", peer);
    #[cfg(target_os = "android")]
    crate::android::clear(&format!("chat:{peer}"));
    match upto {
        Some(id) if peer.starts_with("g:") => {
            if let Err(e) = crate::mesh::post_read(app, peer, &id) {
                log::info!("read receipt: {e}");
            }
        }
        Some(_) => flush(app, peer),
        None => {}
    }
}

/// `by` has read the conversation up to `upto`. Returns the messages of ours that are news.
fn see(list: &mut [Message], chat: &str, by: &str, upto: &str) -> Vec<Message> {
    let Some(at) = list.iter().find(|m| m.peer == chat && m.id == upto).map(|m| m.at) else { return Vec::new() };
    list.iter_mut()
        .filter(|m| m.peer == chat && m.out && m.at <= at && m.kind != Kind::Call && m.delivery != Delivery::Refused && !m.seen_by.iter().any(|x| x == by))
        .map(|m| {
            m.seen_by.push(by.to_string());
            m.delivery = Delivery::Sent;
            m.clone()
        })
        .collect()
}

pub fn seen(app: &AppHandle, chat: &str, by: &str, upto: &str) {
    let state = app.state::<AppState>();
    let mut list = state.messages.lock().unwrap();
    let news = see(&mut list, chat, by, upto);
    if news.is_empty() {
        return;
    }
    save(&state, &list);
    drop(list);
    for m in news {
        let _ = app.emit("message", m);
    }
}

/// Deletes a conversation; a group is left with it.
pub fn delete_chat(app: &AppHandle, peer: &str) {
    if let Some(gid) = peer.strip_prefix("g:") {
        crate::mesh::leave(app, gid);
    }
    let state = app.state::<AppState>();
    let mut list = state.messages.lock().unwrap();
    let (gone, keep): (Vec<Message>, Vec<Message>) = std::mem::take(&mut *list).into_iter().partition(|m| m.peer == peer);
    *list = keep;
    save(&state, &list);
    forget_media(&state, &gone, &list);
    drop(list);
    #[cfg(target_os = "android")]
    crate::android::clear(&format!("chat:{peer}"));
}

/// Line shown in a notification.
pub fn preview(app: &AppHandle, m: &Message) -> String {
    match m.kind {
        Kind::Sticker => crate::desktop::text(app, "sticker", ""),
        Kind::Voice => format!("🎤 {}", crate::desktop::text(app, "voice", "")),
        _ => m.text.clone(),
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
        let mut m = Message::new(remote, name.clone(), false, Kind::Text, text);
        m.id = w.id;
        crate::desktop::on_message(app, remote, &name, &m.text);
        store(app, m);
        true
    }
}

pub fn clean_message(s: &str) -> String {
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

    #[test]
    fn one_reaction_per_person() {
        let mut m = Message::new("p", String::new(), true, Kind::Text, "x".into());
        set_reaction(&mut m, "", "👍", false);
        set_reaction(&mut m, "a", "❤️", false);
        set_reaction(&mut m, "", "😂", false);
        assert_eq!(m.reactions.iter().map(|r| r.emoji.as_str()).collect::<Vec<_>>(), ["❤️", "😂"]);
        set_reaction(&mut m, "a", "", false);
        assert_eq!(m.reactions.len(), 1);
        assert_eq!(clean_emoji("<b>👍 \u{7}"), "<>👍");
    }

    #[test]
    fn read_receipts_cover_everything_up_to_there() {
        let msg = |id: &str, at: u64, out: bool| {
            let mut m = Message::new("p", String::new(), out, Kind::Text, "x".into());
            (m.id, m.at) = (id.into(), at);
            m
        };
        let mut list = vec![msg("a", 1, true), msg("b", 2, false), msg("c", 3, true), msg("d", 4, true)];
        let ids = |news: Vec<Message>| news.into_iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(ids(see(&mut list, "p", "p", "c")), ["a", "c"]);
        assert!(see(&mut list, "p", "p", "c").is_empty(), "nothing new the second time");
        assert!(see(&mut list, "p", "p", "unknown").is_empty());
        assert!(see(&mut list, "other", "p", "d").is_empty());
        assert_eq!(list[0].delivery, Delivery::Sent);
        assert!(list[3].seen_by.is_empty());
    }

    #[test]
    fn old_history_still_loads() {
        let m: Message = serde_json::from_str(r#"{"id":"1","peer":"p","name":"n","out":false,"text":"hi","at":1,"read":true,"delivery":"sent"}"#).unwrap();
        assert_eq!((m.kind, m.media, m.reactions.len()), (Kind::Text, None, 0));
    }
}
