//! Opening received files, and a small file browser for places without a system file dialog
//! (looking into a received folder on Android, choosing what to send on a TV).

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

use crate::state::AppState;

const MAX_ENTRIES: usize = 2000;
/// Opening one of these starts a program. They are only ever shown in their folder.
const PROGRAMS: &[&str] = &[
    "exe", "msi", "bat", "cmd", "com", "scr", "ps1", "vbs", "vbe", "js", "jse", "wsf", "hta", "jar", "lnk", "reg", "cpl", "msc", "pif", "sh", "run", "appimage", "desktop",
];

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    dir: bool,
    size: u64,
    mtime: u64,
}

#[derive(Serialize)]
pub struct Listing {
    path: String,
    /// `None` at the top of what may be browsed.
    parent: Option<String>,
    entries: Vec<Entry>,
}

/// Where the browser may look: what was received, and the user's own storage.
fn roots(app: &AppHandle) -> Vec<PathBuf> {
    let mut out = vec![PathBuf::from(app.state::<AppState>().settings().download_path)];
    if cfg!(target_os = "android") {
        out.push("/storage/emulated/0".into());
    } else {
        out.extend(dirs::home_dir());
    }
    out.iter().filter_map(|p| p.canonicalize().ok()).collect()
}

/// `\\?\C:\…` → `C:\…`, so that paths look (and compare) like the ones everything else uses.
fn plain(p: &Path) -> String {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC") => rest.to_string(),
        _ => s.into_owned(),
    }
}

/// `dir` = `None`: the folder for received files.
#[tauri::command]
pub async fn list_dir(app: AppHandle, dir: Option<String>) -> Result<Listing, String> {
    tauri::async_runtime::spawn_blocking(move || list(&app, dir)).await.map_err(|e| e.to_string())?
}

fn list(app: &AppHandle, dir: Option<String>) -> Result<Listing, String> {
    let download = app.state::<AppState>().settings().download_path;
    let wanted = PathBuf::from(dir.unwrap_or_else(|| download.clone()));
    if wanted == Path::new(&download) {
        let _ = std::fs::create_dir_all(&wanted);
    }
    let real = wanted.canonicalize().map_err(|_| "The file is no longer there".to_string())?;
    let roots = roots(app);
    if !roots.iter().any(|r| real.starts_with(r)) {
        return Err("This folder cannot be shown".into());
    }
    let mut entries: Vec<Entry> = std::fs::read_dir(&real)
        .map_err(|e| format!("Cannot read the folder: {e}"))?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name.ends_with(".part") {
                return None;
            }
            let meta = e.metadata().ok()?;
            Some(Entry {
                path: plain(&e.path()),
                dir: meta.is_dir(),
                size: if meta.is_dir() { 0 } else { meta.len() },
                mtime: crate::protocol::millis(meta.modified()).unwrap_or(0),
                name,
            })
        })
        .take(MAX_ENTRIES)
        .collect();
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    let parent = real.parent().filter(|p| roots.iter().any(|r| p.starts_with(r))).map(plain);
    Ok(Listing { path: plain(&real), parent, entries })
}

fn is_program(path: &Path) -> bool {
    path.extension().is_some_and(|e| PROGRAMS.contains(&e.to_string_lossy().to_lowercase().as_str()))
}

/// Desktop: opens the file with its usual program. Returns `false` when it was only shown in its folder.
#[tauri::command]
pub fn open_file(path: String) -> Result<bool, String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err("The file is no longer there".into());
    }
    #[cfg(target_os = "android")]
    {
        crate::android::open_file(&path);
        Ok(true)
    }
    #[cfg(not(target_os = "android"))]
    {
        if p.is_file() && is_program(p) {
            tauri_plugin_opener::reveal_item_in_dir(p).map_err(|e| e.to_string())?;
            return Ok(false);
        }
        tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_are_not_started() {
        assert!(is_program(Path::new("a/Setup.EXE")) && is_program(Path::new("x.ps1")));
        assert!(!is_program(Path::new("photo.jpg")) && !is_program(Path::new("noext")) && !is_program(Path::new("video.mp4")));
    }

    #[test]
    fn verbatim_prefix_is_dropped() {
        assert_eq!(plain(Path::new(r"\\?\C:\a\b")), r"C:\a\b");
        assert_eq!(plain(Path::new("/storage/emulated/0")), "/storage/emulated/0");
    }
}
