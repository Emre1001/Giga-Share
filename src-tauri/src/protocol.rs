//! Transfer protocol shared by LAN and Online mode.
//!
//! Version 4 (since 1.2, always over the encrypted P2P endpoint):
//!
//! Sender                                   Receiver
//!   "GSH4" + u32 len + JSON Manifest  ──►
//!                                     ◄──  u8 decision (1 accept, 0 reject, 2 not enough space)
//!                                     ◄──  u32 len + JSON [Have] what is already there: length + BLAKE3 of it
//!   u32 len + JSON [u64 offset]       ──►  offsets the sender agrees with (same content so far), else 0
//!   per file: raw bytes from its offset, then BLAKE3 of the whole file  ──►
//!                                     ◄──  u8 1 (all files written and verified)
//!
//! `Manifest.session` identifies one send across connections: after a drop the sender reconnects, the
//! receiver recognises the session and continues without asking again.
//!
//! Version 3 ("GSH3", versions before 1.2): the receiver answers with bare offsets and there are no hashes.
//! It is only ever answered with offset 0, because nothing proves that an old `.part` is the same file.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::future::Future;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::state::AppState;

const MAX_JSON: u32 = 16 << 20;
const MAX_FILES: usize = 100_000;
const CHUNK: usize = 256 * 1024;
const DECISION_TIMEOUT: Duration = Duration::from_secs(120);
/// How long an interrupted download waits for the sender to come back before it counts as failed.
const RESUME_WAIT: Duration = Duration::from_secs(90);
const SESSION_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_PROMPTS: usize = 5;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FileEntry {
    /// Relative path with `/` separators.
    pub name: String,
    pub size: u64,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Manifest {
    pub sender_name: String,
    pub sender_os: String,
    pub files: Vec<FileEntry>,
    pub total_size: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub session: String,
}

#[derive(Serialize, Deserialize)]
struct Have {
    o: u64,
    h: String,
}

pub struct LocalFile {
    pub path: PathBuf,
    pub entry: FileEntry,
    /// Already opened file (Android `content://`), used instead of `path`.
    pub handle: Option<Arc<std::fs::File>>,
}

impl LocalFile {
    fn open(&self) -> std::io::Result<std::fs::File> {
        match &self.handle {
            Some(h) => h.try_clone(),
            None => std::fs::File::open(&self.path),
        }
    }
}

#[derive(Clone, Copy, Serialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Via {
    Lan,
    Online,
}

/// What a transfer can ask about the connection below it.
pub trait Link: Send + Sync {
    /// The other side ended it on purpose (as opposed to a lost network).
    fn closed(&self) -> bool;
    fn route(&self) -> Option<&'static str>;
}

/// Where an incoming connection comes from.
pub struct Source {
    /// Name we know them by; empty: use what they call themselves.
    pub peer: String,
    /// Stable identity: P2P id, or the IP address for plain TCP.
    pub key: String,
    pub peer_id: Option<String>,
    pub via: Via,
    /// In the friends list, proven by its key.
    pub known: bool,
    pub secure: bool,
    pub closed: Option<Arc<dyn Link>>,
}

/// One outgoing transfer.
pub struct Job<'a> {
    pub id: &'a str,
    pub session: &'a str,
    pub peer: &'a str,
    pub via: Via,
    pub secure: bool,
    pub proto: u8,
}

/// An error, and whether reconnecting can help.
#[derive(Debug)]
pub struct Fail {
    pub msg: String,
    pub retry: bool,
}

impl From<String> for Fail {
    fn from(msg: String) -> Self {
        Self { msg, retry: false }
    }
}
impl From<&str> for Fail {
    fn from(msg: &str) -> Self {
        Self { msg: msg.into(), retry: false }
    }
}

/// An accepted incoming transfer that may continue on a new connection.
pub struct Session {
    id: String,
    files: Vec<FileEntry>,
    done: HashMap<usize, (PathBuf, String)>,
    /// Cancelled when a newer connection continues this session.
    takeover: CancellationToken,
    touched: Instant,
}

#[derive(Serialize, Clone)]
struct StartedEvent<'a> {
    id: &'a str,
    direction: &'a str,
    peer: &'a str,
    via: Via,
    secure: bool,
    file_name: String,
    file_count: usize,
    total: u64,
}

#[derive(Serialize, Clone)]
struct ProgressEvent<'a> {
    id: &'a str,
    bytes: u64,
    total: u64,
    /// Bytes per second, smoothed.
    speed: f64,
    /// "direct" or "relay", when known.
    route: Option<&'static str>,
}

#[derive(Serialize, Clone)]
struct RequestEvent<'a> {
    id: &'a str,
    peer: &'a str,
    /// Sender's P2P id (lets the UI offer "add as friend").
    peer_id: Option<&'a str>,
    via: Via,
    known: bool,
    secure: bool,
    file_count: usize,
    total_size: u64,
    files: Vec<&'a str>,
}

