//! Android notifications and the background service, via JNI into `GigaNotify.kt`.
//! Rust posts JSON commands to `GigaNotify.post`; notification buttons call back into
//! `nativeRespond` / `nativeCancel` below. Works while the activity is gone, as long as
//! the foreground service keeps the process alive.

use jni::objects::{JClass, JObject, JString, JValue};
use jni::sys::jboolean;
use jni::JNIEnv;
use serde_json::json;
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};

use crate::desktop::text;
use crate::state::AppState;

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    let tv = call("tv", "Z", "", |_, v| v.z()).unwrap_or(false);
    app.state::<AppState>().tv.store(tv, std::sync::atomic::Ordering::SeqCst);
    service(app);
    crate::desktop::take_share_inbox(app);
}

/// An incoming call: a ringing notification with Accept / Decline.
pub fn ring(app: &AppHandle, id: &str, title: &str, body: &str) {
    post(json!({
        "kind": "call", "id": id, "title": title, "text": body,
        "accept": text(app, "accept", ""), "decline": text(app, "decline", ""),
    }));
}

/// Calls the static `GigaNotify.{method}(Context, String)` and reads its result with `read`.
fn call<T>(
    method: &str,
    ret: &str,
    arg: &str,
    read: impl FnOnce(&mut JNIEnv, jni::objects::JValueOwned) -> jni::errors::Result<T>,
) -> jni::errors::Result<T> {
    let ctx = ndk_context::android_context();
    let vm = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) }?;
    let mut env = vm.attach_current_thread()?;
    let context = unsafe { JObject::from_raw(ctx.context().cast()) };
    // FindClass from a non-Java thread only sees system classes: go through the app's class loader.
    let loader = env.call_method(&context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?.l()?;
    let name = env.new_string("io.github.emre1001.gigashare.GigaNotify")?;
    let class: JClass = env
        .call_method(&loader, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", &[JValue::Object(&name)])?
        .l()?
        .into();
    let arg = env.new_string(arg)?;
    let r = env.call_static_method(
        class,
        method,
        format!("(Landroid/content/Context;Ljava/lang/String;){ret}"),
        &[JValue::Object(&context), JValue::Object(&arg)],
    );
    if r.is_err() && env.exception_check()? {
        env.exception_describe()?;
        env.exception_clear()?;
    }
    read(&mut env, r?)
}

fn post(cmd: serde_json::Value) {
    if let Err(e) = call("post", "V", &cmd.to_string(), |_, _| Ok(())) {
        log::warn!("Android notification failed: {e}");
    }
}

/// Something in a picked folder. `name` is the path inside it; folders are only listed when empty.
#[derive(serde::Deserialize)]
pub struct TreeEntry {
    #[serde(default)]
    pub uri: String,
    pub name: String,
    #[serde(default)]
    pub dir: bool,
    /// -1: unknown.
    #[serde(default)]
    pub size: i64,
    #[serde(default)]
    pub mtime: i64,
}

/// Everything in a folder picked with the system's folder picker.
pub fn list_tree(uri: &str) -> Result<Vec<TreeEntry>, String> {
    let json = call("listTree", "Ljava/lang/String;", uri, |env, v| {
        let s = JString::from(v.l()?);
        Ok(jstr(env, &s))
    })
    .map_err(|e| format!("Cannot read the folder: {e}"))?;
    serde_json::from_str(&json).map_err(|_| format!("Cannot read the folder: {json}"))
}

pub fn open_uri(uri: &str) -> std::io::Result<std::fs::File> {
    use std::os::fd::FromRawFd;
    let fd = call("openFd", "I", uri, |_, v| v.i()).map_err(|e| std::io::Error::other(e.to_string()))?;
    if fd < 0 {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "cannot be opened"));
    }
    // Kotlin detached it: it belongs to us now.
    Ok(unsafe { std::fs::File::from_raw_fd(fd) })
}

/// Starts or stops the foreground service ("keep running in background" setting).
pub fn service(app: &AppHandle) {
    let on = app.state::<AppState>().settings().minimize_to_tray;
    post(json!({
        "kind": "service", "on": on, "title": text(app, "bgTitle", ""), "text": text(app, "bgText", ""), "stop": text(app, "stop", ""),
        // Shown when the system ended the process: Rust is not there any more to translate it.
        "pausedTitle": text(app, "pausedTitle", ""), "pausedText": text(app, "pausedText", ""),
    }));
}

