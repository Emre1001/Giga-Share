//! iPhone & browser: a small HTTP server on the LAN, so Apple devices (and any phone or PC without
//! Giga-Share) can exchange files from Safari or any browser. Real AirDrop needs Apple's AWDL Wi-Fi
//! link, which Windows and Android cannot speak; the browser works on every iPhone, iPad and Mac.
//!
//! All routes live under a secret token: `http://<ip>:52527/<token>/…`, shown as a QR code.
//!   GET  /                 page (web/index.html)
//!   GET  /api/info         device name + files this device shares; also marks the browser as connected
//!   POST /api/offer        {files:[{name,size}]} → the user here is asked → {id, accepted}
//!   PUT  /api/upload/{id}/{index}   one file body, in manifest order
//!   POST /api/cancel/{id}
//!   GET  /dl/{file}        download a shared file (`?inline=1` opens it in the browser)
//! Uploads always need a click on Accept; downloads only see files the user shared here.

use bytes::Bytes;
use futures_util::TryStreamExt;
use http_body_util::{combinators::BoxBody, BodyExt, Full, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::Serialize;
use std::collections::HashMap;
use std::convert::Infallible;
use std::net::IpAddr;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, oneshot};

use crate::protocol::{self, FileEntry, LocalFile, Upload};
use crate::state::AppState;

pub const PORT: u16 = 52527;
const PAGE: &str = include_str!("../web/index.html");
const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");
const MAX_OFFER_JSON: usize = 4 << 20;
const CLIENT_TTL: Duration = Duration::from_secs(8);

type Body = BoxBody<Bytes, std::io::Error>;

pub struct WebShare {
    token: String,
    port: u16,
    server: tauri::async_runtime::JoinHandle<()>,
    outbox: Vec<OutFile>,
    uploads: HashMap<String, mpsc::Sender<Upload>>,
    /// Browsers that polled recently: ip → (name, last seen).
    clients: HashMap<IpAddr, (String, Instant)>,
}

#[derive(Clone)]
struct OutFile {
    id: String,
    path: PathBuf,
    name: String,
    size: u64,
}

#[derive(Serialize, Clone)]
pub struct SharedFile {
    id: String,
    name: String,
    size: u64,
}

#[derive(Serialize, Clone, Default)]
pub struct WebStatus {
    running: bool,
    urls: Vec<String>,
    files: Vec<SharedFile>,
    clients: Vec<String>,
}

fn shared(files: &[OutFile]) -> Vec<SharedFile> {
    files.iter().map(|f| SharedFile { id: f.id.clone(), name: f.name.clone(), size: f.size }).collect()
}

pub fn status(app: &AppHandle) -> WebStatus {
    let state = app.state::<AppState>();
    let web = state.web.lock().unwrap();
    let Some(w) = web.as_ref() else { return WebStatus::default() };
    let mut clients: Vec<String> = w.clients.values().map(|(n, _)| n.clone()).collect();
    clients.sort();
    clients.dedup();
    WebStatus {
        running: true,
        urls: crate::discovery::local_ips().into_iter().map(|ip| format!("http://{ip}:{}/{}", w.port, w.token)).collect(),
        files: shared(&w.outbox),
        clients,
    }
}

fn emit(app: &AppHandle) {
    let _ = app.emit("web_status", status(app));
}

fn token(app: &AppHandle, renew: bool) -> String {
    let path = app.state::<AppState>().config_dir.join("web.token");
    if !renew {
        if let Ok(t) = std::fs::read_to_string(&path) {
            let t = t.trim();
            if t.len() >= 8 && t.chars().all(|c| c.is_ascii_alphanumeric()) {
                return t.to_string();
            }
        }
    }
    let t: String = uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
    let _ = std::fs::write(&path, &t);
    t
}

