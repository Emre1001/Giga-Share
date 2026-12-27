use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager, State};

use crate::friends::{self, Friend, Link};
use crate::mesh::{self, Group, Member};
use crate::messages::{self, Kind, Message};
use crate::p2p::{self, P2pStatus};
use crate::protocol::{collect_files, Bundle};
#[cfg(target_os = "android")]
use crate::protocol::{FileEntry, LocalFile};
use crate::state::{AppState, Peer, Settings};
use crate::swarm;
use crate::{desktop, discovery, transfer};
use base64::Engine;
use std::sync::Arc;

#[derive(Serialize)]
pub struct Bootstrap {
    settings: Settings,
    peers: Vec<Peer>,
    friends: Vec<Friend>,
    p2p: P2pStatus,
    lan_error: Option<String>,
    lan: discovery::LanStatus,
    messages: Vec<Message>,
    friend_requests: Vec<serde_json::Value>,
    os: &'static str,
    version: String,
    /// Files from `--send` / "Open with" that arrived before the UI was ready.
    cli_files: Vec<String>,
    /// How this install updates itself: "nsis", "appimage", "android" or "manual" (portable, deb, rpm).
    update_kind: &'static str,
    /// Open requests and running transfers, for a UI that starts after they began.
    requests: Vec<serde_json::Value>,
    active: Vec<serde_json::Value>,
    groups: Vec<Group>,
    stickers: Vec<Sticker>,
    /// A call that is ringing or running.
    call: Option<serde_json::Value>,
    /// Our own P2P id, once the node is up.
    my_id: Option<String>,
    /// Running on a television.
    tv: bool,
}

fn update_kind() -> &'static str {
    match crate::state::os_type() {
        "android" => "android",
        "windows" if crate::state::portable_config_dir().is_none() => "nsis",
        "linux" if std::env::var_os("APPIMAGE").is_some() => "appimage",
        _ => "manual",
    }
}

/// Opens the GitHub release page (installs that cannot update themselves).
#[tauri::command]
pub fn open_releases() -> Result<(), String> {
    tauri_plugin_opener::open_url("https://github.com/Emre1001/Giga-Share/releases/latest", None::<&str>).map_err(|e| e.to_string())
}

/// Single call that returns everything the UI needs, and marks it ready for live events.
#[tauri::command]
pub fn frontend_ready(app: AppHandle, state: State<AppState>) -> Bootstrap {
    state.frontend_ready.store(true, Ordering::SeqCst);
    Bootstrap {
        settings: state.settings(),
        peers: discovery::peers(&app),
        friends: state.friends.lock().unwrap().clone(),
        p2p: p2p::status(&app),
        lan_error: state.lan_error.lock().unwrap().clone(),
        lan: discovery::status(&app),
        messages: state.messages.lock().unwrap().clone(),
        friend_requests: state.friend_requests.lock().unwrap().clone(),
        os: crate::state::os_type(),
        version: app.package_info().version.to_string(),
        cli_files: std::mem::take(&mut *state.cli_files.lock().unwrap()),
        update_kind: update_kind(),
        requests: state.requests.lock().unwrap().clone(),
        active: state.active.lock().unwrap().values().cloned().collect(),
        groups: state.mesh.groups(),
        stickers: stickers(&state),
        call: state.calls.info(),
        my_id: state.router.get().map(|r| hex::encode(r.endpoint().id().as_bytes())),
        tv: state.tv.load(Ordering::SeqCst),
    }
}