#[derive(Serialize, Clone)]
struct FinishedEvent<'a> {
    id: &'a str,
    status: &'a str,
    error: Option<String>,
    path: Option<String>,
}

/// Emits `transfer_started` and remembers it for UIs that start later.
fn started(app: &AppHandle, ev: StartedEvent) {
    let v = serde_json::to_value(&ev).unwrap_or_default();
    crate::desktop::on_started(app, ev.id, v);
    let _ = app.emit("transfer_started", ev);
}

/// Shows an outgoing transfer right away, before the connection stands.
pub fn send_started(app: &AppHandle, job: &Job, files: &[LocalFile]) {
    let entries: Vec<FileEntry> = files.iter().map(|f| f.entry.clone()).collect();
    started(
        app,
        StartedEvent {
            id: job.id,
            direction: "send",
            peer: job.peer,
            via: job.via,
            secure: job.secure,
            file_name: display_name(&entries),
            file_count: entries.len(),
            total: entries.iter().map(|e| e.size).sum(),
        },
    );
}

pub fn reconnecting(app: &AppHandle, id: &str) {
    let _ = app.emit("transfer_state", serde_json::json!({ "id": id, "state": "reconnecting" }));
}

pub enum Outcome {
    Done(Option<PathBuf>),
    Rejected,
    /// The other side stopped it.
    Cancelled,
    /// A newer connection continues this transfer under the same id.
    Superseded,
}

/// Runs a transfer with cancel support and emits `transfer_finished`. Returns whether it ended in order.
pub async fn run_transfer(app: AppHandle, id: String, fut: impl Future<Output = Result<Outcome, String>>) -> bool {
    let state = app.state::<AppState>();
    let token = CancellationToken::new();
    state.cancels.lock().unwrap().insert(id.clone(), token.clone());
    let res = tokio::select! {
        r = fut => r,
        _ = token.cancelled() => Err("Cancelled".into()),
    };
    if let Ok(Outcome::Superseded) = res {
        return true;
    }
    state.cancels.lock().unwrap().remove(&id);
    state.pending.lock().unwrap().remove(&id);
    let (status, error, path) = match res {
        Ok(Outcome::Done(p)) => ("done", None, p.map(|p| p.to_string_lossy().into_owned())),
        Ok(Outcome::Rejected) => ("rejected", None, None),
        Ok(_) => ("cancelled", None, None),
        Err(_) if token.is_cancelled() => ("cancelled", None, None),
        Err(e) => ("failed", Some(e), None),
    };
    if status != "done" {
        // A cancelled or failed session must not be continued silently later.
        state.sessions.lock().unwrap().retain(|_, s| s.id != id || status == "failed");
    }
    crate::desktop::on_finished(&app, &id, status, path.as_deref());
    let _ = app.emit("transfer_finished", FinishedEvent { id: &id, status, error, path });
    matches!(status, "done" | "rejected")
}

pub fn spawn_transfer(app: AppHandle, id: String, fut: impl Future<Output = Result<Outcome, String>> + Send + 'static) {
    tauri::async_runtime::spawn(run_transfer(app, id, fut));
}

/// Characters that make a name look like something else (bidi overrides turn "gpj.exe" into "exe.jpg").
fn is_deceptive(c: char) -> bool {
    matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

/// Remote-supplied text for display: no control or direction characters, limited length.
pub fn clean_text(s: &str, max: usize) -> String {
    s.chars().filter(|c| !c.is_control() && !is_deceptive(*c)).take(max).collect::<String>().trim().to_string()
}

/// Expands directories recursively. Names keep the selected folder as top-level component.
pub fn collect_files(paths: &[String]) -> Result<Vec<LocalFile>, String> {
    fn walk(dir: &Path, prefix: &str, out: &mut Vec<LocalFile>) -> std::io::Result<()> {
        let mut entries: Vec<_> = std::fs::read_dir(dir)?.collect::<Result<_, _>>()?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let ft = e.file_type()?;
            let name = format!("{prefix}/{}", e.file_name().to_string_lossy());
            if ft.is_dir() {
                walk(&e.path(), &name, out)?;
            } else if ft.is_file() {
                out.push(LocalFile { path: e.path(), entry: FileEntry { name, size: e.metadata()?.len() }, handle: None });
            }
            // Symlinks are skipped: they can loop or point outside the selection.
        }
        Ok(())
    }

    let mut out = Vec::new();
    for p in paths {
        let path = PathBuf::from(p);
        let meta = std::fs::metadata(&path).map_err(|e| format!("{p}: {e}"))?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .ok_or_else(|| format!("{p}: invalid path"))?;
        if meta.is_dir() {
            walk(&path, &name, &mut out).map_err(|e| format!("{p}: {e}"))?;
        } else {
            out.push(LocalFile { path, entry: FileEntry { name, size: meta.len() }, handle: None });
        }
    }
    if out.is_empty() {
        return Err("Nothing to send (empty folder?)".into());
    }
    Ok(out)
}

