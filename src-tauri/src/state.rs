use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::discovery::LanStatus;
use crate::friends::Friend;
use crate::messages::{Message, Rates};
use crate::protocol::Session;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub device_name: String,
    pub download_path: String,
    pub port: u16,
    /// Accept without asking: LAN devices / online friends, set separately.
    pub auto_accept_lan: bool,
    pub auto_accept_online: bool,
    /// Own profile picture, shown to friends (hash in `media/`).
    pub avatar: Option<String>,
    /// Close friends may send without being asked.
    pub auto_accept_close: bool,
    /// Pre-2.1 single switch; migrated into both fields on load.
    #[serde(skip_serializing)]
    pub auto_accept: Option<bool>,
    /// Over the internet only friends can reach this device; strangers are refused before anyone is asked.
    pub friends_only: bool,
    /// Also talk to versions before 1.2, whose LAN transfers are not encrypted. Off by default.
    pub lan_allow_old: bool,
    /// Devices added by address, for networks that keep devices from finding each other.
    pub lan_hosts: Vec<String>,
    pub speed_limit_lan_mbps: f64,
    pub speed_limit_online_mbps: f64,
    pub minimize_to_tray: bool,
    /// "Send with Giga-Share" entry in the file manager / Explorer context menu.
    pub context_menu: bool,
    /// Desktop: bring the window up for requests and calls, and also for messages.
    pub open_on_request: bool,
    pub open_on_message: bool,
    /// Tell the others that their messages have been read.
    pub read_receipts: bool,
    /// Sending to several devices at once: they pass parts on to each other.
    pub swarm_help: bool,
    /// The first-start setup is done. Settings saved by earlier versions count as done.
    #[serde(default = "yes")]
    pub setup_done: bool,
}

fn yes() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            device_name: default_device_name(),
            download_path: default_download_dir().to_string_lossy().into_owned(),
            port: 52526,
            auto_accept_lan: false,
            auto_accept_online: false,
            auto_accept_close: true,
            avatar: None,
            auto_accept: None,
            friends_only: true,
            lan_allow_old: false,
            lan_hosts: Vec::new(),
            speed_limit_lan_mbps: 0.0,
            speed_limit_online_mbps: 0.0,
            minimize_to_tray: true,
            context_menu: true,
            open_on_request: true,
            open_on_message: false,
            read_receipts: true,
            swarm_help: true,
            setup_done: false,
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Peer {
    pub id: String,
    pub name: String,
    pub ip: String,
    pub port: u16,
    pub device_type: String,
    pub os_type: String,
    /// iroh EndpointId (hex) when the peer's P2P node is up; enables one-tap friend pairing.
    pub p2p_id: Option<String>,
    /// Port of its encrypted endpoint (since 1.2). Without it only plain TCP is possible.
    pub quic_port: Option<u16>,
}

pub struct PeerEntry {
    pub peer: Peer,
    pub seen: Instant,
    /// Last hello from exactly `peer.ip` (devices can have several addresses).
    pub ip_seen: Instant,
}