/// Starts the server (no-op when running) and remembers that it should run after a restart.
pub fn start(app: &AppHandle) -> Result<WebStatus, String> {
    let state = app.state::<AppState>();
    if state.web.lock().unwrap().is_none() {
        let listener = std::net::TcpListener::bind(("0.0.0.0", PORT))
            .or_else(|_| std::net::TcpListener::bind(("0.0.0.0", 0)))
            .map_err(|e| format!("Cannot open the browser share: {e}"))?;
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let app2 = app.clone();
        let server = tauri::async_runtime::spawn(async move {
            let listener = match tokio::net::TcpListener::from_std(listener) {
                Ok(l) => l,
                Err(e) => return log::error!("browser share: {e}"),
            };
            let mut tick = tokio::time::interval(Duration::from_secs(3));
            loop {
                tokio::select! {
                    acc = listener.accept() => {
                        let Ok((stream, addr)) = acc else {
                            tokio::time::sleep(Duration::from_millis(200)).await;
                            continue;
                        };
                        let app = app2.clone();
                        let ip = addr.ip().to_canonical();
                        tauri::async_runtime::spawn(async move {
                            let svc = hyper::service::service_fn(move |req| handle(app.clone(), ip, req));
                            let _ = hyper::server::conn::http1::Builder::new()
                                .serve_connection(TokioIo::new(stream), svc)
                                .await;
                        });
                    }
                    _ = tick.tick() => prune_clients(&app2),
                }
            }
        });
        *state.web.lock().unwrap() = Some(WebShare {
            token: token(app, false),
            port,
            server,
            outbox: Vec::new(),
            uploads: HashMap::new(),
            clients: HashMap::new(),
        });
    }
    set_enabled(app, true);
    emit(app);
    Ok(status(app))
}

pub fn stop(app: &AppHandle) {
    if let Some(w) = app.state::<AppState>().web.lock().unwrap().take() {
        w.server.abort();
    }
    set_enabled(app, false);
    emit(app);
}

fn set_enabled(app: &AppHandle, on: bool) {
    let state = app.state::<AppState>();
    let mut s = state.settings();
    if s.web_share != on {
        s.web_share = on;
        let _ = state.save_settings(s);
    }
}

/// New secret link: browsers holding the old one lose access.
pub fn reset_link(app: &AppHandle) -> WebStatus {
    let t = token(app, true);
    if let Some(w) = app.state::<AppState>().web.lock().unwrap().as_mut() {
        w.token = t;
        w.clients.clear();
    }
    emit(app);
    status(app)
}

/// Offers files (folders expanded) for download in the browser.
pub fn share(app: &AppHandle, paths: &[String]) -> Result<WebStatus, String> {
    let files = protocol::collect_files(paths)?;
    {
        let state = app.state::<AppState>();
        let mut web = state.web.lock().unwrap();
        let w = web.as_mut().ok_or("The browser share is off")?;
        for f in files {
            w.outbox.retain(|o| o.path != f.path);
            w.outbox.push(OutFile {
                id: uuid::Uuid::new_v4().simple().to_string()[..10].to_string(),
                path: f.path,
                name: f.entry.name,
                size: f.entry.size,
            });
        }
    }
    emit(app);
    Ok(status(app))
}

/// Stops sharing one file, or all with `None`.
pub fn unshare(app: &AppHandle, id: Option<String>) -> WebStatus {
    if let Some(w) = app.state::<AppState>().web.lock().unwrap().as_mut() {
        match id {
            Some(id) => w.outbox.retain(|f| f.id != id),
            None => w.outbox.clear(),
        }
    }
    emit(app);
    status(app)
}

fn prune_clients(app: &AppHandle) {
    let changed = {
        let state = app.state::<AppState>();
        let mut web = state.web.lock().unwrap();
        let Some(w) = web.as_mut() else { return };
        let before = w.clients.len();
        w.clients.retain(|_, (_, seen)| seen.elapsed() < CLIENT_TTL);
        before != w.clients.len()
    };
    if changed {
        emit(app);
    }
}

// ── HTTP ────────────────────────────────────────────────────────────────────

fn full(status: StatusCode, ctype: &str, body: impl Into<Bytes>) -> Response<Body> {
    Response::builder()
        .status(status)
        .header("Content-Type", ctype)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .body(Full::new(body.into()).map_err(|never| match never {}).boxed())
        .unwrap()
}

fn json(status: StatusCode, v: serde_json::Value) -> Response<Body> {
    full(status, "application/json", v.to_string())
}

fn error(status: StatusCode, msg: &str) -> Response<Body> {
    json(status, serde_json::json!({ "error": msg }))
}

/// "iPhone", "iPad", "Mac"… from the page's own guess (it can tell an iPad from a Mac) or the User-Agent.
fn client_name(req: &Request<Incoming>) -> String {
    let given = req
        .headers()
        .get("x-giga-device")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().chars().filter(|c| !c.is_control()).take(40).collect::<String>())
        .filter(|s| !s.is_empty());
    if let Some(n) = given {
        return n;
    }
    let ua = req.headers().get("user-agent").and_then(|v| v.to_str().ok()).unwrap_or("");
    let dev = [("iPhone", "iPhone"), ("iPad", "iPad"), ("Macintosh", "Mac"), ("Android", "Android"), ("Windows", "Windows PC"), ("Linux", "Linux PC")]
        .iter()
        .find(|(k, _)| ua.contains(k))
        .map(|(_, v)| *v)
        .unwrap_or("Browser");
    dev.to_string()
}

