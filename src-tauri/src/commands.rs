use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager, State};

use crate::friends::{self, Friend, Link};
use crate::messages::{self, Message};
use crate::p2p::{self, P2pStatus};
#[cfg(target_os = "android")]
use crate::protocol::FileEntry;
use crate::protocol::{collect_files, LocalFile};
use crate::state::{AppState, Peer, Settings};
use crate::{desktop, discovery, transfer};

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
    std::fs::create_dir_all(&path).map_err(|e| format!("Download folder: {e}"))?;
    settings.download_path = path;

    let old = state.settings();
    if old.context_menu != settings.context_menu {
        desktop::set_context_menu(settings.context_menu)?;
    }
    state.save_settings(settings.clone())?;
    if old.lan_hosts != settings.lan_hosts || old.device_name != settings.device_name {
        discovery::scan_now(&app);
    }
    if old.port != settings.port || old.lan_encrypted_only != settings.lan_encrypted_only {
        transfer::restart_server(&app);
    }
    #[cfg(target_os = "android")]
    if old.minimize_to_tray != settings.minimize_to_tray {
        crate::android::service(&app);
    }
    Ok(settings)
}

/// Opening and walking files can take a while: keep it off the async workers.
async fn open_files(app: &AppHandle, paths: Vec<String>) -> Result<Vec<LocalFile>, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || resolve_files(&app, paths)).await.map_err(|e| e.to_string())?
}

/// `peer` is the instance id of a nearby device.
#[tauri::command]
pub async fn send_lan(app: AppHandle, peer: String, paths: Vec<String>) -> Result<String, String> {
    let files = open_files(&app, paths).await?;
    transfer::send(app, &peer, files)
}

#[tauri::command]
pub async fn send_online(app: AppHandle, friend_id: String, paths: Vec<String>) -> Result<String, String> {
    let files = open_files(&app, paths).await?;
    p2p::send_to_friend(app, &friend_id, files)
}

#[tauri::command]
pub fn scan_now(app: AppHandle) {
    discovery::scan_now(&app);
}

#[tauri::command]
pub fn send_message(app: AppHandle, peer: String, text: String) -> Result<Message, String> {
    messages::send(&app, &peer, &text)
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
    if name.is_empty() {
        return Err("Name cannot be empty".into());
    }
    let mut list = state.friends.lock().unwrap();
    let f = list.iter_mut().find(|f| f.id == id).ok_or("Unknown friend")?;
    f.display_name = name;
    state.save_friends(&list)
}

#[tauri::command]
pub fn create_text_file(app: AppHandle, text: String) -> Result<String, String> {
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("text");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let path = dir.join(format!("Text {secs}.txt"));
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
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
fn resolve_files(_app: &AppHandle, paths: Vec<String>) -> Result<Vec<LocalFile>, String> {
    collect_files(&paths)
}

/// Android pickers return `content://` URIs. Normal files are sent straight from the provider;
/// only what cannot be read that way (cloud documents, streams) is copied into the cache first.
#[cfg(target_os = "android")]
fn resolve_files(app: &AppHandle, paths: Vec<String>) -> Result<Vec<LocalFile>, String> {
    use std::io::{Read, Seek};
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("outgoing");
    let mut out = Vec::new();
    for p in paths {
        if !p.starts_with("content://") {
            out.extend(collect_files(&[p])?);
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
            out.push(LocalFile { path: p.into(), entry: FileEntry { name, size }, handle: Some(std::sync::Arc::new(src)) });
            continue;
        }
        let dest = dir.join(uuid::Uuid::new_v4().simple().to_string()).join(name);
        std::fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
        let mut copy = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
        std::io::copy(&mut src, &mut copy).map_err(|e| e.to_string())?;
        out.extend(collect_files(&[dest.to_string_lossy().into_owned()])?);
    }
    Ok(out)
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