#[tauri::command]
pub fn update_settings(app: AppHandle, state: State<AppState>, mut settings: Settings) -> Result<Settings, String> {
    settings.device_name = crate::protocol::clean_text(&settings.device_name, 40);
    if settings.device_name.is_empty() {
        return Err("Device name cannot be empty".into());
    }
    if settings.port < 1024 || settings.port == discovery::PORT {
        return Err(format!("Port must be 1024–65535 and not {}", discovery::PORT));
    }
    settings.lan_hosts = settings.lan_hosts.iter().map(|h| h.trim().to_string()).filter(|h| !h.is_empty()).take(32).collect();
    if let Some(bad) = settings.lan_hosts.iter().find(|h| discovery::parse_host(h).is_none()) {
        return Err(format!("{bad} is not an address in a local network"));
    }
    settings.speed_limit_lan_mbps = settings.speed_limit_lan_mbps.max(0.0);
    settings.speed_limit_online_mbps = settings.speed_limit_online_mbps.max(0.0);
    let path = settings.download_path.trim().to_string();
    let old = state.settings();
    if path != old.download_path {
        // An existing folder passes create_dir_all even when nothing can be written into it (Android).
        std::fs::create_dir_all(&path).map_err(|e| format!("Download folder: {e}"))?;
        let probe = std::path::Path::new(&path).join(".gigashare-write-test");
        std::fs::write(&probe, b"ok").map_err(|e| format!("Download folder: {e}"))?;
        let _ = std::fs::remove_file(&probe);
    }
    settings.download_path = path;

    if old.context_menu != settings.context_menu {
        desktop::set_context_menu(settings.context_menu)?;
    }
    state.save_settings(settings.clone())?;
    if old.lan_hosts != settings.lan_hosts || old.device_name != settings.device_name {
        discovery::scan_now(&app);
    }
    if old.port != settings.port || old.lan_allow_old != settings.lan_allow_old {
        transfer::restart_server(&app);
    }
    #[cfg(target_os = "android")]
    if old.minimize_to_tray != settings.minimize_to_tray {
        crate::android::service(&app);
    }
    Ok(settings)
}

/// Opening and walking files can take a while: keep it off the async workers.
async fn open_files(app: &AppHandle, paths: Vec<String>) -> Result<Bundle, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || resolve_files(&app, paths)).await.map_err(|e| e.to_string())?
}

/// What the tray shows for a selected path.
#[derive(Serialize)]
pub struct PathInfo {
    name: String,
    folder: bool,
    files: usize,
    size: u64,
}

/// One entry per path, `null` for what cannot be read.
#[tauri::command]
pub async fn describe_paths(paths: Vec<String>) -> Vec<Option<PathInfo>> {
    let look = move || paths.iter().map(|p| describe(p)).collect();
    tauri::async_runtime::spawn_blocking(look).await.unwrap_or_default()
}

fn describe(p: &str) -> Option<PathInfo> {
    #[cfg(target_os = "android")]
    if p.starts_with("content://") {
        if !is_tree(p) {
            return Some(PathInfo { name: crate::android::display_name(p)?, folder: false, files: 1, size: 0 });
        }
        let list = crate::android::list_tree(p).ok()?;
        let files = list.iter().filter(|e| !e.dir);
        let size = files.clone().map(|e| e.size.max(0) as u64).sum();
        return Some(PathInfo { name: tree_name(p), folder: true, files: files.count(), size });
    }
    let path = std::path::Path::new(p);
    let folder = path.is_dir();
    let b = collect_files(&[p.to_string()]).ok()?;
    Some(PathInfo { name: path.file_name()?.to_string_lossy().into_owned(), folder, files: b.files.len(), size: b.size() })
}

/// `peer` is the instance id of a nearby device.
#[tauri::command]
pub async fn send_lan(app: AppHandle, peer: String, paths: Vec<String>) -> Result<String, String> {
    let files = open_files(&app, paths).await?;
    transfer::send(app, &peer, Arc::new(files), None)
}

#[tauri::command]
pub async fn send_online(app: AppHandle, friend_id: String, paths: Vec<String>) -> Result<String, String> {
    let files = open_files(&app, paths).await?;
    let (id, name, via) = p2p::target_of(&app, &friend_id)?;
    p2p::send_files(app, id, name, via, Arc::new(files), None)
}

/// One receiver of `send_many`: `lan:<instance id>` or `friend:<p2p id>`, and what it gets.
#[derive(Deserialize)]
pub struct Delivery {
    target: String,
    paths: Vec<String>,
}

#[derive(Serialize)]
pub struct Sent {
    target: String,
    id: Option<String>,
    error: Option<String>,
}

enum Route {
    /// Encrypted endpoint: can take part in a group send.
    P2p(swarm::Target),
    /// A version before 1.2 on the LAN.
    Old(String),
}