/// Turns a remote-supplied name into a safe relative path. Trust boundary: never
/// allow absolute paths, `..`, drive prefixes or Windows-invalid characters.
pub fn sanitize_name(name: &str) -> Option<PathBuf> {
    const RESERVED: &[&str] = &[
        "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
        "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
    ];
    let mut out = PathBuf::new();
    for part in name.split(['/', '\\']) {
        if part.is_empty() || part == "." || part == ".." {
            if part == ".." {
                return None;
            }
            continue;
        }
        let mut clean: String = part
            .chars()
            .filter(|c| !is_deceptive(*c))
            .map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c })
            .collect();
        clean = clean.trim_end_matches(['.', ' ']).to_string();
        if clean.is_empty() {
            return None;
        }
        let stem = clean.split('.').next().unwrap_or("").to_lowercase();
        if RESERVED.contains(&stem.as_str()) {
            clean.insert(0, '_');
        }
        out.push(clean);
    }
    let only_normal = out.components().all(|c| matches!(c, Component::Normal(_)));
    (only_normal && out.components().next().is_some()).then_some(out)
}

/// `file.txt` → `file (1).txt` if taken.
fn unique_path(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (1..)
        .map(|i| path.with_file_name(format!("{stem} ({i}){ext}")))
        .find(|p| !p.exists())
        .unwrap()
}

async fn write_json<W: AsyncWrite + Unpin, T: Serialize>(w: &mut W, v: &T) -> Result<(), Fail> {
    let data = serde_json::to_vec(v).map_err(|e| e.to_string())?;
    if data.len() > MAX_JSON as usize {
        return Err("Too many files for one transfer. Send them in parts or as an archive.".into());
    }
    w.write_u32(data.len() as u32).await.map_err(net)?;
    w.write_all(&data).await.map_err(net)?;
    w.flush().await.map_err(net)
}

async fn read_json<R: AsyncRead + Unpin, T: serde::de::DeserializeOwned>(r: &mut R) -> Result<T, Fail> {
    let len = r.read_u32().await.map_err(net)?;
    if len > MAX_JSON {
        return Err("Protocol error: message too large".into());
    }
    // Grow with what really arrives: a stranger's length field must not allocate memory.
    let mut buf = Vec::new();
    (&mut *r).take(len as u64).read_to_end(&mut buf).await.map_err(net)?;
    if buf.len() != len as usize {
        return Err(net(std::io::ErrorKind::UnexpectedEof.into()));
    }
    serde_json::from_slice(&buf).map_err(|e| format!("Protocol error: {e}").into())
}

fn net(e: std::io::Error) -> Fail {
    let msg = match e.kind() {
        std::io::ErrorKind::UnexpectedEof => "Connection closed by peer".into(),
        _ => format!("Connection lost: {e}"),
    };
    Fail { msg, retry: true }
}

struct Progress<'a> {
    app: &'a AppHandle,
    id: &'a str,
    link: Option<&'a dyn Link>,
    total: u64,
    done: u64,
    last_emit: Instant,
    last_bytes: u64,
    speed: f64,
    last_native: Instant,
}

impl<'a> Progress<'a> {
    fn new(app: &'a AppHandle, id: &'a str, link: Option<&'a dyn Link>, total: u64, done: u64) -> Self {
        let now = Instant::now();
        let p = Self { app, id, link, total, done, last_emit: now, last_bytes: done, speed: 0.0, last_native: now };
        p.emit();
        p
    }

    fn add(&mut self, n: u64) {
        self.done += n;
        let dt = self.last_emit.elapsed().as_secs_f64();
        if dt >= 0.2 {
            let inst = (self.done - self.last_bytes) as f64 / dt;
            self.speed = if self.speed == 0.0 { inst } else { self.speed * 0.7 + inst * 0.3 };
            self.last_bytes = self.done;
            self.last_emit = Instant::now();
            self.emit();
        }
        if self.last_native.elapsed() >= Duration::from_secs(1) {
            self.last_native = Instant::now();
            crate::desktop::on_progress(self.app, self.id, self.done, self.total, self.speed);
        }
    }

    fn emit(&self) {
        let route = self.link.and_then(|l| l.route());
        let _ = self.app.emit("transfer_progress", ProgressEvent { id: self.id, bytes: self.done, total: self.total, speed: self.speed, route });
    }
}

/// Token-bucket-ish limiter: sleeps whenever we are ahead of the allowed rate.
struct Limiter {
    bytes_per_sec: f64,
    start: Instant,
    bytes: u64,
}

