//! The same things for several devices at once. The data is cut into blocks; the sender hands each receiver a
//! different part of them and the receivers pass what they have on to each other. So the sender uploads every
//! block about once instead of once per receiver, and a receiver that cannot reach the others simply gets
//! everything from the sender.
//!
//! All connections are iroh (TLS 1.3, both ends proven by their keys). A receiver only lets another one in with
//! the random key the sender gave to exactly the devices of this send.
//!
//! Each connection has one control stream (length-prefixed JSON `Msg`), and one short stream per block:
//! `u32 index` → `u8 1`, 32 bytes BLAKE3, the block. With the top bit of the index set only the hash is sent:
//! blocks from another receiver are checked against the hash the *sender* states.

use iroh::endpoint::{Connection, ConnectionError, RecvStream, SendStream};
use iroh::protocol::{AcceptError, ProtocolHandler};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Seek, Write};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{broadcast, mpsc, watch, Notify, OnceCell};
use tokio_util::sync::CancellationToken;

use crate::p2p::{self, closed_by};
use crate::protocol::{self, read_json, write_json, Bundle, Manifest, Outcome, Source, Via};
use crate::state::AppState;

pub const ALPN: &[u8] = b"giga-share/swarm/1";
const MIN_BLOCK: u64 = 256 << 10;
const MAX_BLOCK: u64 = 4 << 20;
/// Blocks on the way from one source at the same time.
const PIPES: usize = 4;
const HASH_ONLY: u32 = 1 << 31;
const MAX_MEMBERS: usize = 64;
type Hash = [u8; 32];

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Member {
    id: String,
    /// Where it is on the local network, if it is.
    addr: Option<SocketAddr>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
enum Msg {
    Offer { swarm: String, key: String, block: u64, slot: u32, count: u32, manifest: Box<Manifest> },
    /// Another receiver of the same send.
    Peer { swarm: String, key: String },
    Decision { code: u8 },
    /// Who else has accepted.
    Members { list: Vec<Member> },
    /// Bytes a receiver has on disk.
    Progress { bytes: u64 },
    /// Which blocks a receiver has (hex bitmap), and each new one.
    Bits { have: String },
    Got { i: u32 },
    Done,
    Failed { error: String },
    End,
}

// ── Blocks ──────────────────────────────────────────────────────────────────

/// Where the blocks lie in the files, which are seen as one long run of bytes.
struct Layout {
    block: u64,
    total: u64,
    starts: Vec<u64>,
    sizes: Vec<u64>,
}

impl Layout {
    fn new(sizes: Vec<u64>, block: u64) -> Self {
        let mut total = 0;
        let starts = sizes
            .iter()
            .map(|s| {
                let at = total;
                total += s;
                at
            })
            .collect();
        Self { block, total, starts, sizes }
    }

    fn block_for(total: u64) -> u64 {
        (total / 2048).clamp(MIN_BLOCK, MAX_BLOCK).next_power_of_two()
    }

    fn count(&self) -> u32 {
        self.total.div_ceil(self.block) as u32
    }

    fn len(&self, i: u32) -> u64 {
        self.block.min(self.total - i as u64 * self.block)
    }

    /// The pieces of files that make up block `i`: (file, offset in it, length).
    fn spans(&self, i: u32) -> Vec<(usize, u64, usize)> {
        let from = i as u64 * self.block;
        let to = from + self.len(i);
        let mut file = self.starts.partition_point(|s| *s <= from).saturating_sub(1);
        let mut out = Vec::new();
        while file < self.sizes.len() && self.starts[file] < to {
            let a = from.max(self.starts[file]);
            let b = to.min(self.starts[file] + self.sizes[file]);
            if b > a {
                out.push((file, a - self.starts[file], (b - a) as usize));
            }
            file += 1;
        }
        out
    }
}

fn bits_to_hex(have: &[bool]) -> String {
    hex::encode(have.chunks(8).map(|c| c.iter().enumerate().fold(0u8, |b, (i, h)| b | (u8::from(*h) << i))).collect::<Vec<_>>())
}

fn hex_to_bits(s: &str, n: usize) -> Vec<bool> {
    let bytes = hex::decode(s).unwrap_or_default();
    (0..n).map(|i| bytes.get(i / 8).is_some_and(|b| b >> (i % 8) & 1 == 1)).collect()
}

// ── Control stream ──────────────────────────────────────────────────────────

struct Control {
    tx: mpsc::Sender<Msg>,
    rx: mpsc::Receiver<Msg>,
}

/// Reading and writing in their own tasks: a half read message must never be dropped by a `select!`.
fn control(mut send: SendStream, mut recv: RecvStream) -> Control {
    let (tx, mut out) = mpsc::channel::<Msg>(256);
    let (inx, rx) = mpsc::channel::<Msg>(256);
    tokio::spawn(async move {
        while let Some(m) = out.recv().await {
            if write_json(&mut send, &m).await.is_err() {
                break;
            }
        }
        let _ = send.finish();
    });
    tokio::spawn(async move {
        while let Ok(m) = read_json::<_, Msg>(&mut recv).await {
            if inx.send(m).await.is_err() {
                break;
            }
        }
    });
    Control { tx, rx }
}

/// Closes the connection when the transfer around it is dropped (cancelled, failed).
struct CloseOnDrop(Option<Connection>);

impl Drop for CloseOnDrop {
    fn drop(&mut self) {
        if let Some(c) = self.0.take() {
            c.close(1u32.into(), b"ended");
        }
    }
}

pub enum Swarm {
    /// Our own send; nobody connects to it from outside.
    Out,
    In(Arc<In>),
}

fn remove(app: &AppHandle, id: &str) {
    app.state::<AppState>().swarms.lock().unwrap().remove(id);
}

// ── Sending ─────────────────────────────────────────────────────────────────

pub struct Out {
    key: String,
    what: Arc<Bundle>,
    layout: Layout,
    hashes: Vec<OnceCell<Hash>>,
    members: Mutex<Vec<Member>>,
    changed: watch::Sender<u64>,
    /// Receivers that have not finished, one way or the other.
    open: AtomicUsize,
    end: CancellationToken,
    limiter: tokio::sync::Mutex<protocol::Limiter>,
}

/// One receiver of a group send.
pub struct Target {
    pub p2p_id: String,
    pub name: String,
    pub via: Via,
}

/// Starts a send to several devices; one transfer per receiver, shown together in the UI as `group`.
pub fn send(app: &AppHandle, targets: Vec<Target>, what: Arc<Bundle>, group: String) -> Result<Vec<String>, String> {
    p2p::endpoint(app)?;
    let settings = app.state::<AppState>().settings();
    let layout = Layout::new(what.files.iter().map(|f| f.entry.size).collect(), Layout::block_for(what.size()));
    let via = if targets.iter().all(|t| t.via == Via::Lan) { Via::Lan } else { Via::Online };
    let out = Arc::new(Out {
        key: uuid::Uuid::new_v4().simple().to_string(),
        hashes: (0..layout.count()).map(|_| OnceCell::new()).collect(),
        layout,
        what,
        members: Mutex::default(),
        changed: watch::channel(0).0,
        open: AtomicUsize::new(targets.len()),
        end: CancellationToken::new(),
        limiter: tokio::sync::Mutex::new(protocol::Limiter::new(protocol::speed_limit(app, via))),
    });
    let swarm = uuid::Uuid::new_v4().simple().to_string();
    app.state::<AppState>().swarms.lock().unwrap().insert(swarm.clone(), Arc::new(Swarm::Out));
    let count = targets.len() as u32;
    let help = settings.swarm_help;
    Ok(targets
        .into_iter()
        .enumerate()
        .map(|(slot, t)| {
            let id = uuid::Uuid::new_v4().to_string();
            let (app2, id2, out, group, swarm) = (app.clone(), id.clone(), out.clone(), group.clone(), swarm.clone());
            let fut = async move {
                let _left = Left { app: app2.clone(), out: out.clone(), swarm: swarm.clone() };
                recipient(&app2, &id2, &out, &swarm, &group, t, slot as u32, count, help).await
            };
            protocol::spawn_transfer(app.clone(), id.clone(), fut);
            id
        })
        .collect())
}

/// Counts down the receivers; the last one ends the swarm (also when it was cancelled).
struct Left {
    app: AppHandle,
    out: Arc<Out>,
    swarm: String,
}

impl Drop for Left {
    fn drop(&mut self) {
        if self.out.open.fetch_sub(1, Ordering::SeqCst) == 1 {
            self.out.end.cancel();
            remove(&self.app, &self.swarm);
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn recipient(app: &AppHandle, id: &str, out: &Arc<Out>, swarm: &str, group: &str, t: Target, slot: u32, count: u32, help: bool) -> Result<Outcome, String> {
    let session = uuid::Uuid::new_v4().simple().to_string();
    let job = protocol::Job { id, session: &session, peer: &t.name, via: t.via, secure: true, proto: 4, group: Some(group) };
    protocol::send_started(app, &job, &out.what);
    let manifest = || {
        Box::new(Manifest {
            sender_name: app.state::<AppState>().settings().device_name,
            sender_os: crate::state::os_type().into(),
            files: out.what.files.iter().map(|f| f.entry.clone()).collect(),
            total_size: out.layout.total,
            session: swarm.to_string(),
            dirs: out.what.dirs.clone(),
        })
    };
    let total = out.layout.total;
    let mut progress: Option<protocol::Progress> = None;
    let mut reported = 0u64;
    let mut failures = 0u32;
    loop {
        let conn = match p2p::dial(app, &t.p2p_id, ALPN, &[p2p::ALPN, p2p::ALPN_OLD], Duration::from_secs(25)).await {
            Ok(c) => c,
            Err(_) if failures == 0 => return Err(format!("{} is not reachable. Is Giga-Share open there?", t.name)),
            Err(e) => {
                failures += 1;
                if failures > 8 {
                    return Err(e);
                }
                tokio::time::sleep(Duration::from_secs((1 << failures.min(4)).min(12))).await;
                continue;
            }
        };
        // Too old to take part: it gets its own copy the usual way.
        if conn.alpn() != ALPN {
            return p2p::deliver(app, &t.p2p_id, job, &out.what, Some(conn)).await;
        }
        let mut guard = CloseOnDrop(Some(conn.clone()));
        let res: Result<Outcome, String> = async {
            let (send, recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
            let mut ctl = control(send, recv);
            let offer = Msg::Offer { swarm: swarm.into(), key: out.key.clone(), block: out.layout.block, slot, count, manifest: manifest() };
            ctl.tx.send(offer).await.map_err(|_| "Connection lost".to_string())?;
            match tokio::time::timeout(protocol::DECISION_WAIT, ctl.rx.recv()).await {
                Ok(Some(Msg::Decision { code: 1 })) => {}
                Ok(Some(Msg::Decision { code: 2 })) => return Err("Not enough free space on the receiving device".into()),
                Ok(Some(_)) => return Ok(Outcome::Rejected),
                Ok(None) => return Err("Connection lost".into()),
                Err(_) => return Err("No answer from receiver".into()),
            }
            let serving = tokio::spawn(serve_requests(conn.clone(), out.clone()));
            if help {
                let addr = app.state::<AppState>().nearby(&t.p2p_id).and_then(|p| Some(SocketAddr::new(p.ip.parse().ok()?, p.quic_port?)));
                let mut members = out.members.lock().unwrap();
                members.retain(|m| m.id != t.p2p_id);
                if members.len() < MAX_MEMBERS {
                    members.push(Member { id: t.p2p_id.clone(), addr });
                }
                drop(members);
                out.changed.send_modify(|v| *v += 1);
            }
            let mut changed = out.changed.subscribe();
            changed.mark_changed();
            let bar = progress.get_or_insert_with(|| {
                let p = protocol::Progress::new(app, id, None, total, 0, out.what.files.len());
                p.emit();
                p
            });
            let result = loop {
                tokio::select! {
                    m = ctl.rx.recv() => match m {
                        Some(Msg::Progress { bytes }) => {
                            let bytes = bytes.min(total);
                            bar.add(bytes.saturating_sub(reported));
                            reported = reported.max(bytes);
                        }
                        Some(Msg::Done) => {
                            bar.add(total - reported);
                            bar.emit();
                            break Ok(Outcome::Done(None));
                        }
                        Some(Msg::Failed { error }) => break Err(format!("{}: {}", t.name, protocol::clean_text(&error, 200))),
                        Some(_) => {}
                        None => break Err("Connection lost".to_string()),
                    },
                    Ok(()) = changed.changed() => {
                        let list = out.members.lock().unwrap().iter().filter(|m| m.id != t.p2p_id).cloned().collect();
                        let _ = ctl.tx.send(Msg::Members { list }).await;
                    }
                }
            };
            if result.is_ok() {
                // It may still be passing blocks on: say goodbye only when everyone is through.
                let (conn, end, tx) = (conn.clone(), out.end.clone(), ctl.tx.clone());
                tokio::spawn(async move {
                    tokio::select! {
                        _ = end.cancelled() => {}
                        _ = conn.closed() => {}
                    }
                    let _ = tx.send(Msg::End).await;
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    conn.close(0u32.into(), b"done");
                    serving.abort();
                });
            } else {
                serving.abort();
            }
            result
        }
        .await;
        match res {
            Ok(Outcome::Done(p)) => {
                guard.0 = None;
                return Ok(Outcome::Done(p));
            }
            Ok(o) => return Ok(o),
            Err(e) => {
                if let Some(ConnectionError::ApplicationClosed(c)) = conn.close_reason() {
                    return Err(closed_by(&t.name, c.error_code.into_inner()));
                }
                if conn.close_reason().is_none() {
                    return Err(e);
                }
                failures += 1;
                if failures > 8 {
                    return Err(e);
                }
                log::warn!("group send to {}… interrupted ({e}), attempt {failures}", &t.p2p_id[..8]);
                protocol::reconnecting(app, id);
                tokio::time::sleep(Duration::from_secs((1 << failures.min(4)).min(12))).await;
            }
        }
    }
}

/// One stream per wanted block.
async fn serve_requests(conn: Connection, out: Arc<Out>) {
    while let Ok((mut send, mut recv)) = conn.accept_bi().await {
        let out = out.clone();
        tokio::spawn(async move {
            let Ok(raw) = recv.read_u32().await else { return };
            let (i, hash_only) = (raw & !HASH_ONLY, raw & HASH_ONLY != 0);
            if i >= out.layout.count() {
                return;
            }
            // The hash is computed once, whoever asks first.
            let known = out.hashes[i as usize].get().copied();
            let data = if hash_only && known.is_some() {
                None
            } else {
                match read_source(out.clone(), i).await {
                    Some(d) => Some(d),
                    None => {
                        let _ = send.write_u8(0).await;
                        let _ = send.finish();
                        return;
                    }
                }
            };
            let hash = match known {
                Some(h) => h,
                None => *out.hashes[i as usize].get_or_init(|| async { *blake3::hash(data.as_deref().unwrap_or_default()).as_bytes() }).await,
            };
            if send.write_u8(1).await.is_err() || send.write_all(&hash).await.is_err() {
                return;
            }
            if let (Some(data), false) = (data, hash_only) {
                out.limiter.lock().await.wait(data.len()).await;
                let _ = send.write_all(&data).await;
            }
            let _ = send.finish();
        });
    }
}

fn read_exact_at(f: &mut std::fs::File, off: u64, buf: &mut [u8]) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::FileExt::read_exact_at(f, buf, off)
    }
    #[cfg(windows)]
    {
        // Takes the offset with every call, so a shared handle does not mix up positions.
        let mut done = 0;
        while done < buf.len() {
            let n = std::os::windows::fs::FileExt::seek_read(f, &mut buf[done..], off + done as u64)?;
            if n == 0 {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            done += n;
        }
        Ok(())
    }
}

async fn read_source(out: Arc<Out>, i: u32) -> Option<Vec<u8>> {
    tokio::task::spawn_blocking(move || {
        let mut data = vec![0u8; out.layout.len(i) as usize];
        let mut at = 0;
        for (file, off, len) in out.layout.spans(i) {
            let f = &out.what.files[file];
            let mut handle = match &f.handle {
                Some(h) => h.try_clone().ok()?,
                None => open_read(&f.path).ok()?,
            };
            read_exact_at(&mut handle, off, &mut data[at..at + len]).ok()?;
            at += len;
        }
        Some(data)
    })
    .await
    .ok()?
}

fn open_read(path: &Path) -> std::io::Result<std::fs::File> {
    #[cfg(target_os = "android")]
    if let Some(uri) = path.to_str().filter(|p| p.starts_with("content://")) {
        return crate::android::open_uri(uri);
    }
    std::fs::File::open(path)
}

// ── Receiving ───────────────────────────────────────────────────────────────

struct Blocks {
    have: Vec<bool>,
    /// Requests under way per block.
    wanted: Vec<u8>,
    hashes: Vec<Option<Hash>>,
    missing: u32,
    bytes: u64,
}

pub struct In {
    from: String,
    key: String,
    files: Vec<protocol::FileEntry>,
    layout: Layout,
    slot: u32,
    count: u32,
    /// The `.part` files; the final names once everything is there.
    paths: Mutex<Vec<PathBuf>>,
    /// Set once the files have their names. Writers hold it shared: a late double of a block must not
    /// touch a finished file (on Windows that also moves its date).
    sealed: std::sync::RwLock<bool>,
    blocks: Mutex<Blocks>,
    /// New information: a source, a block, a hash.
    news: Notify,
    got: broadcast::Sender<u32>,
    /// What the other receivers have.
    peers: Mutex<HashMap<String, Vec<bool>>>,
    /// The sender's current connection, for hashes and blocks.
    sender: Mutex<Option<Connection>>,
    /// A new connection of the sender after a drop.
    again: mpsc::Sender<(Connection, Control)>,
    complete: CancellationToken,
    failed: Mutex<Option<String>>,
    broken: CancellationToken,
    end: CancellationToken,
    serving: AtomicU64,
}

impl In {
    /// The next block to ask `source` for (`None`: the sender).
    fn pick(&self, source: Option<&str>) -> Option<u32> {
        let peers = self.peers.lock().unwrap();
        let mut b = self.blocks.lock().unwrap();
        let n = b.have.len() as u32;
        let free = |b: &Blocks, i: u32| !b.have[i as usize] && b.wanted[i as usize] == 0;
        let start = if n > 0 { (self.slot as u64 * n as u64 / self.count.max(1) as u64) as u32 } else { 0 };
        let order = |k: u32| (start + k) % n;
        let found = match source {
            Some(p) => {
                let bits = peers.get(p)?;
                (0..n).map(order).find(|i| bits[*i as usize] && free(&b, *i))
            }
            None => {
                let held = |i: u32| peers.values().any(|bits| bits[i as usize]);
                // Our own share first, then what nobody has yet, then anything.
                (self.slot..n)
                    .step_by(self.count.max(1) as usize)
                    .find(|i| free(&b, *i) && !held(*i))
                    .or_else(|| (0..n).map(order).find(|i| free(&b, *i) && !held(*i)))
                    .or_else(|| (0..n).map(order).find(|i| free(&b, *i)))
            }
        };
        // Last few blocks: ask a second source rather than waiting for a slow one.
        let found = found.or_else(|| {
            if b.missing > 4 {
                return None;
            }
            (0..n).find(|i| {
                !b.have[*i as usize] && b.wanted[*i as usize] == 1 && source.map_or(true, |p| peers.get(p).is_some_and(|x| x[*i as usize]))
            })
        });
        if let Some(i) = found {
            b.wanted[i as usize] += 1;
        }
        found
    }

    fn release(&self, i: u32) {
        let mut b = self.blocks.lock().unwrap();
        b.wanted[i as usize] = b.wanted[i as usize].saturating_sub(1);
        drop(b);
        self.news.notify_waiters();
    }

    fn fail(&self, error: String) {
        self.failed.lock().unwrap().get_or_insert(error);
        self.broken.cancel();
    }

    async fn hash_of(&self, i: u32) -> Option<Hash> {
        if let Some(h) = self.blocks.lock().unwrap().hashes[i as usize] {
            return Some(h);
        }
        let conn = self.sender.lock().unwrap().clone()?;
        let (mut send, mut recv) = conn.open_bi().await.ok()?;
        send.write_u32(i | HASH_ONLY).await.ok()?;
        send.finish().ok()?;
        if recv.read_u8().await.ok()? != 1 {
            return None;
        }
        let mut h = [0u8; 32];
        recv.read_exact(&mut h).await.ok()?;
        self.blocks.lock().unwrap().hashes[i as usize] = Some(h);
        Some(h)
    }

    /// Fetches block `i` from `conn`, checks it and writes it.
    async fn fetch(self: &Arc<Self>, conn: &Connection, i: u32, from_sender: bool) -> Result<(), String> {
        let len = self.layout.len(i) as usize;
        let work = async {
            let (mut send, mut recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
            send.write_u32(i).await.map_err(|e| e.to_string())?;
            send.finish().map_err(|e| e.to_string())?;
            if recv.read_u8().await.map_err(|e| e.to_string())? != 1 {
                return Err("The file changed or is gone".to_string());
            }
            let mut stated = [0u8; 32];
            recv.read_exact(&mut stated).await.map_err(|e| e.to_string())?;
            let mut data = vec![0u8; len];
            recv.read_exact(&mut data).await.map_err(|e| e.to_string())?;
            Ok((stated, data))
        };
        let (stated, data) = tokio::time::timeout(Duration::from_secs(90), work).await.map_err(|_| "timeout".to_string())??;
        let expected = if from_sender { Some(stated) } else { self.hash_of(i).await };
        let Some(expected) = expected else { return Err("no checksum".into()) };
        if *blake3::hash(&data).as_bytes() != expected {
            return Err("arrived damaged".into());
        }
        if self.blocks.lock().unwrap().have[i as usize] {
            return Ok(());
        }
        let me = self.clone();
        tokio::task::spawn_blocking(move || me.write(i, &data))
            .await
            .map_err(|e| e.to_string())?
            .inspect_err(|e| self.fail(e.clone()))?;
        let mut b = self.blocks.lock().unwrap();
        if !b.have[i as usize] {
            b.have[i as usize] = true;
            b.hashes[i as usize] = Some(expected);
            b.missing -= 1;
            b.bytes += len as u64;
            let done = b.missing == 0;
            drop(b);
            let _ = self.got.send(i);
            if done {
                self.complete.cancel();
            }
            self.news.notify_waiters();
        }
        Ok(())
    }

    fn write(&self, i: u32, data: &[u8]) -> Result<(), String> {
        let sealed = self.sealed.read().unwrap();
        if *sealed {
            return Ok(());
        }
        let mut at = 0;
        for (file, off, len) in self.layout.spans(i) {
            let path = self.paths.lock().unwrap()[file].clone();
            let res = std::fs::OpenOptions::new().write(true).open(&path).and_then(|mut f| {
                f.seek(std::io::SeekFrom::Start(off))?;
                f.write_all(&data[at..at + len])
            });
            res.map_err(|e| format!("{}: {e}", path.display()))?;
            at += len;
        }
        Ok(())
    }

    fn read(&self, i: u32) -> Option<Vec<u8>> {
        let mut data = vec![0u8; self.layout.len(i) as usize];
        let mut at = 0;
        for (file, off, len) in self.layout.spans(i) {
            let path = self.paths.lock().unwrap()[file].clone();
            let mut f = std::fs::File::open(path).ok()?;
            f.seek(std::io::SeekFrom::Start(off)).ok()?;
            f.read_exact(&mut data[at..at + len]).ok()?;
            at += len;
        }
        Some(data)
    }

    /// Asks `conn` for blocks until everything is there or the connection ends.
    async fn download(self: Arc<Self>, conn: Connection, source: Option<String>) {
        let mut pipes = tokio::task::JoinSet::new();
        for _ in 0..PIPES {
            let (me, conn, source) = (self.clone(), conn.clone(), source.clone());
            pipes.spawn(async move {
                let mut bad = 0;
                while !me.complete.is_cancelled() && !me.end.is_cancelled() && conn.close_reason().is_none() && bad < 3 {
                    let news = me.news.notified();
                    let Some(i) = me.pick(source.as_deref()) else {
                        let _ = tokio::time::timeout(Duration::from_millis(400), news).await;
                        continue;
                    };
                    let res = me.fetch(&conn, i, source.is_none()).await;
                    me.release(i);
                    if let Err(e) = res {
                        log::warn!("block {i}: {e}");
                        bad += 1;
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                }
                bad >= 3
            });
        }
        let mut broken = false;
        while let Some(r) = pipes.join_next().await {
            broken |= r.unwrap_or(false);
        }
        // The sender keeps failing on a standing connection: there is nothing left to try.
        if broken && source.is_none() && conn.close_reason().is_none() && !self.complete.is_cancelled() {
            self.fail("The file changed or is gone".into());
        }
    }

    /// Hands our blocks to another receiver.
    async fn serve(self: Arc<Self>, conn: Connection) {
        while let Ok((mut send, mut recv)) = conn.accept_bi().await {
            let me = self.clone();
            tokio::spawn(async move {
                let Ok(i) = recv.read_u32().await else { return };
                let hash = {
                    let b = me.blocks.lock().unwrap();
                    b.have.get(i as usize).copied().unwrap_or(false).then(|| b.hashes[i as usize]).flatten()
                };
                me.serving.fetch_add(1, Ordering::SeqCst);
                let data = match hash {
                    Some(_) => {
                        let me = me.clone();
                        tokio::task::spawn_blocking(move || me.read(i)).await.ok().flatten()
                    }
                    None => None,
                };
                match (hash, data) {
                    (Some(h), Some(d)) => {
                        let mut block = Vec::with_capacity(33);
                        block.push(1);
                        block.extend_from_slice(&h);
                        if send.write_all(&block).await.is_ok() {
                            let _ = send.write_all(&d).await;
                        }
                    }
                    _ => {
                        let _ = send.write_u8(0).await;
                    }
                }
                let _ = send.finish();
                me.serving.fetch_sub(1, Ordering::SeqCst);
            });
        }
    }

    /// A connection to another receiver, used in both directions.
    async fn link(self: Arc<Self>, conn: Connection, mut ctl: Control, id: String) {
        let mut got = self.got.subscribe();
        let bits = bits_to_hex(&self.blocks.lock().unwrap().have);
        let _ = ctl.tx.send(Msg::Bits { have: bits }).await;
        let n = self.layout.count() as usize;
        self.peers.lock().unwrap().insert(id.clone(), vec![false; n]);
        let serving = tokio::spawn(self.clone().serve(conn.clone()));
        let loading = tokio::spawn(self.clone().download(conn.clone(), Some(id.clone())));
        loop {
            tokio::select! {
                m = ctl.rx.recv() => match m {
                    Some(Msg::Bits { have }) => { self.peers.lock().unwrap().insert(id.clone(), hex_to_bits(&have, n)); }
                    Some(Msg::Got { i }) => {
                        if let Some(b) = self.peers.lock().unwrap().get_mut(&id).and_then(|v| v.get_mut(i as usize)) {
                            *b = true;
                        }
                    }
                    Some(_) => {}
                    None => break,
                },
                i = got.recv() => match i {
                    Ok(i) => { let _ = ctl.tx.send(Msg::Got { i }).await; }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        let have = bits_to_hex(&self.blocks.lock().unwrap().have);
                        let _ = ctl.tx.send(Msg::Bits { have }).await;
                    }
                    Err(_) => break,
                },
                _ = self.end.cancelled() => break,
            }
            self.news.notify_waiters();
        }
        self.peers.lock().unwrap().remove(&id);
        serving.abort();
        loading.abort();
        conn.close(0u32.into(), b"bye");
    }

    /// Connects to the receivers we are not linked with yet. Of two, the one with the smaller id calls.
    fn meet(self: &Arc<Self>, app: &AppHandle, swarm: &str, list: Vec<Member>) {
        let Some(me) = p2p::endpoint(app).ok().map(|e| hex::encode(e.id().as_bytes())) else { return };
        for m in list.into_iter().take(MAX_MEMBERS) {
            if m.id <= me || self.peers.lock().unwrap().contains_key(&m.id) {
                continue;
            }
            let (this, app, swarm) = (self.clone(), app.clone(), swarm.to_string());
            // Taken right away, so that the next list does not start a second call.
            this.peers.lock().unwrap().insert(m.id.clone(), vec![false; this.layout.count() as usize]);
            tokio::spawn(async move {
                let conn = async {
                    let conn = dial_member(&app, &m).await?;
                    let (send, recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
                    let ctl = control(send, recv);
                    ctl.tx.send(Msg::Peer { swarm, key: this.key.clone() }).await.map_err(|_| "lost".to_string())?;
                    Ok::<_, String>((conn, ctl))
                }
                .await;
                match conn {
                    Ok((conn, ctl)) => this.link(conn, ctl, m.id).await,
                    Err(e) => {
                        log::info!("cannot help each other with {}…: {e}", &m.id[..m.id.len().min(8)]);
                        this.peers.lock().unwrap().remove(&m.id);
                    }
                }
            });
        }
    }
}

async fn dial_member(app: &AppHandle, m: &Member) -> Result<Connection, String> {
    let ep = p2p::endpoint(app)?;
    let mut addr = iroh::EndpointAddr::from(p2p::parse_key(&m.id)?);
    let local = m.addr.filter(|a| match a.ip() {
        std::net::IpAddr::V4(ip) => ip.is_private() || ip.is_link_local() || ip.is_loopback(),
        std::net::IpAddr::V6(_) => false,
    });
    if let Some(a) = local {
        addr = addr.with_ip_addr(a);
    }
    tokio::time::timeout(Duration::from_secs(15), ep.connect(addr, ALPN)).await.map_err(|_| "not reachable".to_string())?.map_err(|e| e.to_string())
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
        if !state.allow(&format!("swarm:{remote}"), 40, Duration::from_secs(60)) {
            conn.close(429u32.into(), b"slow down");
            return Ok(());
        }
        let Ok(opened) = tokio::time::timeout(Duration::from_secs(20), conn.accept_bi()).await else { return Ok(()) };
        let (send, recv) = opened?;
        let mut ctl = control(send, recv);
        let Ok(Some(first)) = tokio::time::timeout(Duration::from_secs(20), ctl.rx.recv()).await else { return Ok(()) };
        match first {
            Msg::Peer { swarm, key } => {
                let found = match state.swarms.lock().unwrap().get(&swarm).map(Arc::as_ref) {
                    Some(Swarm::In(i)) if i.key == key => Some(i.clone()),
                    _ => None,
                };
                match found {
                    Some(i) => i.link(conn, ctl, remote).await,
                    None => conn.close(404u32.into(), b"unknown"),
                }
            }
            Msg::Offer { swarm, key, block, slot, count, manifest } => {
                let friend = state.friend(&remote).map(|f| f.display_name);
                let nearby = state.nearby(&remote);
                if friend.is_none() && nearby.is_none() && !state.mesh.knows(&remote) && state.settings().friends_only {
                    conn.close(403u32.into(), b"not a friend");
                    return Ok(());
                }
                if let Some(Swarm::In(i)) = state.swarms.lock().unwrap().get(&swarm).map(Arc::as_ref) {
                    // The same send again after a dropped connection: no new question.
                    if i.from == remote && i.key == key && i.files == manifest.files {
                        let i = i.clone();
                        tokio::spawn(async move { drop(i.again.send((conn, ctl)).await) });
                    } else {
                        conn.close(409u32.into(), b"busy");
                    }
                    return Ok(());
                }
                let src = Source {
                    known: friend.is_some(),
                    peer: friend.or(nearby.as_ref().map(|p| p.name.clone())).or_else(|| state.mesh.member_name(&remote)).unwrap_or_default(),
                    key: remote.clone(),
                    peer_id: Some(remote.clone()),
                    via: if nearby.is_some() { Via::Lan } else { Via::Online },
                    secure: true,
                    closed: None,
                };
                let offer = Offer { swarm, key, block, slot, count, manifest: *manifest };
                if let Err(e) = receive(app.clone(), conn, ctl, src, offer).await {
                    log::warn!("group receive from {}…: {e}", &remote[..8]);
                }
            }
            _ => {}
        }
        Ok(())
    }
}

struct Offer {
    swarm: String,
    key: String,
    block: u64,
    slot: u32,
    count: u32,
    manifest: Manifest,
}

/// Cleans up after a receive that did not finish.
struct Abandon {
    app: AppHandle,
    swarm: String,
    me: Arc<In>,
    conn: CloseOnDrop,
    done: bool,
}

impl Drop for Abandon {
    fn drop(&mut self) {
        if self.done {
            self.conn.0 = None;
            return;
        }
        self.me.end.cancel();
        remove(&self.app, &self.swarm);
        for p in self.me.paths.lock().unwrap().iter() {
            if p.extension().is_some_and(|e| e == "part") {
                let _ = std::fs::remove_file(p);
            }
        }
    }
}

async fn receive(app: AppHandle, conn: Connection, mut ctl: Control, src: Source, offer: Offer) -> Result<(), String> {
    let Offer { swarm, key, block, slot, count, manifest } = offer;
    let (rel, dirs, total) = protocol::check_manifest(&manifest).map_err(|f| f.msg)?;
    let blocks = if block > 0 { total.div_ceil(block) } else { 0 };
    if !(MIN_BLOCK..=64 << 20).contains(&block) || !block.is_power_of_two() || blocks >= u64::from(HASH_ONLY) || swarm.len() > 64 || key.len() > 64 {
        return Err("Protocol error: bad block size".into());
    }
    if blocks > 2_000_000 {
        return Err("Protocol error: too many blocks".into());
    }
    let state = app.state::<AppState>();
    let id = uuid::Uuid::new_v4().to_string();
    let peer = protocol::display_peer(&src, &manifest);
    let gone = {
        let conn = conn.clone();
        async move {
            conn.closed().await;
        }
    };
    let accepted = protocol::decide(&app, &id, &peer, &src, &manifest, total, gone).await;
    let Some(accepted) = accepted else { return Ok(()) };
    let decline = |code: u8| {
        let (tx, conn) = (ctl.tx.clone(), conn.clone());
        async move {
            let _ = tx.send(Msg::Decision { code }).await;
            let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
        }
    };
    if !accepted {
        decline(0).await;
        return Ok(());
    }
    let settings = state.settings();
    let base = PathBuf::from(&settings.download_path);
    tokio::fs::create_dir_all(&base).await.map_err(|e| format!("{}: {e}", base.display()))?;
    if protocol::free_space(&base).is_some_and(|free| free < total) {
        decline(2).await;
        return Err("Not enough free space for this transfer".into());
    }
    let mut parts = protocol::Parts { app: &app, taken: Vec::new() };
    let paths: Vec<PathBuf> = manifest.files.iter().zip(&rel).map(|(f, rp)| parts.claim(&base.join(rp), &src.key, f)).collect();
    for (p, f) in paths.iter().zip(&manifest.files) {
        let parent = p.parent().unwrap_or(&base);
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        std::fs::OpenOptions::new().write(true).create(true).truncate(true).open(p).and_then(|h| h.set_len(f.size)).map_err(|e| format!("{}: {e}", p.display()))?;
    }
    let layout = Layout::new(manifest.files.iter().map(|f| f.size).collect(), block);
    let n = layout.count() as usize;
    let (again_tx, mut again) = mpsc::channel(4);
    let me = Arc::new(In {
        from: src.key.clone(),
        key,
        files: manifest.files.clone(),
        layout,
        slot: slot.min(MAX_MEMBERS as u32),
        count: count.clamp(1, MAX_MEMBERS as u32),
        paths: Mutex::new(paths),
        sealed: Default::default(),
        blocks: Mutex::new(Blocks { have: vec![false; n], wanted: vec![0; n], hashes: vec![None; n], missing: n as u32, bytes: 0 }),
        news: Notify::new(),
        got: broadcast::channel(1024).0,
        peers: Mutex::default(),
        sender: Mutex::new(Some(conn.clone())),
        again: again_tx,
        complete: CancellationToken::new(),
        failed: Mutex::new(None),
        broken: CancellationToken::new(),
        end: CancellationToken::new(),
        serving: AtomicU64::new(0),
    });
    if n == 0 {
        me.complete.cancel();
    }
    state.swarms.lock().unwrap().insert(swarm.clone(), Arc::new(Swarm::In(me.clone())));
    ctl.tx.send(Msg::Decision { code: 1 }).await.map_err(|_| "Connection lost".to_string())?;

    let app2 = app.clone();
    let id2 = id.clone();
    let fut = async move {
        let app = app2;
        let mut guard = Abandon { app: app.clone(), swarm: swarm.clone(), me: me.clone(), conn: CloseOnDrop(Some(conn.clone())), done: false };
        let tops = protocol::manifest_tops(&manifest);
        protocol::started(
            &app,
            protocol::StartedEvent {
                id: &id2,
                direction: "receive",
                peer: &peer,
                via: src.via,
                secure: true,
                file_name: protocol::title(&tops),
                file_count: manifest.files.len(),
                folder: matches!(&tops[..], [one] if one.folder),
                total,
                group: None,
            },
        );
        let mut progress = protocol::Progress::new(&app, &id2, None, total, 0, manifest.files.len());
        let mut conn = conn;
        let mut loading = tokio::spawn(me.clone().download(conn.clone(), None));
        let mut shown = 0;
        let mut tick = tokio::time::interval(Duration::from_millis(250));
        let mut last_report = Instant::now();
        loop {
            let bytes = me.blocks.lock().unwrap().bytes;
            progress.sources = 1 + me.peers.lock().unwrap().len().min(200) as u8;
            progress.add(bytes - shown);
            if bytes != shown && last_report.elapsed() >= Duration::from_millis(200) {
                last_report = Instant::now();
                let _ = ctl.tx.try_send(Msg::Progress { bytes });
            }
            shown = bytes;
            if me.complete.is_cancelled() {
                break;
            }
            let lost = tokio::select! {
                _ = tick.tick() => false,
                _ = me.complete.cancelled() => false,
                _ = me.broken.cancelled() => {
                    let error = me.failed.lock().unwrap().clone().unwrap_or_default();
                    let _ = ctl.tx.send(Msg::Failed { error: error.clone() }).await;
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    return Err(error);
                }
                m = ctl.rx.recv() => match m {
                    Some(Msg::Members { list }) => { me.meet(&app, &swarm, list); false }
                    Some(Msg::End) => return Err("The sender stopped the transfer".into()),
                    Some(_) => false,
                    None => true,
                },
                _ = conn.closed() => true,
            };
            if lost {
                if matches!(conn.close_reason(), Some(ConnectionError::ApplicationClosed(_))) {
                    return Ok(Outcome::Cancelled);
                }
                protocol::reconnecting(&app, &id2);
                loading.abort();
                *me.sender.lock().unwrap() = None;
                let Ok(Some((next, next_ctl))) = tokio::time::timeout(protocol::RESUME_WAIT, again.recv()).await else {
                    return Err("Connection closed by peer".into());
                };
                (conn, ctl) = (next, next_ctl);
                guard.conn.0 = Some(conn.clone());
                *me.sender.lock().unwrap() = Some(conn.clone());
                let _ = ctl.tx.send(Msg::Decision { code: 1 }).await;
                loading = tokio::spawn(me.clone().download(conn.clone(), None));
            }
        }
        loading.abort();

        // Everything is on disk and checked block by block: give the files their names.
        let finish = {
            let (me, base, manifest) = (me.clone(), base.clone(), manifest);
            tokio::task::spawn_blocking(move || -> Result<Option<PathBuf>, String> {
                let mut shown = None;
                // Waits for writes still under way, then stops any further one.
                *me.sealed.write().unwrap() = true;
                for (i, (f, rp)) in manifest.files.iter().zip(&rel).enumerate() {
                    let target = base.join(rp);
                    let to = protocol::unique_path(&target);
                    let mut paths = me.paths.lock().unwrap();
                    std::fs::rename(&paths[i], &to).map_err(|e| format!("{}: {e}", to.display()))?;
                    paths[i] = to.clone();
                    drop(paths);
                    protocol::mark_from_network(&to);
                    protocol::set_mtime(&to, f.mtime);
                    if shown.is_none() {
                        shown = match rp.components().count() {
                            1 => Some(to),
                            _ => rp.components().next().map(|c| base.join(c)),
                        };
                    }
                }
                for d in &dirs {
                    let dir = base.join(d);
                    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
                    if shown.is_none() {
                        shown = d.components().next().map(|c| base.join(c));
                    }
                }
                Ok(shown)
            })
        };
        let shown = finish.await.map_err(|e| e.to_string())??;
        progress.emit();
        let _ = ctl.tx.send(Msg::Progress { bytes: total }).await;
        let _ = ctl.tx.send(Msg::Done).await;
        guard.done = true;
        // Stay and help the others until the sender says that everyone is through.
        let (helper, app, swarm) = (me.clone(), app.clone(), swarm.clone());
        tokio::spawn(async move {
            let ended = async {
                while let Some(m) = ctl.rx.recv().await {
                    match m {
                        Msg::Members { list } => helper.meet(&app, &swarm, list),
                        Msg::End => break,
                        _ => {}
                    }
                }
            };
            let _ = tokio::time::timeout(Duration::from_secs(6 * 3600), ended).await;
            // Let a block that is just leaving arrive.
            for _ in 0..50 {
                if helper.serving.load(Ordering::SeqCst) == 0 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            helper.end.cancel();
            remove(&app, &swarm);
            conn.close(0u32.into(), b"done");
        });
        Ok(Outcome::Done(shown))
    };
    // `parts` stays claimed until the transfer is over.
    protocol::run_transfer(app.clone(), id, fut).await;
    drop(parts);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_cover_the_files_exactly() {
        let l = Layout::new(vec![10, 0, 25, 3], 16);
        assert_eq!((l.total, l.count()), (38, 3));
        assert_eq!(l.spans(0), [(0, 0, 10), (2, 0, 6)]);
        assert_eq!(l.spans(1), [(2, 6, 16)]);
        assert_eq!(l.spans(2), [(2, 22, 3), (3, 0, 3)]);
        assert_eq!((0..l.count()).map(|i| l.len(i)).sum::<u64>(), l.total);
    }

    #[test]
    fn block_size_and_bitmap() {
        assert_eq!(Layout::block_for(0), MIN_BLOCK);
        assert_eq!(Layout::block_for(u64::MAX / 2), MAX_BLOCK);
        assert!(Layout::block_for(1 << 31).is_power_of_two());
        let have = [true, false, false, true, true, false, false, false, false, true];
        assert_eq!(hex_to_bits(&bits_to_hex(&have), have.len()), have);
    }
}