async fn handle(app: AppHandle, ip: IpAddr, req: Request<Incoming>) -> Result<Response<Body>, Infallible> {
    let token = match app.state::<AppState>().web.lock().unwrap().as_ref() {
        Some(w) => w.token.clone(),
        None => return Ok(error(StatusCode::SERVICE_UNAVAILABLE, "off")),
    };
    let path = req.uri().path().to_string();
    let mut parts = path.trim_start_matches('/').split('/');
    if parts.next() != Some(token.as_str()) {
        return Ok(full(StatusCode::NOT_FOUND, "text/plain; charset=utf-8", "Giga-Share: this link is not valid (any more). Scan the QR code in the app again."));
    }
    let rest: Vec<&str> = parts.filter(|p| !p.is_empty()).collect();
    let res = match (req.method().clone(), rest.as_slice()) {
        (Method::GET, []) => {
            if !path.ends_with('/') {
                // Relative URLs in the page need the trailing slash.
                Response::builder()
                    .status(StatusCode::FOUND)
                    .header("Location", format!("/{token}/"))
                    .body(Full::new(Bytes::new()).map_err(|never| match never {}).boxed())
                    .unwrap()
            } else {
                full(StatusCode::OK, "text/html; charset=utf-8", PAGE)
            }
        }
        (Method::GET, ["icon.png"]) => full(StatusCode::OK, "image/png", ICON),
        (Method::GET, ["api", "info"]) => info(&app, ip, client_name(&req)),
        (Method::POST, ["api", "offer"]) => offer(&app, client_name(&req), req).await,
        (Method::PUT, ["api", "upload", id, index]) => {
            let (id, index) = (id.to_string(), index.parse::<usize>().unwrap_or(usize::MAX));
            upload(&app, id, index, req).await
        }
        (Method::POST, ["api", "cancel", id]) => {
            crate::desktop::cancel(&app, id);
            json(StatusCode::OK, serde_json::json!({}))
        }
        (Method::GET, ["dl", file]) => {
            let inline = req.uri().query().is_some_and(|q| q.split('&').any(|p| p == "inline=1"));
            download(&app, file, inline, client_name(&req)).await
        }
        _ => error(StatusCode::NOT_FOUND, "not found"),
    };
    Ok(res)
}

fn info(app: &AppHandle, ip: IpAddr, client: String) -> Response<Body> {
    let state = app.state::<AppState>();
    let (files, new_client) = {
        let mut web = state.web.lock().unwrap();
        let Some(w) = web.as_mut() else { return error(StatusCode::SERVICE_UNAVAILABLE, "off") };
        let new = w.clients.insert(ip, (client, Instant::now())).is_none();
        (shared(&w.outbox), new)
    };
    if new_client {
        emit(app);
    }
    let s = state.settings();
    json(
        StatusCode::OK,
        serde_json::json!({ "name": s.device_name, "os": crate::state::os_type(), "files": files }),
    )
}

#[derive(serde::Deserialize)]
struct Offer {
    files: Vec<FileEntry>,
}

/// Removes a finished/cancelled transfer's upload channel.
struct UploadSlot {
    app: AppHandle,
    id: String,
}

impl Drop for UploadSlot {
    fn drop(&mut self) {
        if let Some(w) = self.app.state::<AppState>().web.lock().unwrap().as_mut() {
            w.uploads.remove(&self.id);
        }
    }
}

/// Cancels the request if the browser goes away before the user answered.
struct LeaveGuard {
    app: AppHandle,
    id: String,
    armed: bool,
}

impl Drop for LeaveGuard {
    fn drop(&mut self) {
        if self.armed {
            crate::desktop::cancel(&self.app, &self.id);
        }
    }
}