impl Limiter {
    fn new(mbps: f64) -> Self {
        Self { bytes_per_sec: mbps * 1_000_000.0 / 8.0, start: Instant::now(), bytes: 0 }
    }

    async fn wait(&mut self, n: usize) {
        if self.bytes_per_sec <= 0.0 {
            return;
        }
        self.bytes += n as u64;
        let due = Duration::from_secs_f64(self.bytes as f64 / self.bytes_per_sec);
        if let Some(ahead) = due.checked_sub(self.start.elapsed()) {
            tokio::time::sleep(ahead).await;
        }
    }
}

fn speed_limit(app: &AppHandle, via: Via) -> f64 {
    let s = app.state::<AppState>().settings();
    match via {
        Via::Lan => s.speed_limit_lan_mbps,
        Via::Online => s.speed_limit_online_mbps,
    }
}

fn display_name(files: &[FileEntry]) -> String {
    match files {
        [one] => one.name.rsplit('/').next().unwrap_or(&one.name).to_string(),
        _ => {
            // A single dropped folder shows as the folder name.
            let top = files[0].name.split('/').next().unwrap_or("");
            if files.iter().all(|f| f.name.starts_with(&format!("{top}/"))) {
                top.to_string()
            } else {
                format!("{} files", files.len())
            }
        }
    }
}

/// BLAKE3 of the first `len` bytes; `None` if the file is shorter.
fn hash_prefix(mut f: std::fs::File, len: u64) -> std::io::Result<Option<blake3::Hasher>> {
    use std::io::{Read, Seek};
    f.seek(std::io::SeekFrom::Start(0))?;
    let mut h = blake3::Hasher::new();
    let mut buf = vec![0u8; CHUNK];
    let mut left = len;
    while left > 0 {
        let want = left.min(buf.len() as u64) as usize;
        let n = f.read(&mut buf[..want])?;
        if n == 0 {
            return Ok(None);
        }
        h.update(&buf[..n]);
        left -= n as u64;
    }
    Ok(Some(h))
}

async fn hash_prefix_async(f: std::io::Result<std::fs::File>, len: u64) -> Option<blake3::Hasher> {
    let f = f.ok()?;
    tokio::task::spawn_blocking(move || hash_prefix(f, len)).await.ok()?.ok()?
}

/// Sends `files` over an open connection. `send_started` was called before.
pub async fn send<R, W>(app: &AppHandle, r: R, w: W, job: &Job<'_>, files: &[LocalFile]) -> Result<Outcome, Fail>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    send_linked(app, r, w, job, files, None).await
}

pub async fn send_linked<R, W>(
    app: &AppHandle,
    mut r: R,
    mut w: W,
    job: &Job<'_>,
    files: &[LocalFile],
    link: Option<&dyn Link>,
) -> Result<Outcome, Fail>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let v4 = job.proto >= 4;
    let total: u64 = files.iter().map(|f| f.entry.size).sum();
    let manifest = Manifest {
        sender_name: app.state::<AppState>().settings().device_name,
        sender_os: crate::state::os_type().into(),
        files: files.iter().map(|f| f.entry.clone()).collect(),
        total_size: total,
        session: if v4 { job.session.into() } else { String::new() },
    };
    // Before the receiver has accepted, a lost connection ends the attempt: they would be asked twice.
    let decision = async {
        w.write_all(if v4 { b"GSH4" } else { b"GSH3" }).await.map_err(net)?;
        write_json(&mut w, &manifest).await?;
        tokio::time::timeout(DECISION_TIMEOUT + Duration::from_secs(10), r.read_u8())
            .await
            .map_err(|_| "No answer from receiver".to_string())?
            .map_err(net)
    }
    .await
    .map_err(|f: Fail| Fail { retry: false, ..f })?;
    match decision {
        1 => {}
        2 => return Err("Not enough free space on the receiving device".into()),
        _ => return Ok(Outcome::Rejected),
    }

    let mut hashers: Vec<Option<blake3::Hasher>> = Vec::new();
    let offsets: Vec<u64> = if v4 {
        let have: Vec<Have> = read_json(&mut r).await?;
        if have.len() != files.len() {
            return Err("Protocol error: bad file list".into());
        }
        let mut offsets = Vec::with_capacity(files.len());
        for (h, f) in have.iter().zip(files) {
            let hasher = if h.o > 0 && h.o <= f.entry.size { hash_prefix_async(f.open(), h.o).await } else { None };
            let hasher = hasher.filter(|x| x.finalize().to_hex().as_str() == h.h);
            offsets.push(if hasher.is_some() { h.o } else { 0 });
            hashers.push(hasher);
        }
        write_json(&mut w, &offsets).await?;
        offsets
    } else {
        read_json(&mut r).await?
    };
    if offsets.len() != files.len() || offsets.iter().zip(files).any(|(o, f)| *o > f.entry.size) {
        return Err("Protocol error: bad resume offsets".into());
    }
    hashers.resize_with(files.len(), || None);

    let mut progress = Progress::new(app, job.id, link, total, offsets.iter().sum());
    let mut limiter = Limiter::new(speed_limit(app, job.via));
    let mut buf = vec![0u8; CHUNK];
    for ((f, off), hasher) in files.iter().zip(offsets).zip(hashers) {
        let name = &f.entry.name;
        let mut hasher = hasher.unwrap_or_default();
        let mut left = f.entry.size - off;
        if left > 0 {
            let local = |e: std::io::Error| Fail::from(format!("{name}: {e}"));
            let mut file = tokio::fs::File::from_std(f.open().map_err(local)?);
            file.seek(std::io::SeekFrom::Start(off)).await.map_err(local)?;
            while left > 0 {
                let want = left.min(buf.len() as u64) as usize;
                let got = file.read(&mut buf[..want]).await.map_err(local)?;
                if got == 0 {
                    return Err(format!("{name} changed while it was being sent").into());
                }
                if v4 {
                    hasher.update(&buf[..got]);
                }
                w.write_all(&buf[..got]).await.map_err(net)?;
                left -= got as u64;
                progress.add(got as u64);
                limiter.wait(got).await;
            }
        }
        if v4 {
            w.write_all(hasher.finalize().as_bytes()).await.map_err(net)?;
        }
    }
    progress.emit();
    // shutdown() flushes and half-closes (TCP FIN / QUIC stream finish).
    w.shutdown().await.map_err(net)?;

    let ack = tokio::time::timeout(Duration::from_secs(120), r.read_u8())
        .await
        .map_err(|_| "Receiver did not confirm".to_string())?
        .map_err(net)?;
    if ack != 1 {
        return Err("Receiver reported an error".into());
    }
    Ok(Outcome::Done(None))
}

