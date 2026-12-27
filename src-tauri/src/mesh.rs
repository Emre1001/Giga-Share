//! Delivery of messages, and groups that carry them for each other.
//!
//! One to one, everything queued for a device goes to it directly. In a group every member keeps what it has
//! received for a while, and whenever two members meet they give each other what the other one is missing: if
//! the author is offline by the time a third member comes back, the second one hands the message on.
//! Every group entry is signed by its author, so a member that passes it on cannot change or invent it.
//! All of it goes over iroh connections (TLS 1.3, keys proven on both ends).
//!
//! One bi-stream of length-prefixed JSON: `Hello` → `Reply` ← `Push` → `Ack` ←.

use base64::Engine;
use iroh::endpoint::Connection;
use iroh::protocol::{AcceptError, ProtocolHandler};
use iroh::Signature;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

use crate::messages::{self, clean_message, Delivery, Kind, Message};
use crate::protocol::{clean_text, read_json, write_json};
use crate::secure::Vault;
use crate::state::{now_ms, AppState};

pub const ALPN: &[u8] = b"giga-share/mesh/1";
const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
const KEEP_MS: u64 = 30 * 24 * 3600 * 1000;
const MAX_ENTRIES: usize = 600;
const MAX_STORE_BYTES: usize = 48 << 20;
/// One direction of one meeting; the rest follows in the next one.
const MAX_BATCH_BYTES: usize = 10 << 20;
const MAX_MEMBERS: usize = 32;
const MAX_GROUPS: usize = 64;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Member {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub members: Vec<Member>,
    /// Counts the changes; the newer one wins.
    pub rev: u64,
    /// We left it.
    #[serde(default)]
    pub left: bool,
}

impl Group {
    fn has(&self, id: &str) -> bool {
        self.members.iter().any(|m| m.id == id)
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct WireMedia {
    mime: String,
    ms: u64,
    peaks: Vec<u8>,
    data: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "k", rename_all = "lowercase")]
enum Body {
    Msg {
        kind: Kind,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        media: Option<WireMedia>,
    },
    React {
        target: String,
        emoji: String,
    },
    /// The author has read the conversation up to this message.
    Read {
        upto: String,
    },
    Group {
        name: String,
        members: Vec<Member>,
        rev: u64,
    },
}

#[derive(Serialize, Deserialize, Clone)]
struct Envelope {
    id: String,
    from: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    at: u64,
    body: Body,
}

/// The envelope exactly as its author wrote it, and (in groups) the signature over those bytes.
#[derive(Serialize, Deserialize, Clone)]
struct Signed {
    p: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    s: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Entry {
    id: String,
    group: String,
    at: u64,
    signed: Signed,
    /// Members known to have it.
    seen: HashSet<String>,
    /// A read receipt, by whom: only the newest one of each member is worth keeping.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    receipt_of: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Hello {
    name: String,
    /// What we have per shared group.
    have: BTreeMap<String, Vec<String>>,
    direct: Vec<Signed>,
}

#[derive(Serialize, Deserialize)]
struct Reply {
    accepted: Vec<String>,
    refused: Vec<String>,
    push: Vec<Signed>,
    want: Vec<String>,
    have: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Push {
    push: Vec<Signed>,
}

#[derive(Serialize, Deserialize)]
struct Ack {
    got: Vec<String>,
}

pub struct Mesh {
    dir: PathBuf,
    vault: Vault,
    groups: Mutex<Vec<Group>>,
    entries: Mutex<Vec<Entry>>,
    /// Devices we are talking to right now, and those to talk to once more afterwards.
    busy: Mutex<HashSet<String>>,
    again: Mutex<HashSet<String>>,
}

impl Mesh {
    pub fn load(dir: &Path, vault: Vault) -> Self {
        Self {
            dir: dir.to_path_buf(),
            groups: Mutex::new(vault.read_json(&dir.join("groups.json")).unwrap_or_default()),
            entries: Mutex::new(vault.read_json(&dir.join("relay.json")).unwrap_or_default()),
            vault,
            busy: Mutex::default(),
            again: Mutex::default(),
        }
    }