fn route(app: &AppHandle, target: &str) -> Result<Route, String> {
    let (kind, id) = target.split_once(':').ok_or("Unknown friend")?;
    if kind == "p2p" {
        // A member of one of our groups, who need not be a friend.
        let state = app.state::<AppState>();
        let near = state.nearby(id);
        let name = state.friend(id).map(|f| f.display_name).or_else(|| near.as_ref().map(|p| p.name.clone())).or_else(|| state.mesh.member_name(id)).ok_or("Unknown friend")?;
        let via = if near.is_some() { crate::protocol::Via::Lan } else { crate::protocol::Via::Online };
        return Ok(Route::P2p(swarm::Target { p2p_id: id.to_string(), name, via }));
    }
    if kind == "friend" {
        let (p2p_id, name, via) = p2p::target_of(app, id)?;
        return Ok(Route::P2p(swarm::Target { p2p_id, name, via }));
    }
    let peer = app.state::<AppState>().peers.lock().unwrap().get(id).map(|e| e.peer.clone()).ok_or("Device went offline")?;
    match (peer.p2p_id, peer.quic_port) {
        (Some(p2p_id), Some(_)) => Ok(Route::P2p(swarm::Target { p2p_id, name: peer.name, via: crate::protocol::Via::Lan })),
        _ => Ok(Route::Old(id.to_string())),
    }
}