async fn read_head<R: AsyncRead + Unpin>(r: &mut R) -> Result<(u8, Manifest, Vec<PathBuf>, u64), Fail> {
    let mut magic = [0u8; 4];
    r.read_exact(&mut magic).await.map_err(net)?;
    let proto = match &magic {
        b"GSH4" => 4,
        b"GSH3" => 3,
        _ => return Err("Incompatible sender".into()),
    };
    let manifest: Manifest = read_json(r).await?;
    if manifest.files.is_empty() || manifest.files.len() > MAX_FILES || manifest.session.len() > 64 {
        return Err("Protocol error: bad file list".into());
    }
    let rel = manifest
        .files
        .iter()
        .map(|f| sanitize_name(&f.name).ok_or_else(|| format!("Rejected unsafe file name: {}", clean_text(&f.name, 80))))
        .collect::<Result<Vec<_>, _>>()?;
    let total = manifest.files.iter().try_fold(0u64, |a, f| a.checked_add(f.size)).ok_or("Protocol error: bad sizes")?;
    Ok((proto, manifest, rel, total))
}

/// Handles one incoming connection from the first byte to the end. Returns whether it ended in order.
pub async fn incoming<R, W>(app: AppHandle, mut r: R, w: W, src: Source) -> bool
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    // Whoever connects has to say what they want quickly; port scanners never reach the user.
    let head = match tokio::time::timeout(Duration::from_secs(20), read_head(&mut r)).await {
        Ok(Ok(h)) => h,
        Ok(Err(f)) => {
            log::warn!("incoming from {}: {}", src.key, f.msg);
            return false;
        }
        Err(_) => return false,
    };
    let state = app.state::<AppState>();
    let manifest = &head.1;
    let takeover = CancellationToken::new();
    let skey = (src.peer_id.is_some() && !manifest.session.is_empty()).then(|| format!("{}:{}", src.key, manifest.session));
    let resumed = skey.as_ref().and_then(|k| {
        let mut all = state.sessions.lock().unwrap();
        all.retain(|_, s| s.touched.elapsed() < SESSION_TTL);
        let s = all.get_mut(k).filter(|s| s.files == manifest.files)?;
        std::mem::replace(&mut s.takeover, takeover.clone()).cancel();
        s.touched = Instant::now();
        Some(s.id.clone())
    });
    let id = resumed.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let fut = async {
        let work = receive(&app, r, w, &id, &src, head, skey.as_deref(), resumed.is_some(), &takeover);
        let res = tokio::select! {
            r = work => r,
            _ = takeover.cancelled() => return Ok(Outcome::Superseded),
        };
        let Err(f) = res else { return res.map_err(|f| f.msg) };
        if f.retry && src.closed.as_ref().is_some_and(|l| l.closed()) {
            return Ok(Outcome::Cancelled);
        }
        let can_resume = f.retry && skey.as_ref().is_some_and(|k| app.state::<AppState>().sessions.lock().unwrap().contains_key(k));
        if can_resume {
            reconnecting(&app, &id);
            tokio::select! {
                _ = takeover.cancelled() => return Ok(Outcome::Superseded),
                _ = tokio::time::sleep(RESUME_WAIT) => {}
            }
        }
        Err(f.msg)
    };
    run_transfer(app.clone(), id.clone(), fut).await
}