pub fn request(app: &AppHandle, id: &str, title: &str, body: &str) {
    post(json!({
        "kind": "request", "id": id, "title": title, "text": body,
        "accept": text(app, "accept", ""), "decline": text(app, "decline", ""),
    }));
}

/// A chat message; the notification collects the conversation and offers an inline reply.
pub fn message(app: &AppHandle, peer: &str, name: &str, body: &str) {
    post(json!({
        "kind": "message", "id": format!("chat:{peer}"), "peer": peer, "title": name, "text": body,
        "you": text(app, "you", ""), "reply": text(app, "reply", ""), "markRead": text(app, "markRead", ""),
    }));
}

/// `percent` < 0 shows an indeterminate bar.
pub fn progress(app: &AppHandle, id: &str, title: &str, body: &str, percent: i32) {
    post(json!({ "kind": "progress", "id": id, "title": title, "text": body, "percent": percent, "cancel": text(app, "cancel", "") }));
}

/// With a `path` (received files) the notification opens it, and the gallery learns about it.
pub fn finished(app: &AppHandle, id: &str, title: &str, body: &str, path: Option<&str>) {
    post(json!({ "kind": "done", "id": id, "title": title, "text": body, "path": path, "open": text(app, "open", "") }));
}

pub fn open_file(path: &str) {
    post(json!({ "kind": "open", "path": path }));
}

pub fn clear(id: &str) {
    post(json!({ "kind": "clear", "id": id }));
}

/// The real file name of a `content://` URI (OpenableColumns.DISPLAY_NAME), e.g. "IMG_2041.jpg"
/// where the URI itself only says ".../media/1000018234".
pub fn display_name(uri: &str) -> Option<String> {
    let res = (|| -> jni::errors::Result<Option<String>> {
        let ctx = ndk_context::android_context();
        let vm = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) }?;
        let mut env = vm.attach_current_thread()?;
        let context = unsafe { JObject::from_raw(ctx.context().cast()) };
        let resolver = env.call_method(&context, "getContentResolver", "()Landroid/content/ContentResolver;", &[])?.l()?;
        let juri = env.new_string(uri)?;
        let parsed = env
            .call_static_method("android/net/Uri", "parse", "(Ljava/lang/String;)Landroid/net/Uri;", &[JValue::Object(&juri)])?
            .l()?;
        let col = env.new_string("_display_name")?;
        let cols = env.new_object_array(1, "java/lang/String", &col)?;
        let null = JObject::null();
        let cursor = env
            .call_method(
                &resolver,
                "query",
                "(Landroid/net/Uri;[Ljava/lang/String;Ljava/lang/String;[Ljava/lang/String;Ljava/lang/String;)Landroid/database/Cursor;",
                &[JValue::Object(&parsed), JValue::Object(&cols), JValue::Object(&null), JValue::Object(&null), JValue::Object(&null)],
            )?
            .l()?;
        if cursor.is_null() {
            return Ok(None);
        }
        let mut name = None;
        if env.call_method(&cursor, "moveToFirst", "()Z", &[])?.z()? {
            let v = env.call_method(&cursor, "getString", "(I)Ljava/lang/String;", &[JValue::Int(0)])?.l()?;
            if !v.is_null() {
                name = Some(jstr(&mut env, &JString::from(v)));
            }
        }
        let _ = env.call_method(&cursor, "close", "()V", &[]);
        Ok(name)
    })();
    match res {
        Ok(n) => n.filter(|n| !n.trim().is_empty()),
        Err(e) => {
            if let Ok(vm) = unsafe { jni::JavaVM::from_raw(ndk_context::android_context().vm().cast()) } {
                if let Ok(env) = vm.attach_current_thread() {
                    if env.exception_check().unwrap_or(false) {
                        let _ = env.exception_clear();
                    }
                }
            }
            log::warn!("display name for {uri}: {e}");
            None
        }
    }
}

fn jstr(env: &mut JNIEnv, s: &JString) -> String {
    env.get_string(s).map(Into::into).unwrap_or_default()
}