    pub fn group(&self, id: &str) -> Option<Group> {
        self.groups.lock().unwrap().iter().find(|g| g.id == id).cloned()
    }

    pub fn groups(&self) -> Vec<Group> {
        self.groups.lock().unwrap().iter().filter(|g| !g.left).cloned().collect()
    }

    /// Whether this device is in a group with us.
    pub fn knows(&self, id: &str) -> bool {
        self.groups.lock().unwrap().iter().any(|g| !g.left && g.has(id))
    }

    pub fn member_name(&self, id: &str) -> Option<String> {
        self.groups.lock().unwrap().iter().filter(|g| !g.left).flat_map(|g| &g.members).find(|m| m.id == id).map(|m| m.name.clone())
    }

    fn save_groups(&self, groups: &[Group]) {
        if let Err(e) = self.vault.write_json(&self.dir.join("groups.json"), &groups) {
            log::error!("groups.json: {e}");
        }
    }

    fn save_entries(&self, entries: &[Entry]) {
        if let Err(e) = self.vault.write_json(&self.dir.join("relay.json"), &entries) {
            log::error!("relay.json: {e}");
        }
    }

    fn keep(&self, entry: Entry) {
        let mut list = self.entries.lock().unwrap();
        if list.iter().any(|e| e.id == entry.id) {
            return;
        }
        if let Some(who) = &entry.receipt_of {
            let same = |e: &Entry| e.group == entry.group && e.receipt_of.as_ref() == Some(who);
            if list.iter().any(|e| same(e) && e.at > entry.at) {
                return;
            }
            list.retain(|e| !same(e));
        }
        list.push(entry);
        let now = now_ms();
        list.retain(|e| now.saturating_sub(e.at) < KEEP_MS);
        list.sort_by_key(|e| e.at);
        let mut bytes: usize = list.iter().map(|e| e.signed.p.len()).sum();
        let mut drop_first = list.len().saturating_sub(MAX_ENTRIES);
        for e in list.iter().take(drop_first) {
            bytes -= e.signed.p.len();
        }
        while bytes > MAX_STORE_BYTES && drop_first + 1 < list.len() {
            bytes -= list[drop_first].signed.p.len();
            drop_first += 1;
        }
        list.drain(..drop_first);
        self.save_entries(&list);
    }