#[allow(clippy::too_many_arguments)]
async fn receive<R, W>(
    app: &AppHandle,
    mut r: R,
    mut w: W,
    id: &str,
    src: &Source,
    (proto, manifest, rel, total): (u8, Manifest, Vec<PathBuf>, u64),
    skey: Option<&str>,
    resumed: bool,
    takeover: &CancellationToken,
) -> Result<Outcome, Fail>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let v4 = proto >= 4;
    let state = app.state::<AppState>();
    let settings = state.settings();
    let peer = match src.peer.as_str() {
        "" => Some(clean_text(&manifest.sender_name, 40)).filter(|n| !n.is_empty()).unwrap_or_else(|| "?".into()),
        p => p.to_string(),
    };
    let auto = match src.via {
        // Without encryption anyone on the network could pretend to be any device: always ask.
        Via::Lan => settings.auto_accept_lan && src.secure,
        Via::Online => settings.auto_accept_online && src.known,
    };
    let accepted = if resumed || auto {
        true
    } else {
        if state.requests.lock().unwrap().len() >= MAX_PROMPTS {
            let _ = w.write_u8(0).await;
            let _ = w.shutdown().await;
            return Ok(Outcome::Rejected);
        }
        let rx = ask(app, id, &peer, src, &manifest.files, total);
        let mut probe = [0u8; 1];
        let decision = tokio::select! {
            d = tokio::time::timeout(DECISION_TIMEOUT, rx) => Some(matches!(d, Ok(Ok(true)))),
            // The sender sends nothing while waiting, so any read result means it gave up.
            _ = r.read(&mut probe) => None,
        };
        crate::desktop::request_closed(app, id);
        match decision {
            Some(d) => d,
            None => return Ok(Outcome::Cancelled),
        }
    };
    if !accepted {
        let _ = w.write_u8(0).await;
        let _ = w.shutdown().await;
        return Ok(Outcome::Rejected);
    }

    let base = PathBuf::from(&settings.download_path);
    tokio::fs::create_dir_all(&base).await.map_err(|e| format!("{}: {e}", base.display()))?;
    let mut parts = Parts { app, taken: Vec::new() };
    let paths: Vec<PathBuf> = manifest.files.iter().zip(&rel).map(|(f, rp)| parts.claim(&base.join(rp), &src.key, f)).collect();
    let done: HashMap<usize, (PathBuf, String)> = match skey {
        Some(k) => {
            let mut all = state.sessions.lock().unwrap();
            let s = all.entry(k.to_string()).or_insert_with(|| Session {
                id: id.to_string(),
                files: manifest.files.clone(),
                done: HashMap::new(),
                takeover: takeover.clone(),
                touched: Instant::now(),
            });
            s.done.clone()
        }
        None => HashMap::new(),
    };

    let mut have = Vec::with_capacity(rel.len());
    let mut hashers: Vec<Option<blake3::Hasher>> = Vec::with_capacity(rel.len());
    for (i, (f, part)) in manifest.files.iter().zip(&paths).enumerate() {
        let len = std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
        if let Some((_, h)) = done.get(&i) {
            have.push(Have { o: f.size, h: h.clone() });
            hashers.push(None);
        } else if v4 && len > 0 && len <= f.size {
            let h = hash_prefix_async(std::fs::File::open(part), len).await;
            have.push(Have { o: if h.is_some() { len } else { 0 }, h: h.as_ref().map(|h| h.finalize().to_hex().to_string()).unwrap_or_default() });
            hashers.push(h);
        } else {
            have.push(Have { o: 0, h: String::new() });
            hashers.push(None);
        }
    }
    let missing = total - have.iter().map(|h| h.o).sum::<u64>();
    if free_space(&base).is_some_and(|free| free < missing) {
        let _ = w.write_u8(if v4 { 2 } else { 0 }).await;
        let _ = w.shutdown().await;
        return Err("Not enough free space for this transfer".into());
    }

    w.write_u8(1).await.map_err(net)?;
    let offsets: Vec<u64> = if v4 {
        write_json(&mut w, &have).await?;
        let o: Vec<u64> = read_json(&mut r).await?;
        // The sender may only agree with our offer or start over.
        if o.len() != have.len() || o.iter().zip(&have).any(|(o, h)| *o != 0 && *o != h.o) {
            return Err("Protocol error: bad resume offsets".into());
        }
        o
    } else {
        let o = vec![0u64; have.len()];
        write_json(&mut w, &o).await?;
        o
    };

    started(
        app,
        StartedEvent {
            id,
            direction: "receive",
            peer: &peer,
            via: src.via,
            secure: src.secure,
            file_name: display_name(&manifest.files),
            file_count: manifest.files.len(),
            total,
        },
    );
    let mut progress = Progress::new(app, id, src.closed.as_deref(), total, offsets.iter().sum());
    let mut limiter = Limiter::new(speed_limit(app, src.via));
    let mut buf = vec![0u8; CHUNK];
    let mut shown: Option<PathBuf> = None;
    for (i, f) in manifest.files.iter().enumerate() {
        let (rp, part, off) = (&rel[i], &paths[i], offsets[i]);
        let mut fin = done.get(&i).filter(|_| off == f.size).map(|d| d.0.clone());
        let mut theirs = [0u8; 32];
        if fin.is_some() {
            r.read_exact(&mut theirs).await.map_err(net)?;
        } else {
            let target = base.join(rp);
            let parent = target.parent().unwrap_or(&base);
            tokio::fs::create_dir_all(parent).await.map_err(|e| format!("{}: {e}", parent.display()))?;
            let local = |e: std::io::Error| Fail::from(format!("{}: {e}", target.display()));
            let mut file = tokio::fs::OpenOptions::new().write(true).create(true).truncate(false).open(part).await.map_err(local)?;
            file.set_len(off).await.map_err(local)?;
            file.seek(std::io::SeekFrom::Start(off)).await.map_err(local)?;
            let mut hasher = if off > 0 { hashers[i].take().unwrap_or_default() } else { Default::default() };
            let mut left = f.size - off;
            while left > 0 {
                let want = left.min(buf.len() as u64) as usize;
                let got = match r.read(&mut buf[..want]).await {
                    Ok(0) => Err(net(std::io::ErrorKind::UnexpectedEof.into())),
                    Ok(n) => Ok(n),
                    Err(e) => Err(net(e)),
                };
                let got = match got {
                    Ok(n) => n,
                    Err(f) => {
                        // Keep what arrived for the next attempt.
                        let _ = file.flush().await;
                        return Err(f);
                    }
                };
                if v4 {
                    hasher.update(&buf[..got]);
                }
                file.write_all(&buf[..got]).await.map_err(local)?;
                left -= got as u64;
                progress.add(got as u64);
                limiter.wait(got).await;
            }
            file.flush().await.map_err(local)?;
            drop(file);
            if v4 {
                r.read_exact(&mut theirs).await.map_err(net)?;
                if blake3::Hash::from_bytes(theirs) != hasher.finalize() {
                    let _ = tokio::fs::remove_file(part).await;
                    return Err(format!("{} arrived damaged and was discarded", f.name).into());
                }
            }
            let to = unique_path(&target);
            tokio::fs::rename(part, &to).await.map_err(|e| format!("{}: {e}", to.display()))?;
            mark_from_network(&to);
            if let Some(s) = state.sessions.lock().unwrap().get_mut(skey.unwrap_or_default()) {
                s.done.insert(i, (to.clone(), blake3::Hash::from_bytes(theirs).to_hex().to_string()));
                s.touched = Instant::now();
            }
            fin = Some(to);
        }
        if shown.is_none() {
            // Multi-file sends into a folder reveal the folder, otherwise the file.
            shown = match rp.components().count() {
                1 => fin,
                _ => rp.components().next().map(|c| base.join(c)),
            };
        }
    }
    progress.emit();
    // Everything is on disk. If the connection dies now, the sender reconnects and finds it all done.
    w.write_u8(1).await.map_err(net)?;
    w.shutdown().await.map_err(net)?;
    Ok(Outcome::Done(shown))
}