pub struct AppState {
    pub config_dir: PathBuf,
    /// Seals what is kept on disk.
    pub vault: crate::secure::Vault,
    /// Random per-process id, used by discovery to ignore our own broadcasts.
    pub instance_id: String,
    pub settings: RwLock<Settings>,
    pub peers: Mutex<HashMap<String, PeerEntry>>,
    pub friends: Mutex<Vec<Friend>>,
    /// Incoming transfers waiting for the user to accept/reject.
    pub pending: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    pub cancels: Mutex<HashMap<String, CancellationToken>>,
    /// Open transfer requests and running transfers (as sent to the UI), so a UI that
    /// starts later (window recreated from the tray, Android activity restarted) sees them.
    pub requests: Mutex<Vec<serde_json::Value>>,
    pub active: Mutex<HashMap<String, serde_json::Value>>,
    pub router: tokio::sync::OnceCell<iroh::protocol::Router>,
    pub p2p_error: Mutex<Option<String>>,
    pub p2p_online: AtomicBool,
    pub lan_status: Mutex<LanStatus>,
    /// Wakes the discovery loop for an immediate search.
    pub scan: Mutex<Option<std::sync::mpsc::Sender<()>>>,
    pub messages: Mutex<Vec<Message>>,
    pub rates: Mutex<Rates>,
    /// Friends with a request on its way.
    pub asking: Mutex<HashSet<String>>,
    /// Accepted incoming transfers that can continue on a new connection.
    pub sessions: Mutex<HashMap<String, Session>>,
    pub busy_parts: Mutex<HashSet<PathBuf>>,
    pub friend_requests: Mutex<Vec<serde_json::Value>>,
    pub lan_error: Mutex<Option<String>>,
    pub lan_server: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    /// Files passed on the command line before the UI was ready.
    pub cli_files: Mutex<Vec<String>>,
    pub frontend_ready: AtomicBool,
    /// UI language (en/de/tr) for notifications.
    pub lang: Mutex<String>,
    /// Android: false while the screen is off; the search slows down then.
    pub screen_on: AtomicBool,
    /// This is a television (Android TV).
    pub tv: AtomicBool,
    pub swarms: Mutex<HashMap<String, std::sync::Arc<crate::swarm::Swarm>>>,
    pub mesh: crate::mesh::Mesh,
    pub calls: crate::call::Calls,
}

impl AppState {
    pub fn new(config_dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&config_dir);
        let file = config_dir.join("settings.json");
        let mut settings: Settings = read_json(&file).unwrap_or_else(|| {
            // An identity without saved settings is an older installation, not a new one.
            let new = Settings { setup_done: config_dir.join("p2p.key").exists(), ..Settings::default() };
            // Written at once, so that a setup left halfway comes back next time.
            if !new.setup_done && !file.exists() {
                let _ = write_json(&file, &new);
            }
            new
        });
        if let Some(v) = settings.auto_accept.take() {
            settings.auto_accept_lan = v;
            settings.auto_accept_online = v;
        }
        let vault = crate::secure::Vault::load(&config_dir, portable_config_dir().is_none());
        for name in ["friends.json", "messages.json"] {
            vault.seal_existing(&config_dir.join(name));
        }
        let friends: Vec<Friend> = vault.read_json(&config_dir.join("friends.json")).unwrap_or_default();
        let messages: Vec<Message> = vault.read_json(&config_dir.join("messages.json")).unwrap_or_default();
        let mesh = crate::mesh::Mesh::load(&config_dir, vault.clone());
        Self {
            config_dir,
            vault,
            instance_id: uuid::Uuid::new_v4().simple().to_string(),
            settings: RwLock::new(settings),
            peers: Mutex::new(HashMap::new()),
            friends: Mutex::new(friends),
            pending: Mutex::new(HashMap::new()),
            cancels: Mutex::new(HashMap::new()),
            requests: Mutex::new(Vec::new()),
            active: Mutex::new(HashMap::new()),
            router: tokio::sync::OnceCell::new(),
            p2p_error: Mutex::new(None),
            p2p_online: AtomicBool::new(false),
            lan_status: Mutex::default(),
            scan: Mutex::new(None),
            messages: Mutex::new(messages),
            rates: Mutex::default(),
            asking: Mutex::default(),
            sessions: Mutex::default(),
            busy_parts: Mutex::default(),
            friend_requests: Mutex::default(),
            lan_error: Mutex::new(None),
            lan_server: Mutex::new(None),
            cli_files: Mutex::new(Vec::new()),
            frontend_ready: AtomicBool::new(false),
            lang: Mutex::new("en".into()),
            screen_on: AtomicBool::new(true),
            tv: AtomicBool::new(false),
            swarms: Mutex::default(),
            mesh,
            calls: Default::default(),
        }
    }

    pub fn settings(&self) -> Settings {
        self.settings.read().unwrap().clone()
    }

    pub fn friend(&self, id: &str) -> Option<Friend> {
        self.friends.lock().unwrap().iter().find(|f| f.id == id).cloned()
    }

    /// The device with this P2P id, if it is on our network right now.
    pub fn nearby(&self, id: &str) -> Option<Peer> {
        self.peers.lock().unwrap().values().find(|e| e.peer.p2p_id.as_deref() == Some(id)).map(|e| e.peer.clone())
    }

    /// Rate limit: at most `max` times per `per` for `key`.
    pub fn allow(&self, key: &str, max: usize, per: Duration) -> bool {
        self.rates.lock().unwrap().allow(key, max, per)
    }

    pub fn save_settings(&self, s: Settings) -> Result<(), String> {
        write_json(&self.config_dir.join("settings.json"), &s)?;
        *self.settings.write().unwrap() = s;
        Ok(())
    }

    pub fn save_friends(&self, friends: &[Friend]) -> Result<(), String> {
        self.vault.write_json(&self.config_dir.join("friends.json"), &friends)
    }
}

pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Overrides for running several instances side by side while developing. Ignored in release builds.
pub fn dev_var(name: &str) -> Option<String> {
    if cfg!(debug_assertions) { std::env::var(name).ok() } else { None }
}

/// Writes a file only this user can read.
pub fn write_private(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        opts.mode(0o600);
        if path.exists() {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
    }
    opts.open(path)?.write_all(data)
}

/// Write via temp file + rename so a crash never leaves a half-written config.
pub fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    let data = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    write_private(&tmp, &data).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// `portable.marker` next to the executable keeps config beside the exe.
pub fn portable_config_dir() -> Option<PathBuf> {
    if let Some(d) = dev_var("GIGASHARE_CONFIG_DIR") {
        return Some(d.into());
    }
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    dir.join("portable.marker").exists().then(|| dir.join("config"))
}

pub fn os_type() -> &'static str {
    match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "macos",
        "android" => "android",
        "ios" => "ios",
        _ => "linux",
    }
}

pub fn device_type(tv: bool) -> &'static str {
    match os_type() {
        "android" if tv => "tv",
        "android" | "ios" => "mobile",
        _ => "desktop",
    }
}

fn default_device_name() -> String {
    #[cfg(target_os = "android")]
    if let Ok(prop) = std::fs::read_to_string("/system/build.prop") {
        if let Some(m) = prop.lines().find_map(|l| l.strip_prefix("ro.product.model=")) {
            return m.trim().to_string();
        }
    }
    hostname::get()
        .ok()
        .map(|h| h.to_string_lossy().trim().to_string())
        .filter(|h| !h.is_empty() && h != "localhost")
        .unwrap_or_else(|| format!("Giga-Share {}", std::env::consts::OS))
}

fn default_download_dir() -> PathBuf {
    if cfg!(target_os = "android") {
        return PathBuf::from("/storage/emulated/0/Download/Giga-Share");
    }
    dirs::download_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("Giga-Share")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_is_only_for_new_installations() {
        let dir = std::env::temp_dir().join(format!("gs-state-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!AppState::new(dir.clone()).settings().setup_done);
        // Left halfway, it is asked again.
        std::fs::write(dir.join("p2p.key"), b"x").unwrap();
        assert!(!AppState::new(dir.clone()).settings().setup_done);
        std::fs::write(dir.join("settings.json"), r#"{"port": 52530}"#).unwrap();
        assert!(AppState::new(dir.clone()).settings().setup_done);
        std::fs::remove_file(dir.join("settings.json")).unwrap();
        assert!(AppState::new(dir.clone()).settings().setup_done);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn old_auto_accept_migrates_to_both() {
        let dir = std::env::temp_dir().join(format!("gs-state-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("settings.json"), r#"{"auto_accept": true, "port": 52530}"#).unwrap();
        let s = AppState::new(dir.clone()).settings();
        assert!(s.auto_accept_lan && s.auto_accept_online && s.auto_accept.is_none());
        assert_eq!(s.port, 52530);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