#[no_mangle]
pub extern "system" fn Java_io_github_emre1001_gigashare_GigaNotify_nativeRespond(mut env: JNIEnv, _: JClass, id: JString, accept: jboolean) {
    let id = jstr(&mut env, &id);
    if let Some(app) = APP.get() {
        crate::desktop::respond(app, &id, accept != 0);
    }
}

/// A new activity was created while the process kept running in the background (the user had
/// swiped the app away): give it a webview again. No-op on first launch, where the config window exists.
#[no_mangle]
pub extern "system" fn Java_io_github_emre1001_gigashare_GigaNotify_nativeEnsureWindow(_: JNIEnv, _: JClass) {
    let Some(app) = APP.get() else { return };
    if app.get_webview_window("main").is_some() {
        return;
    }
    // Called on the Android main thread, which the event loop also runs on: build from elsewhere.
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(cfg) = app.config().app.windows.first() {
            if let Err(e) = tauri::WebviewWindowBuilder::from_config(&app, cfg).and_then(|b| b.build()) {
                log::error!("Cannot recreate window: {e}");
            }
        }
    });
}

#[no_mangle]
pub extern "system" fn Java_io_github_emre1001_gigashare_GigaNotify_nativeCancel(mut env: JNIEnv, _: JClass, id: JString) {
    let id = jstr(&mut env, &id);
    if let Some(app) = APP.get() {
        crate::desktop::cancel(app, &id);
    }
}

/// Inline reply from a message notification.
#[no_mangle]
pub extern "system" fn Java_io_github_emre1001_gigashare_GigaNotify_nativeReply(mut env: JNIEnv, _: JClass, peer: JString, body: JString) {
    let (peer, body) = (jstr(&mut env, &peer), jstr(&mut env, &body));
    let Some(app) = APP.get() else { return };
    // Called on the main thread: writing the history belongs elsewhere.
    std::thread::spawn(move || {
        crate::messages::mark_read(app, &peer);
        let new = crate::messages::New { kind: crate::messages::Kind::Text, text: body, reply: None, media: None };
        if let Err(e) = crate::messages::send(app, &peer, new) {
            log::warn!("reply: {e}");
        }
    });
}

#[no_mangle]
pub extern "system" fn Java_io_github_emre1001_gigashare_GigaNotify_nativeMarkRead(mut env: JNIEnv, _: JClass, peer: JString) {
    let peer = jstr(&mut env, &peer);
    if let Some(app) = APP.get() {
        std::thread::spawn(move || crate::messages::mark_read(app, &peer));
    }
}

/// "Stop" on the background notification: same as switching the setting off.
#[no_mangle]
pub extern "system" fn Java_io_github_emre1001_gigashare_GigaNotify_nativeStopBackground(_: JNIEnv, _: JClass) {
    let Some(app) = APP.get() else { return };
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let s = crate::state::Settings { minimize_to_tray: false, ..state.settings() };
        if state.save_settings(s.clone()).is_ok() {
            use tauri::Emitter;
            let _ = app.emit("settings_changed", s);
            service(app);
        }
    });
}

/// The local-network permission was just granted, or the network changed: search right away.
#[no_mangle]
pub extern "system" fn Java_io_github_emre1001_gigashare_GigaNotify_nativeRescan(_: JNIEnv, _: JClass) {
    if let Some(app) = APP.get() {
        crate::discovery::scan_now(app);
        crate::p2p::network_changed(app);
    }
}

#[no_mangle]
pub extern "system" fn Java_io_github_emre1001_gigashare_GigaNotify_nativeShared(_: JNIEnv, _: JClass) {
    let Some(app) = APP.get() else { return };
    // Called from the activity: reading the inbox belongs elsewhere.
    std::thread::spawn(move || crate::desktop::take_share_inbox(app));
}

#[no_mangle]
pub extern "system" fn Java_io_github_emre1001_gigashare_GigaNotify_nativeScreen(_: JNIEnv, _: JClass, on: jboolean) {
    if let Some(app) = APP.get() {
        app.state::<AppState>().screen_on.store(on != 0, std::sync::atomic::Ordering::SeqCst);
        if on != 0 {
            crate::discovery::scan_now(app);
        }
    }
}