/// Shows the accept/decline prompt (UI, notification) and returns the channel the answer arrives on.
fn ask(app: &AppHandle, id: &str, peer: &str, src: &Source, files: &[FileEntry], total: u64) -> oneshot::Receiver<bool> {
    let (tx, rx) = oneshot::channel();
    app.state::<AppState>().pending.lock().unwrap().insert(id.to_string(), tx);
    let names: Vec<String> = files.iter().take(5).map(|f| clean_text(&f.name, 200)).collect();
    let ev = RequestEvent {
        id,
        peer,
        peer_id: src.peer_id.as_deref(),
        via: src.via,
        known: src.known,
        secure: src.secure,
        file_count: files.len(),
        total_size: total,
        files: names.iter().map(String::as_str).collect(),
    };
    crate::desktop::on_request(app, id, serde_json::to_value(&ev).unwrap_or_default(), peer, &display_name(files), total);
    let _ = app.emit("transfer_request", ev);
    rx
}

/// `.part` files in use, released when the transfer ends.
struct Parts<'a> {
    app: &'a AppHandle,
    taken: Vec<PathBuf>,
}

impl Parts<'_> {
    /// The same sender, name and size gets the same `.part` again (that is what makes resuming possible),
    /// unless another running transfer is writing to it.
    fn claim(&mut self, target: &Path, key: &str, f: &FileEntry) -> PathBuf {
        let state = self.app.state::<AppState>();
        let mut busy = state.busy_parts.lock().unwrap();
        let mut path = part_path(target, key, f);
        while !busy.insert(path.clone()) {
            path = part_path(target, &uuid::Uuid::new_v4().to_string(), f);
        }
        self.taken.push(path.clone());
        path
    }
}