/// Several receivers at once, each with its own selection. Those that get the same selection help each other.
#[tauri::command]
pub async fn send_many(app: AppHandle, group: String, deliveries: Vec<Delivery>) -> Result<Vec<Sent>, String> {
    if deliveries.is_empty() || deliveries.len() > 64 || group.len() > 64 {
        return Err("Nothing to send".into());
    }
    let mut sets: Vec<(Vec<String>, Vec<String>)> = Vec::new();
    for d in deliveries {
        match sets.iter_mut().find(|(paths, _)| *paths == d.paths) {
            Some((_, targets)) => targets.push(d.target),
            None => sets.push((d.paths, vec![d.target])),
        }
    }
    let mut out = Vec::new();
    for (paths, targets) in sets {
        let what = match open_files(&app, paths).await {
            Ok(w) => Arc::new(w),
            Err(e) => {
                out.extend(targets.into_iter().map(|target| Sent { target, id: None, error: Some(e.clone()) }));
                continue;
            }
        };
        let mut together: Vec<(String, swarm::Target)> = Vec::new();
        for target in targets {
            let res = match route(&app, &target) {
                Ok(Route::P2p(t)) => {
                    together.push((target, t));
                    continue;
                }
                Ok(Route::Old(peer)) => transfer::send(app.clone(), &peer, what.clone(), Some(group.clone())),
                Err(e) => Err(e),
            };
            let (id, error) = res.map_or_else(|e| (None, Some(e)), |id| (Some(id), None));
            out.push(Sent { target, id, error });
        }
        // A group send needs at least two; alone it is an ordinary transfer (which can resume across restarts).
        if together.len() == 1 {
            let (target, t) = together.remove(0);
            let res = p2p::send_files(app.clone(), t.p2p_id, t.name, t.via, what.clone(), Some(group.clone()));
            let (id, error) = res.map_or_else(|e| (None, Some(e)), |id| (Some(id), None));
            out.push(Sent { target, id, error });
        } else if !together.is_empty() {
            let (names, peers): (Vec<String>, Vec<swarm::Target>) = together.into_iter().unzip();
            match swarm::send(&app, peers, what.clone(), group.clone()) {
                Ok(ids) => out.extend(names.into_iter().zip(ids).map(|(target, id)| Sent { target, id: Some(id), error: None })),
                Err(e) => out.extend(names.into_iter().map(|target| Sent { target, id: None, error: Some(e.clone()) })),
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn scan_now(app: AppHandle) {
    discovery::scan_now(&app);
}

/// Sticker or recording, as base64.
#[derive(Deserialize)]
pub struct NewMedia {
    data: String,
    mime: String,
    #[serde(default)]
    ms: u64,
    #[serde(default)]
    peaks: Vec<u8>,
}

fn decode(data: &str) -> Result<Vec<u8>, String> {
    if data.len() > messages::MAX_VOICE / 3 * 4 + 8 {
        return Err("This sticker or recording is too large".into());
    }
    base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| "Bad data".to_string())
}

#[tauri::command]
pub async fn send_message(app: AppHandle, peer: String, kind: Kind, text: String, reply: Option<String>, media: Option<NewMedia>) -> Result<Message, String> {
    let media = match media {
        Some(m) => Some((decode(&m.data)?, m.mime, m.ms, m.peaks)),
        None => None,
    };
    messages::send(&app, &peer, messages::New { kind, text, reply, media })
}

/// Sends a sticker we already have.
#[tauri::command]
pub async fn send_sticker(app: AppHandle, peer: String, hash: String, reply: Option<String>) -> Result<Message, String> {
    let state = app.state::<AppState>();
    let path = messages::media_path(&state, &hash).ok_or("The file is no longer there")?;
    let bytes = state.vault.read(&path).ok_or("The file is no longer there")?;
    let mime = image_type(&bytes).ok_or("Bad data")?.to_string();
    messages::send(&app, &peer, messages::New { kind: Kind::Sticker, text: String::new(), reply, media: Some((bytes, mime, 0, Vec::new())) })
}

#[tauri::command]
pub fn react(app: AppHandle, peer: String, target: String, emoji: String) -> Result<(), String> {
    messages::react(&app, &peer, &target, &emoji)
}

/// The bytes of a sticker or voice message.
#[tauri::command]
pub async fn media(app: AppHandle, hash: String) -> Result<tauri::ipc::Response, String> {
    let state = app.state::<AppState>();
    let path = messages::media_path(&state, &hash).ok_or("The file is no longer there")?;
    let bytes = state.vault.read(&path).ok_or("The file is no longer there")?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Sticker {
    hash: String,
    mime: String,
}

fn stickers(state: &AppState) -> Vec<Sticker> {
    state.vault.read_json(&state.config_dir.join("stickers.json")).unwrap_or_default()
}

pub(crate) fn image_type(b: &[u8]) -> Option<&'static str> {
    match b {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// Adds a sticker to the own collection: new bytes, or (`hash`) one that came in a message.
#[tauri::command]
pub fn sticker_add(state: State<AppState>, data: Option<String>, hash: Option<String>) -> Result<Vec<Sticker>, String> {
    let bytes = match (data, &hash) {
        (Some(d), _) => decode(&d)?,
        (None, Some(h)) => state.vault.read(&messages::media_path(&state, h).ok_or("Bad data")?).ok_or("The file is no longer there")?,
        _ => return Err("Bad data".into()),
    };
    if bytes.len() > messages::MAX_STICKER {
        return Err("This sticker or recording is too large".into());
    }
    let mime = image_type(&bytes).ok_or("Bad data")?.to_string();
    let hash = messages::save_media(&state, &bytes)?;
    let mut list = stickers(&state);
    list.retain(|s| s.hash != hash);
    list.insert(0, Sticker { hash, mime });
    list.truncate(200);
    state.vault.write_json(&state.config_dir.join("stickers.json"), &list)?;
    Ok(list)
}

#[tauri::command]
pub fn sticker_remove(state: State<AppState>, hash: String) -> Result<Vec<Sticker>, String> {
    let mut list = stickers(&state);
    list.retain(|s| s.hash != hash);
    state.vault.write_json(&state.config_dir.join("stickers.json"), &list)?;
    Ok(list)
}

#[tauri::command]
pub fn create_group(app: AppHandle, name: String, members: Vec<Member>) -> Result<Group, String> {
    mesh::create(&app, &name, members)
}

#[tauri::command]
pub fn mark_read(app: AppHandle, peer: String) {
    messages::mark_read(&app, &peer);
}

#[tauri::command]
pub fn delete_chat(app: AppHandle, peer: String) {
    messages::delete_chat(&app, &peer);
}

/// Links in messages open in the browser. Only web addresses: anything else could start a program.
#[tauri::command]
pub fn open_link(url: String) -> Result<(), String> {
    let l = url.to_ascii_lowercase();
    if !(l.starts_with("https://") || l.starts_with("http://")) || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Not a web link".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// Temporary copies of things sent earlier are not kept.
pub fn clean_cache(app: &AppHandle) {
    if let Ok(dir) = app.path().app_cache_dir() {
        std::thread::spawn(move || {
            let _ = std::fs::remove_dir_all(dir.join("outgoing"));
            let old = |p: &std::path::Path| {
                p.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e.as_secs() > 24 * 3600))
            };
            for sub in ["text", "shared"] {
                for e in std::fs::read_dir(dir.join(sub)).into_iter().flatten().flatten() {
                    let p = e.path();
                    if old(&p) {
                        let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
                    }
                }
            }
        });
    }
}

#[tauri::command]
pub fn respond_transfer(app: AppHandle, id: String, accept: bool) {
    crate::desktop::respond(&app, &id, accept);
}

#[tauri::command]
pub fn cancel_transfer(app: AppHandle, id: String) {
    crate::desktop::cancel(&app, &id);
}

/// Adds the friend locally and asks them (over P2P) to add us back.
/// `code` may be a friend code or a bare hex id (nearby pairing).
#[tauri::command]
pub fn add_friend(app: AppHandle, state: State<AppState>, code: String, name: String) -> Result<Friend, String> {
    let id = friends::decode_code(&code)?;
    if state.router.get().map(|r| hex::encode(r.endpoint().id().as_bytes())) == Some(id.clone()) {
        return Err("That is your own friend code".into());
    }
    if state.friends.lock().unwrap().iter().any(|f| f.id == id) {
        return Err("Already in your friends list".into());
    }
    let named = !name.trim().is_empty();
    let friend = p2p::upsert_friend(&app, &id, &name, false, Link::Pending)?;
    tauri::async_runtime::spawn(p2p::ask_friend(app, id, !named));
    Ok(friend)
}

#[tauri::command]
pub fn check_presence(app: AppHandle) {
    p2p::check_presence(app);
}

#[tauri::command]
pub async fn hotspot_start() -> Result<crate::hotspot::HotspotInfo, String> {
    tauri::async_runtime::spawn_blocking(crate::hotspot::start_tracked).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn hotspot_stop() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(crate::hotspot::stop_tracked).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn remove_friend(state: State<AppState>, id: String) -> Result<(), String> {
    let mut list = state.friends.lock().unwrap();
    list.retain(|f| f.id != id);
    state.save_friends(&list)
}

#[tauri::command]
pub fn rename_friend(state: State<AppState>, id: String, name: String) -> Result<(), String> {
    let name = crate::protocol::clean_text(&name, 40);
    let mut list = state.friends.lock().unwrap();
    let f = list.iter_mut().find(|f| f.id == id).ok_or("Unknown friend")?;
    // No nickname: back to what they call themselves.
    f.display_name = Some(name).filter(|n| !n.is_empty()).or_else(|| f.real_name.clone()).ok_or("Name cannot be empty")?;
    state.save_friends(&list)
}

#[tauri::command]
pub fn set_close_friend(state: State<AppState>, id: String, close: bool) -> Result<(), String> {
    let mut list = state.friends.lock().unwrap();
    list.iter_mut().find(|f| f.id == id).ok_or("Unknown friend")?.close = close;
    state.save_friends(&list)
}

/// Stores a profile picture sent by the UI; `None` removes it.
fn picture(state: &AppState, data: Option<String>) -> Result<Option<String>, String> {
    let Some(data) = data else { return Ok(None) };
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).ok().filter(|b| b.len() <= crate::profile::MAX_PICTURE && image_type(b).is_some()).ok_or("Bad data")?;
    messages::save_media(state, &bytes).map(Some)
}

#[tauri::command]
pub fn set_avatar(app: AppHandle, data: Option<String>) -> Result<Settings, String> {
    let state = app.state::<AppState>();
    let mut s = state.settings();
    s.avatar = picture(&state, data)?;
    state.save_settings(s.clone())?;
    crate::profile::sync_all(&app);
    Ok(s)
}

#[tauri::command]
pub fn set_friend_photo(state: State<AppState>, id: String, data: Option<String>) -> Result<Vec<Friend>, String> {
    let photo = picture(&state, data)?;
    let mut list = state.friends.lock().unwrap();
    list.iter_mut().find(|f| f.id == id).ok_or("Unknown friend")?.photo = photo;
    state.save_friends(&list)?;
    Ok(list.clone())
}

/// Desktop: shows the file in its folder. Android: opens it.
#[tauri::command]
pub fn reveal_file(path: String) -> Result<(), String> {
    if !std::path::Path::new(&path).exists() {
        return Err("The file is no longer there".into());
    }
    #[cfg(target_os = "android")]
    {
        crate::android::open_file(&path);
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_download_folder(state: State<AppState>) -> Result<(), String> {
    let dir = state.settings().download_path;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "android")]
    {
        crate::android::open_file(&dir);
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    tauri_plugin_opener::open_path(dir, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
fn resolve_files(_app: &AppHandle, paths: Vec<String>) -> Result<Bundle, String> {
    collect_files(&paths)
}

/// A folder picked on Android: `content://…/tree/…#name` (the name is added by `MainActivity.pickFolder`).
#[cfg(target_os = "android")]
fn is_tree(p: &str) -> bool {
    p.starts_with("content://") && p.contains("/tree/")
}

#[cfg(target_os = "android")]
fn tree_name(p: &str) -> String {
    let raw = p.split_once('#').map(|x| x.1).unwrap_or_default();
    let name = percent_decode(raw);
    crate::protocol::sanitize_name(&name.replace('/', "_"))
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Folder".into())
}

#[cfg(target_os = "android")]
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| s.get(i + 1..i + 3)).flatten().and_then(|h| u8::from_str_radix(h, 16).ok());
        out.push(hex.unwrap_or(b[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Adds a picked folder. Its files are opened one after the other while sending.
#[cfg(target_os = "android")]
fn add_tree(p: &str, cache: &std::path::Path, out: &mut Bundle) -> Result<(), String> {
    let root = tree_name(p);
    for e in crate::android::list_tree(p)? {
        let name = if e.name.is_empty() { root.clone() } else { format!("{root}/{}", e.name) };
        if e.dir {
            out.dirs.push(name);
            continue;
        }
        let mtime = u64::try_from(e.mtime).ok().filter(|m| *m > 0);
        if let Ok(size) = u64::try_from(e.size) {
            out.files.push(LocalFile { path: e.uri.into(), entry: FileEntry { name, size, mtime }, handle: None });
            continue;
        }
        // The provider does not say how long it is (cloud documents): only a copy can tell.
        let dest = cache.join(uuid::Uuid::new_v4().simple().to_string());
        std::fs::create_dir_all(cache).map_err(|e| e.to_string())?;
        let mut src = crate::android::open_uri(&e.uri).map_err(|x| format!("{name}: {x}"))?;
        let mut copy = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
        let size = std::io::copy(&mut src, &mut copy).map_err(|x| format!("{name}: {x}"))?;
        out.files.push(LocalFile { path: dest, entry: FileEntry { name, size, mtime }, handle: None });
    }
    Ok(())
}

/// Android pickers return `content://` URIs. Normal files are sent straight from the provider;
/// only what cannot be read that way (cloud documents, streams) is copied into the cache first.
#[cfg(target_os = "android")]
fn resolve_files(app: &AppHandle, paths: Vec<String>) -> Result<Bundle, String> {
    use std::io::{Read, Seek};
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("outgoing");
    let mut out = Bundle::default();
    let add = |out: &mut Bundle, p: String| -> Result<(), String> {
        let b = collect_files(&[p])?;
        out.files.extend(b.files);
        out.dirs.extend(b.dirs);
        Ok(())
    };
    for p in paths {
        if !p.starts_with("content://") {
            add(&mut out, p)?;
            continue;
        }
        if is_tree(&p) {
            add_tree(&p, &dir, &mut out)?;
            continue;
        }
        let fp: FilePath = p.parse().map_err(|_| format!("Bad URI: {p}"))?;
        let mut opts = OpenOptions::new();
        opts.read(true);
        let mut src = app.fs().open(fp, opts).map_err(|e| e.to_string())?;
        // The provider's display name ("IMG_2041.jpg"); the URI's last segment is often just an id.
        let decoded = p.replace("%2F", "/").replace("%3A", ":").replace("%20", " ");
        let guess = decoded.rsplit(['/', ':']).next().filter(|n| !n.is_empty()).unwrap_or("file").to_string();
        let name = crate::android::display_name(&p).unwrap_or(guess);
        let name = crate::protocol::sanitize_name(&name)
            .and_then(|n| n.file_name().map(|f| f.to_string_lossy().into_owned()))
            .unwrap_or_else(|| "file".into());
        let size = src.metadata().ok().filter(|m| m.is_file()).map(|m| m.len()).unwrap_or(0);
        let mut probe = [0u8; 1];
        let direct = size > 0
            && src.seek(std::io::SeekFrom::Start(size - 1)).is_ok()
            && src.read(&mut probe).is_ok_and(|n| n == 1)
            && src.seek(std::io::SeekFrom::Start(0)).is_ok();
        if direct {
            let mtime = crate::protocol::millis(src.metadata().and_then(|m| m.modified()));
            out.files.push(LocalFile { path: p.into(), entry: FileEntry { name, size, mtime }, handle: Some(std::sync::Arc::new(src)) });
            continue;
        }
        let dest = dir.join(uuid::Uuid::new_v4().simple().to_string()).join(name);
        std::fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
        let mut copy = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
        std::io::copy(&mut src, &mut copy).map_err(|e| e.to_string())?;
        add(&mut out, dest.to_string_lossy().into_owned())?;
    }
    out.check()
}

#[tauri::command]
pub fn set_language(app: AppHandle, state: State<AppState>, lang: String) {
    if ["en", "de", "tr"].contains(&lang.as_str()) && *state.lang.lock().unwrap() != lang {
        *state.lang.lock().unwrap() = lang;
        // The background notification is localized too.
        #[cfg(target_os = "android")]
        crate::android::service(&app);
    }
    let _ = &app;
}