async fn offer(app: &AppHandle, client: String, req: Request<Incoming>) -> Response<Body> {
    let body = match http_body_util::Limited::new(req.into_body(), MAX_OFFER_JSON).collect().await {
        Ok(b) => b.to_bytes(),
        Err(_) => return error(StatusCode::PAYLOAD_TOO_LARGE, "file list too large"),
    };
    let Ok(offer) = serde_json::from_slice::<Offer>(&body) else {
        return error(StatusCode::BAD_REQUEST, "bad file list");
    };
    if offer.files.is_empty() {
        return error(StatusCode::BAD_REQUEST, "no files");
    }
    if let Some(bad) = offer.files.iter().find(|f| protocol::sanitize_name(&f.name).is_none()) {
        return error(StatusCode::BAD_REQUEST, &format!("unsafe file name: {}", bad.name));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let (up_tx, up_rx) = mpsc::channel(1);
    match app.state::<AppState>().web.lock().unwrap().as_mut() {
        Some(w) => {
            w.uploads.insert(id.clone(), up_tx);
        }
        None => return error(StatusCode::SERVICE_UNAVAILABLE, "off"),
    }
    let (dec_tx, dec_rx) = oneshot::channel();
    let slot = UploadSlot { app: app.clone(), id: id.clone() };
    let peer = peer_label(&client);
    let (app2, id2) = (app.clone(), id.clone());
    let fut = async move {
        let _slot = slot;
        protocol::receive_uploads(app2, id2, peer, offer.files, dec_tx, up_rx).await
    };
    protocol::spawn_transfer(app.clone(), id.clone(), fut);
    let mut guard = LeaveGuard { app: app.clone(), id: id.clone(), armed: true };
    let accepted = dec_rx.await.unwrap_or(false);
    guard.armed = false;
    json(StatusCode::OK, serde_json::json!({ "id": id, "accepted": accepted }))
}

async fn upload(app: &AppHandle, id: String, index: usize, req: Request<Incoming>) -> Response<Body> {
    let tx = app.state::<AppState>().web.lock().unwrap().as_ref().and_then(|w| w.uploads.get(&id).cloned());
    let Some(tx) = tx else { return error(StatusCode::GONE, "transfer is over") };
    let (done_tx, done_rx) = oneshot::channel();
    let body: protocol::ByteStream = Box::pin(req.into_body().into_data_stream().map_err(|e| e.to_string()));
    if tx.send(Upload { index, body, done: done_tx }).await.is_err() {
        return error(StatusCode::GONE, "transfer is over");
    }
    match done_rx.await {
        Ok(Ok(())) => json(StatusCode::OK, serde_json::json!({})),
        Ok(Err(e)) => error(StatusCode::INTERNAL_SERVER_ERROR, &e),
        Err(_) => error(StatusCode::GONE, "cancelled"),
    }
}

/// "iPhone · Browser" in transfers and prompts; a plain "Browser" stays as it is.
fn peer_label(client: &str) -> String {
    if client == "Browser" { client.to_string() } else { format!("{client} · Browser") }
}

fn mime(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "pdf" => "application/pdf",
        "txt" | "md" | "csv" => "text/plain; charset=utf-8",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// `filename*=` (RFC 5987) so non-ASCII names survive; plus an ASCII fallback.
fn disposition(name: &str, inline: bool) -> String {
    let base = name.rsplit('/').next().unwrap_or(name);
    let ascii: String = base.chars().map(|c| if c.is_ascii_graphic() && c != '"' && c != '\\' || c == ' ' { c } else { '_' }).collect();
    let mut enc = String::new();
    for b in base.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            enc.push(b as char);
        } else {
            enc.push_str(&format!("%{b:02X}"));
        }
    }
    format!("{}; filename=\"{ascii}\"; filename*=UTF-8''{enc}", if inline { "inline" } else { "attachment" })
}

async fn download(app: &AppHandle, file: &str, inline: bool, client: String) -> Response<Body> {
    let f = app.state::<AppState>().web.lock().unwrap().as_ref().and_then(|w| w.outbox.iter().find(|o| o.id == file).cloned());
    let Some(f) = f else { return error(StatusCode::NOT_FOUND, "no longer shared") };
    let size = match tokio::fs::metadata(&f.path).await {
        Ok(m) => m.len(),
        Err(_) => return error(StatusCode::NOT_FOUND, "file is gone"),
    };
    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(4);
    let id = uuid::Uuid::new_v4().to_string();
    let local = LocalFile { path: f.path.clone(), entry: FileEntry { name: f.name.clone(), size } };
    protocol::spawn_transfer(app.clone(), id.clone(), protocol::send_to_browser(app.clone(), id, peer_label(&client), local, tx));
    let stream = futures_util::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|x| (x.map(Frame::data), rx)) });
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", mime(&f.name))
        .header("Content-Length", size)
        .header("Content-Disposition", disposition(&f.name, inline))
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(StreamBody::new(stream).boxed())
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_disposition() {
        assert_eq!(disposition("a/b c.txt", false), "attachment; filename=\"b c.txt\"; filename*=UTF-8''b%20c.txt");
        assert_eq!(disposition("Ölbild.jpg", true), "inline; filename=\"_lbild.jpg\"; filename*=UTF-8''%C3%96lbild.jpg");
    }
}