impl Drop for Parts<'_> {
    fn drop(&mut self) {
        let state = self.app.state::<AppState>();
        let mut busy = state.busy_parts.lock().unwrap();
        for p in &self.taken {
            busy.remove(p);
        }
    }
}

fn part_path(target: &Path, key: &str, f: &FileEntry) -> PathBuf {
    let tag = blake3::hash(format!("{key}|{}|{}", f.name, f.size).as_bytes()).to_hex();
    let name: String = target.file_name().unwrap_or_default().to_string_lossy().chars().take(48).collect();
    target.with_file_name(format!("{name}.{}.part", &tag[..10]))
}

/// Windows: tag as "from the internet", so SmartScreen and Office treat received files with care.
#[allow(unused_variables)]
fn mark_from_network(path: &Path) {
    #[cfg(windows)]
    {
        let mut ads = path.as_os_str().to_os_string();
        ads.push(":Zone.Identifier");
        let _ = std::fs::write(ads, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
}

#[cfg(windows)]
fn free_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(dir: *const u16, free: *mut u64, total: *mut u64, total_free: *mut u64) -> i32;
    }
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}

#[cfg(unix)]
#[allow(clippy::unnecessary_cast)]
fn free_space(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    (unsafe { libc::statvfs(c.as_ptr(), &mut st) } == 0).then(|| st.f_bavail as u64 * st.f_frsize as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize() {
        assert_eq!(sanitize_name("a/b.txt"), Some(PathBuf::from("a").join("b.txt")));
        assert_eq!(sanitize_name("a\\b.txt"), Some(PathBuf::from("a").join("b.txt")));
        assert_eq!(sanitize_name("/etc/passwd"), Some(PathBuf::from("etc").join("passwd")));
        assert_eq!(sanitize_name("../x"), None);
        assert_eq!(sanitize_name("a/../../x"), None);
        assert_eq!(sanitize_name("C:\\x"), Some(PathBuf::from("C_").join("x")));
        assert_eq!(sanitize_name("CON.txt"), Some(PathBuf::from("_CON.txt")));
        assert_eq!(sanitize_name(""), None);
        assert_eq!(sanitize_name("..."), None);
        // Bidi override: would be shown as "photo_exe.jpg".
        assert_eq!(sanitize_name("photo_\u{202e}gpj.exe"), Some(PathBuf::from("photo_gpj.exe")));
    }

    #[test]
    fn unique() {
        let dir = std::env::temp_dir().join(format!("gs-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("f.txt");
        assert_eq!(unique_path(&p), p);
        std::fs::write(&p, b"x").unwrap();
        assert_eq!(unique_path(&p), dir.join("f (1).txt"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn part_names_belong_to_one_sender_and_file() {
        let f = |name: &str, size| FileEntry { name: name.into(), size };
        let t = Path::new("dl").join("a.txt");
        assert_eq!(part_path(&t, "k", &f("a.txt", 5)), part_path(&t, "k", &f("a.txt", 5)));
        assert_ne!(part_path(&t, "k", &f("a.txt", 5)), part_path(&t, "k", &f("a.txt", 6)));
        assert_ne!(part_path(&t, "k", &f("a.txt", 5)), part_path(&t, "other", &f("a.txt", 5)));
    }

    #[test]
    fn prefix_hash() {
        let p = std::env::temp_dir().join(format!("gs-hash-{}", uuid::Uuid::new_v4()));
        std::fs::write(&p, b"hello world").unwrap();
        let h = |n| hash_prefix(std::fs::File::open(&p).unwrap(), n).unwrap().map(|h| h.finalize());
        assert_eq!(h(5), Some(blake3::hash(b"hello")));
        assert_eq!(h(99), None);
        std::fs::remove_file(p).unwrap();
        assert!(free_space(&std::env::temp_dir()).unwrap() > 0);
    }

    #[tokio::test]
    async fn a_lying_length_field_does_not_allocate() {
        let mut data: &[u8] = &[0x00, 0xff, 0xff, 0xff, b'{'];
        assert!(read_json::<_, Vec<u64>>(&mut data).await.is_err());
        let mut big: &[u8] = &[0xff, 0xff, 0xff, 0xff];
        assert!(read_json::<_, Vec<u64>>(&mut big).await.is_err());
    }
}