    fn mark_seen<'a>(&self, ids: impl IntoIterator<Item = &'a String>, member: &str) {
        let ids: HashSet<&String> = ids.into_iter().collect();
        let mut list = self.entries.lock().unwrap();
        let mut changed = false;
        for e in list.iter_mut().filter(|e| ids.contains(&e.id)) {
            changed |= e.seen.insert(member.to_string());
        }
        if changed {
            self.save_entries(&list);
        }
    }
}

fn my_id(app: &AppHandle) -> Option<String> {
    app.state::<AppState>().router.get().map(|r| hex::encode(r.endpoint().id().as_bytes()))
}

fn emit_groups(app: &AppHandle) {
    let _ = app.emit("groups_changed", app.state::<AppState>().mesh.groups());
}

/// Members that have not got everything yet.
pub fn waiting_members(app: &AppHandle) -> HashSet<String> {
    let Some(me) = my_id(app) else { return HashSet::new() };
    let mesh = &app.state::<AppState>().mesh;
    let groups = mesh.groups.lock().unwrap().clone();
    let entries = mesh.entries.lock().unwrap();
    let mut out = HashSet::new();
    for e in entries.iter() {
        // After a group was left, only the farewell itself still has to travel.
        let Some(g) = groups.iter().find(|g| g.id == e.group) else { continue };
        for m in g.members.iter().filter(|m| m.id != me && !e.seen.contains(&m.id)) {
            out.insert(m.id.clone());
        }
    }
    out
}

fn sign(app: &AppHandle, env: &Envelope) -> Result<Signed, String> {
    let p = serde_json::to_string(env).map_err(|e| e.to_string())?;
    let s = match env.group {
        Some(_) => {
            let ep = crate::p2p::endpoint(app)?;
            Some(hex::encode(ep.secret_key().sign(p.as_bytes()).to_bytes()))
        }
        None => None,
    };
    Ok(Signed { p, s })
}

fn verified(signed: &Signed, from: &str) -> bool {
    let Some(sig) = signed.s.as_ref().and_then(|s| hex::decode(s).ok()).and_then(|b| <[u8; 64]>::try_from(b).ok()) else { return false };
    crate::p2p::parse_key(from).is_ok_and(|k| k.verify(signed.p.as_bytes(), &Signature::from_bytes(&sig)).is_ok())
}

fn wire_media(state: &AppState, m: &Message) -> Option<WireMedia> {
    let media = m.media.as_ref()?;
    let bytes = state.vault.read(&messages::media_path(state, &media.hash)?)?;
    Some(WireMedia { mime: media.mime.clone(), ms: media.ms, peaks: media.peaks.clone(), data: B64.encode(bytes) })
}

fn envelope(app: &AppHandle, id: String, group: Option<String>, at: u64, body: Body) -> Result<Envelope, String> {
    let from = my_id(app).ok_or("The secure connection is still starting. Try again in a moment.")?;
    Ok(Envelope { id, from, name: app.state::<AppState>().settings().device_name, group, at, body })
}

fn message_body(state: &AppState, m: &Message) -> Body {
    Body::Msg { kind: m.kind, text: m.text.clone(), reply: m.reply.clone(), media: wire_media(state, m) }
}

/// Signs a group entry, keeps it for the others and starts passing it around.
fn post(app: &AppHandle, gid: &str, env: Envelope) -> Result<(), String> {
    let state = app.state::<AppState>();
    let signed = sign(app, &env)?;
    let seen = HashSet::from([env.from.clone()]);
    let receipt_of = matches!(env.body, Body::Read { .. }).then(|| env.from.clone());
    state.mesh.keep(Entry { id: env.id, group: gid.to_string(), at: env.at, signed, seen, receipt_of });
    spread(app, gid);
    Ok(())
}

fn spread(app: &AppHandle, gid: &str) {
    let Some(g) = app.state::<AppState>().mesh.group(gid) else { return };
    let me = my_id(app).unwrap_or_default();
    for m in g.members.iter().filter(|m| m.id != me) {
        sync_soon(app, &m.id);
    }
}

pub fn post_message(app: &AppHandle, m: &Message) -> Result<(), String> {
    let gid = m.peer.strip_prefix("g:").ok_or("Not a group")?;
    let env = envelope(app, m.id.clone(), Some(gid.into()), m.at, message_body(&app.state::<AppState>(), m))?;
    post(app, gid, env)
}

pub fn post_reaction(app: &AppHandle, peer: &str, target: &str, emoji: &str) -> Result<(), String> {
    let gid = peer.strip_prefix("g:").ok_or("Not a group")?;
    messages::update(app, peer, target, |m| messages::set_reaction(m, "", emoji, false)).ok_or("Message not found")?;
    let env = envelope(app, uuid::Uuid::new_v4().to_string(), Some(gid.into()), now_ms(), Body::React { target: target.into(), emoji: emoji.into() })?;
    post(app, gid, env)
}

pub fn post_read(app: &AppHandle, peer: &str, upto: &str) -> Result<(), String> {
    let gid = peer.strip_prefix("g:").ok_or("Not a group")?;
    app.state::<AppState>().mesh.group(gid).filter(|g| !g.left).ok_or("You are not in this group")?;
    let env = envelope(app, uuid::Uuid::new_v4().to_string(), Some(gid.into()), now_ms(), Body::Read { upto: upto.into() })?;
    post(app, gid, env)
}

fn post_group(app: &AppHandle, g: &Group) -> Result<(), String> {
    let body = Body::Group { name: g.name.clone(), members: g.members.clone(), rev: g.rev };
    let env = envelope(app, uuid::Uuid::new_v4().to_string(), Some(g.id.clone()), now_ms(), body)?;
    post(app, &g.id, env)
}

fn clean_members(members: Vec<Member>) -> Vec<Member> {
    let mut seen = HashSet::new();
    members
        .into_iter()
        .filter(|m| m.id.len() == 64 && m.id.chars().all(|c| c.is_ascii_hexdigit()) && seen.insert(m.id.clone()))
        .take(MAX_MEMBERS)
        .map(|m| Member { name: clean_text(&m.name, 40), id: m.id })
        .collect()
}

/// A new group with these people and us.
pub fn create(app: &AppHandle, name: &str, members: Vec<Member>) -> Result<Group, String> {
    let state = app.state::<AppState>();
    let me = my_id(app).ok_or("The secure connection is still starting. Try again in a moment.")?;
    let name = Some(clean_text(name, 40)).filter(|n| !n.is_empty()).ok_or("Name cannot be empty")?;
    let mut all = vec![Member { id: me.clone(), name: state.settings().device_name }];
    all.extend(members.into_iter().filter(|m| m.id != me));
    let members = clean_members(all);
    if members.len() < 2 {
        return Err("A group needs at least one more person".into());
    }
    let g = Group { id: uuid::Uuid::new_v4().simple().to_string(), name, members, rev: 1, left: false };
    {
        let mut list = state.mesh.groups.lock().unwrap();
        list.push(g.clone());
        state.mesh.save_groups(&list);
    }
    post_group(app, &g)?;
    emit_groups(app);
    Ok(g)
}

pub fn leave(app: &AppHandle, gid: &str) {
    let state = app.state::<AppState>();
    let Some(me) = my_id(app) else { return };
    let farewell = {
        let mut list = state.mesh.groups.lock().unwrap();
        let Some(g) = list.iter_mut().find(|g| g.id == gid && !g.left) else { return };
        g.members.retain(|m| m.id != me);
        g.rev += 1;
        g.left = true;
        let g = g.clone();
        state.mesh.save_groups(&list);
        g
    };
    if let Err(e) = post_group(app, &farewell) {
        log::warn!("leaving the group: {e}");
    }
    emit_groups(app);
}

/// A group entry from `via` (who may only be passing it on). Returns whether we have it now.
fn take_group(app: &AppHandle, via: &str, signed: Signed) -> Option<String> {
    let state = app.state::<AppState>();
    let env: Envelope = serde_json::from_str(&signed.p).ok()?;
    let gid = env.group.clone()?;
    let me = my_id(app)?;
    if env.id.len() > 64 || gid.len() > 64 || !verified(&signed, &env.from) {
        return None;
    }
    if state.mesh.entries.lock().unwrap().iter().any(|e| e.id == env.id) {
        state.mesh.mark_seen([&env.id], via);
        return Some(env.id);
    }
    let group = state.mesh.group(&gid);
    let trusted = |id: &str| state.friend(id).is_some() || state.nearby(id).is_some();
    let peer = format!("g:{gid}");
    match &env.body {
        Body::Group { name, members, rev } => {
            let members = clean_members(members.clone());
            let name = Some(clean_text(name, 40)).filter(|n| !n.is_empty())?;
            let mut list = state.mesh.groups.lock().unwrap();
            match list.iter_mut().find(|g| g.id == gid) {
                Some(g) => {
                    // Only members change a group (someone leaving is still in the list we have).
                    if !g.has(&env.from) {
                        return None;
                    }
                    if *rev > g.rev && !g.left {
                        g.left = !members.iter().any(|m| m.id == me);
                        (g.name, g.members, g.rev) = (name, members, *rev);
                    }
                }
                None => {
                    // Strangers cannot put us into groups.
                    if !trusted(&env.from) || !members.iter().any(|m| m.id == me) || !members.iter().any(|m| m.id == env.from) || list.len() >= MAX_GROUPS {
                        return None;
                    }
                    list.push(Group { id: gid.clone(), name, members, rev: *rev, left: false });
                }
            }
            state.mesh.save_groups(&list);
            drop(list);
            emit_groups(app);
        }
        Body::Msg { kind, text, reply, media } => {
            let g = group?;
            if !g.has(&env.from) || *kind == Kind::Call {
                return None;
            }
            if env.from != me && !g.left {
                let name = state.friend(&env.from).map(|f| f.display_name).unwrap_or_else(|| clean_text(&env.name, 40));
                let m = incoming(app, &env, &peer, name.clone(), *kind, text, reply, media)?;
                crate::desktop::on_message(app, &peer, &format!("{} · {name}", g.name), &messages::preview(app, &m));
                messages::store(app, m);
            }
        }
        Body::React { target, emoji } => {
            let g = group?;
            if !g.has(&env.from) {
                return None;
            }
            let emoji = messages::clean_emoji(emoji);
            let by = if env.from == me { String::new() } else { env.from.clone() };
            messages::update(app, &peer, target, |m| messages::set_reaction(m, &by, &emoji, false));
        }
        Body::Read { upto } => {
            if !group?.has(&env.from) {
                return None;
            }
            if env.from != me {
                messages::seen(app, &peer, &env.from, upto);
            }
        }
    }
    let seen = HashSet::from([env.from.clone(), via.to_string()]);
    let receipt_of = matches!(env.body, Body::Read { .. }).then(|| env.from.clone());
    state.mesh.keep(Entry { id: env.id.clone(), group: gid, at: env.at.min(now_ms()), signed, seen, receipt_of });
    Some(env.id)
}

#[allow(clippy::too_many_arguments)]
fn incoming(app: &AppHandle, env: &Envelope, peer: &str, name: String, kind: Kind, text: &str, reply: &Option<String>, media: &Option<WireMedia>) -> Option<Message> {
    let state = app.state::<AppState>();
    let text = clean_message(text);
    let media = match media {
        Some(w) => {
            let limit = if kind == Kind::Sticker { messages::MAX_STICKER } else { messages::MAX_VOICE };
            let bytes = B64.decode(&w.data).ok().filter(|b| !b.is_empty() && b.len() <= limit)?;
            if !messages::media_type_ok(kind, &w.mime) {
                return None;
            }
            let hash = messages::save_media(&state, &bytes).ok()?;
            let mut peaks = w.peaks.clone();
            peaks.truncate(64);
            Some(messages::Media { hash, mime: w.mime.clone(), ms: w.ms.min(3_600_000), peaks })
        }
        None => None,
    };
    if (kind == Kind::Text && text.is_empty()) || text.len() > messages::MAX_TEXT || (kind != Kind::Text) != media.is_some() {
        return None;
    }
    let mut m = Message::new(peer, name, false, kind, text);
    m.id = env.id.clone();
    // Their time, so that messages that took a detour are in their place; never from the future.
    m.at = env.at.min(m.at);
    m.author = peer.starts_with("g:").then(|| env.from.clone());
    m.reply = reply.clone().filter(|r| r.len() <= 64);
    m.media = media;
    Some(m)
}

/// A one-to-one entry from `from` itself. `Some(true)`: taken.
fn take_direct(app: &AppHandle, from: &str, signed: &Signed) -> Option<(String, bool)> {
    let state = app.state::<AppState>();
    let env: Envelope = serde_json::from_str(&signed.p).ok()?;
    if env.id.len() > 64 || env.group.is_some() {
        return None;
    }
    // Strangers cannot write to us: friends, or devices on this network.
    let Some(name) = messages::name_of(app, from) else { return Some((env.id, false)) };
    let ok = match &env.body {
        Body::Msg { kind, text, reply, media } if env.from == from && *kind != Kind::Call => {
            if state.messages.lock().unwrap().iter().any(|m| !m.out && m.id == env.id && m.peer == from) {
                true
            } else if let Some(m) = incoming(app, &env, from, name.clone(), *kind, text, reply, media) {
                crate::desktop::on_message(app, from, &name, &messages::preview(app, &m));
                messages::store(app, m);
                true
            } else {
                false
            }
        }
        Body::React { target, emoji } if env.from == from => {
            let emoji = messages::clean_emoji(emoji);
            messages::update(app, from, target, |m| messages::set_reaction(m, from, &emoji, false));
            true
        }
        Body::Read { upto } if env.from == from => {
            messages::seen(app, from, from, upto);
            true
        }
        _ => false,
    };
    Some((env.id, ok))
}

/// What is queued for one device: the envelopes, and which messages the answers belong to.
#[derive(Default)]
struct Queue {
    out: Vec<Signed>,
    messages: Vec<String>,
    /// (envelope, message) of reactions and of read receipts.
    reactions: Vec<(String, String)>,
    receipts: Vec<(String, String)>,
}

/// What is queued for `peer`, oldest first, up to one batch.
fn direct_queue(app: &AppHandle, peer: &str) -> Queue {
    let state = app.state::<AppState>();
    let queued: Vec<Message> = state
        .messages
        .lock()
        .unwrap()
        .iter()
        .filter(|m| m.peer == peer && m.waiting())
        .cloned()
        .collect();
    let mut q = Queue::default();
    let mut bytes = 0;
    for m in queued {
        let mut add = |env: Result<Envelope, String>| {
            if let Ok(signed) = env.and_then(|e| sign(app, &e)) {
                bytes += signed.p.len();
                q.out.push(signed);
            }
        };
        if m.out && m.delivery == Delivery::Queued {
            add(envelope(app, m.id.clone(), None, m.at, message_body(&state, &m)));
            q.messages.push(m.id.clone());
        }
        if let Some(r) = m.reactions.iter().find(|r| r.pending) {
            let id = uuid::Uuid::new_v4().to_string();
            add(envelope(app, id.clone(), None, now_ms(), Body::React { target: m.id.clone(), emoji: r.emoji.clone() }));
            q.reactions.push((id, m.id.clone()));
        }
        if m.receipt {
            let id = uuid::Uuid::new_v4().to_string();
            add(envelope(app, id.clone(), None, now_ms(), Body::Read { upto: m.id.clone() }));
            q.receipts.push((id, m.id.clone()));
        }
        if bytes >= MAX_BATCH_BYTES {
            break;
        }
    }
    q
}

/// The ids we hold for groups that both we and `peer` are in.
fn have_for(app: &AppHandle, peer: &str) -> BTreeMap<String, Vec<String>> {
    let mesh = &app.state::<AppState>().mesh;
    let groups = mesh.groups.lock().unwrap().clone();
    let entries = mesh.entries.lock().unwrap();
    groups
        .iter()
        // Also a group we just left: the others still have to hear about it.
        .filter(|g| g.has(peer))
        .map(|g| (g.id.clone(), entries.iter().filter(|e| e.group == g.id).map(|e| e.id.clone()).collect()))
        .collect()
}

/// Entries of one batch, oldest first, so that a group is known before what is said in it.
fn batch(app: &AppHandle, wanted: impl Fn(&Entry) -> bool) -> Vec<Signed> {
    let mesh = &app.state::<AppState>().mesh;
    let entries = mesh.entries.lock().unwrap();
    let mut bytes = 0;
    entries
        .iter()
        .filter(|e| wanted(e))
        .take_while(|e| {
            let fits = bytes < MAX_BATCH_BYTES;
            bytes += e.signed.p.len();
            fits
        })
        .map(|e| e.signed.clone())
        .collect()
}

/// Meets `peer` soon, if there is anything to say. One meeting per device at a time.
pub fn sync_soon(app: &AppHandle, peer: &str) {
    if peer.starts_with("g:") {
        return;
    }
    let state = app.state::<AppState>();
    if state.router.get().is_none() || (!messages::has_queued(app, peer) && !state.mesh.knows(peer) && !waiting_members(app).contains(peer)) {
        return;
    }
    if !state.mesh.busy.lock().unwrap().insert(peer.to_string()) {
        state.mesh.again.lock().unwrap().insert(peer.to_string());
        return;
    }
    let (app, peer) = (app.clone(), peer.to_string());
    tauri::async_runtime::spawn(async move {
        loop {
            if let Err(e) = tokio::time::timeout(Duration::from_secs(90), sync(&app, &peer)).await.map_err(|_| "timeout".to_string()).and_then(|r| r) {
                log::info!("nothing delivered to {}…: {e}", &peer[..peer.len().min(8)]);
                break;
            }
            if !app.state::<AppState>().mesh.again.lock().unwrap().remove(&peer) {
                break;
            }
        }
        let mesh = &app.state::<AppState>().mesh;
        mesh.again.lock().unwrap().remove(&peer);
        mesh.busy.lock().unwrap().remove(&peer);
    });
}

async fn sync(app: &AppHandle, peer: &str) -> Result<(), String> {
    let conn = crate::p2p::dial(app, peer, ALPN, &[messages::ALPN], Duration::from_secs(15)).await?;
    if conn.alpn() != ALPN {
        messages::deliver_old(app, peer, conn).await;
        return Ok(());
    }
    let res = meet(app, peer, &conn).await;
    conn.close(0u32.into(), b"done");
    res
}

async fn meet(app: &AppHandle, peer: &str, conn: &Connection) -> Result<(), String> {
    let e = |e: crate::protocol::Fail| e.msg;
    let (mut tx, mut rx) = conn.open_bi().await.map_err(|e| e.to_string())?;
    let Queue { out: direct, messages: sent, reactions, receipts } = direct_queue(app, peer);
    let have = have_for(app, peer);
    let mine: Vec<String> = have.values().flatten().cloned().collect();
    write_json(&mut tx, &Hello { name: app.state::<AppState>().settings().device_name, have, direct }).await.map_err(e)?;
    let reply: Reply = read_json(&mut rx).await.map_err(e)?;
    for id in &sent {
        if reply.accepted.contains(id) {
            messages::update(app, peer, id, |m| m.delivery = Delivery::Sent);
        } else if reply.refused.contains(id) {
            messages::update(app, peer, id, |m| m.delivery = Delivery::Refused);
        }
    }
    for (env, message) in &reactions {
        if reply.accepted.contains(env) || reply.refused.contains(env) {
            messages::update(app, peer, message, |m| {
                m.reactions.iter_mut().filter(|r| r.by.is_empty()).for_each(|r| r.pending = false);
                m.reactions.retain(|r| !r.emoji.is_empty());
            });
        }
    }
    for (env, message) in &receipts {
        if reply.accepted.contains(env) || reply.refused.contains(env) {
            messages::update(app, peer, message, |m| m.receipt = false);
        }
    }
    let got: Vec<String> = reply.push.into_iter().filter_map(|s| take_group(app, peer, s)).collect();
    let mesh = &app.state::<AppState>().mesh;
    mesh.mark_seen(&reply.have, peer);
    let want: HashSet<String> = reply.want.into_iter().collect();
    write_json(&mut tx, &Push { push: batch(app, |x| want.contains(&x.id)) }).await.map_err(e)?;
    let ack: Ack = read_json(&mut rx).await.map_err(e)?;
    mesh.mark_seen(&ack.got, peer);
    // Own group messages count as sent once one member has them.
    for gid in have_for(app, peer).keys() {
        mark_group_sent(app, gid, ack.got.iter().chain(reply.have.iter()).filter(|id| mine.contains(id)));
    }
    if !got.is_empty() {
        for gid in have_for(app, peer).keys() {
            spread(app, gid);
        }
    }
    Ok(())
}

fn mark_group_sent<'a>(app: &AppHandle, gid: &str, ids: impl Iterator<Item = &'a String>) {
    let peer = format!("g:{gid}");
    let ids: HashSet<&String> = ids.collect();
    let queued: Vec<String> = app
        .state::<AppState>()
        .messages
        .lock()
        .unwrap()
        .iter()
        .filter(|m| m.peer == peer && m.out && m.delivery == Delivery::Queued && ids.contains(&m.id))
        .map(|m| m.id.clone())
        .collect();
    for id in queued {
        messages::update(app, &peer, &id, |m| m.delivery = Delivery::Sent);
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
        if state.friend(&remote).is_none() && state.nearby(&remote).is_none() && !state.mesh.knows(&remote) {
            conn.close(403u32.into(), b"not a friend");
            return Ok(());
        }
        if !state.allow(&format!("mesh:{remote}"), 90, Duration::from_secs(60)) {
            conn.close(429u32.into(), b"slow down");
            return Ok(());
        }
        let work = async {
            let (mut tx, mut rx) = conn.accept_bi().await.map_err(|e| e.to_string())?;
            let e = |e: crate::protocol::Fail| e.msg;
            let hello: Hello = read_json(&mut rx).await.map_err(e)?;
            let (mut accepted, mut refused) = (Vec::new(), Vec::new());
            for signed in &hello.direct {
                match take_direct(app, &remote, signed) {
                    Some((id, true)) => accepted.push(id),
                    Some((id, false)) => refused.push(id),
                    None => {}
                }
            }
            // What they have and we do not, and the other way round.
            let ours = have_for(app, &remote);
            let theirs: HashSet<String> = hello.have.values().flatten().take(20_000).cloned().collect();
            let mine: HashSet<String> = ours.values().flatten().cloned().collect();
            let all_mine: HashSet<String> = state.mesh.entries.lock().unwrap().iter().map(|e| e.id.clone()).collect();
            state.mesh.mark_seen(theirs.iter(), &remote);
            let shared: HashSet<&String> = ours.keys().collect();
            let push = batch(app, |x| shared.contains(&x.group) && !theirs.contains(&x.id));
            let want = theirs.iter().filter(|id| !all_mine.contains(*id)).cloned().collect();
            write_json(&mut tx, &Reply { accepted, refused, push, want, have: theirs.iter().filter(|id| mine.contains(*id)).cloned().collect() })
                .await
                .map_err(e)?;
            let more: Push = read_json(&mut rx).await.map_err(e)?;
            let got: Vec<String> = more.push.into_iter().filter_map(|s| take_group(app, &remote, s)).collect();
            let news = !got.is_empty();
            write_json(&mut tx, &Ack { got }).await.map_err(e)?;
            let _ = tx.finish();
            if news {
                for gid in have_for(app, &remote).keys() {
                    spread(app, gid);
                }
            }
            // They may still be waiting for news of a group they did not know yet.
            sync_soon_if_waiting(app, &remote);
            Ok::<_, String>(())
        };
        if let Ok(Err(e)) = tokio::time::timeout(Duration::from_secs(90), work).await {
            log::info!("delivery from {}…: {e}", &remote[..8]);
        }
        let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
        Ok(())
    }
}

fn sync_soon_if_waiting(app: &AppHandle, peer: &str) {
    if messages::has_queued(app, peer) || waiting_members(app).contains(peer) {
        sync_soon(app, peer);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_author_can_sign() {
        let key = iroh::SecretKey::generate();
        let id = hex::encode(key.public().as_bytes());
        let p = r#"{"id":"1"}"#.to_string();
        let good = Signed { s: Some(hex::encode(key.sign(p.as_bytes()).to_bytes())), p: p.clone() };
        assert!(verified(&good, &id));
        assert!(!verified(&Signed { p: r#"{"id":"2"}"#.into(), s: good.s.clone() }, &id));
        assert!(!verified(&good, &hex::encode(iroh::SecretKey::generate().public().as_bytes())));
        assert!(!verified(&Signed { p, s: None }, &id));
    }

    #[test]
    fn member_lists_are_cleaned() {
        let id = "ab".repeat(32);
        let m = |id: &str| Member { id: id.into(), name: "A\u{7}".into() };
        let out = clean_members(vec![m(&id), m(&id), m("nonsense")]);
        assert_eq!(out, [Member { id, name: "A".into() }]);
    }
}
