# Giga-Share

Cross-platform file sharing app. Tauri v2 (Rust + React). Targets Windows, macOS (CI only), Linux and Android incl. Android TV.

## Architecture

Backend rewritten from scratch 2026-10-15 (the old `src-tauri/` was never committed and was lost).

- **Discovery** (`discovery.rs`): UDP 52525 every 2 s. Hello `GIGASHARE_V3:{instance_id}|{name}|{device_type}|{port}|{os_type}|{p2p_id}` (unchanged since 1.0), extra packet `GIGASHARE_X1:{instance_id}|{quic_port}` (1.2+, enables encrypted LAN transfers), bye `GIGASHARE_BYE:{instance_id}`. Sent as subnet broadcast + multicast 239.255.52.52 + directly to known peers and `settings.lan_hosts`; a hello is answered directly, so one working direction is enough. While nobody is found, or on `scan_now`, the /24 is swept by unicast. Peers expire after 14 s. `LanStatus {ips, blocked, vpn}` (event `lan_status`) tells the UI why nothing is found.
- **Android 17 local network permission**: with `targetSdk 37` all LAN traffic is blocked until the runtime permission `ACCESS_LOCAL_NETWORK` is granted; `MainActivity` asks for it at start, Settings and the Send page offer it again.
- **Transfer protocol** (`protocol.rs`, shared by LAN + Online): v4 magic `GSH4`, v3 `GSH3` still spoken with 1.0/1.1. u32-len JSON manifest → receiver u8 decision → u32-len JSON resume offsets (v4: with a BLAKE3 prefix hash, so a foreign `.part` is never continued) → raw file bytes (v4: BLAKE3 hash per file) → receiver u8 final ack. Remote names sanitized (no `..`, absolute, Windows-reserved).
- **Folders** (1.2.1): sent file by file, never packed. The manifest has optional `mtime` (ms) per file and `dirs` (empty folders); older receivers ignore both (a send with only empty folders needs 1.2.1 there). Names keep the selected folder as first component. `Bundle {files, dirs}` is what gets sent, `Top` is one selected thing as shown in requests (`items`, `inside`); `transfer_progress` carries `index` and `file`. `describe_paths` feeds the tray (name, count, size). Android: `GigaNative.pickFolder` → `ACTION_OPEN_DOCUMENT_TREE` → path `content://…/tree/…#name` → `GigaNotify.listTree` (JSON) and `GigaNotify.openFd`, files are opened one at a time while sending (fd limit). Android does not let users pick the storage root or the Download folder itself.
- **LAN** (`transfer.rs`): encrypted over iroh/QUIC directly to the peer's address when it announced `p2p_id` + `quic_port`; otherwise plain TCP on port 52526 (configurable) for older versions, refused with `lan_encrypted_only`.
- **Online** (`p2p.rs`): iroh 1.x QUIC, ALPNs `giga-share/4` + `/3` (files), `giga-share/friend/1` (mutual friend request), `giga-share/ping/2` + `/1` (presence), `giga-share/msg/1` (messages); one `Router`/`Endpoint` for the app lifetime. Dropped connections reconnect and resume by themselves (`transfer_state`). `friends_only` (default on): strangers can only send a friend request. `upkeep` (60 s) delivers queued messages and friend requests. Secret key in `<config>/p2p.key` (owner-only, excluded from Android backup).
- **Messages** (`messages.rs`): end-to-end encrypted text (max 16 KiB) between friends or nearby devices, stored in `<config>/messages.json` (max 3000), states `queued`/`sent`/`refused`, queued while the other side is offline. Text is only written in Messages (the Send page has files and folders only, since 1.2.1); devices before 1.2 cannot receive messages.
- **Frontend**: React + framer-motion + lucide-react. `App.tsx` = shell (sidebar from 760 px, bottom bar below; icon rail 760–979 px), `views/{Send,Messages,Friends,Activity}View.tsx`, dialogs in `components/`. `lib/motion.ts` holds every spring/variant and the `fly()` file animation, `lib/transfers.ts` is an external store so progress events re-render only the rows that show them, `lib/native.ts` reads Android permission state. Tokens and all CSS in `styles.css` (Geist, paper/ink, one blue, light/dark/system). CSP is strict (`tauri.conf.json`): no inline scripts besides the hashed theme script.
- **Apple / AirDrop**: AirDrop not supported (the macOS app is built by CI, ad hoc signed). Real AirDrop needs Apple's AWDL Wi-Fi link (OpenDrop/OWL need Linux + monitor-mode Wi-Fi; Windows/Android have no AWDL; Google's Pixel interop is closed source). A browser-based substitute was built in 1.1 and removed again at the user's request: only real AirDrop is wanted.
- **Direct link** (`hotspot.rs`): desktop opens a Wi-Fi hotspot (Linux `nmcli device wifi hotspot`, Windows WinRT tethering via PowerShell); phone joins via `WIFI:` QR, then normal LAN transfer. Stopped on exit.
- **In-app updates** (`src/lib/update.ts`, `UpdateDialog.tsx`): checks GitHub `releases/latest` 5 s after start and every 6 h; any release whose version differs from the installed one is the update (no semver compare, updater `allowDowngrades`: 1.0.0 replaced the 2.0.x previews) (Settings → Updates: manual check, auto switch; Later = 24 h, Skip = until a newer version). `Bootstrap.update_kind`: `nsis` / `appimage` install via `tauri-plugin-updater` (signed `latest.json`, pubkey in `tauri.conf.json`, private key `~/.tauri/giga-share.key`, CI secret `TAURI_SIGNING_PRIVATE_KEY`); `android` downloads the release APK in `MainActivity` (cache/updates, deleted on start and after the installer returns); `manual` (portable, deb, rpm) opens the release page. `build-all.sh` writes `dist-apps/latest.json`; upload it with the release (tag `v{version}`). APKs must always be signed with the same keystore: since 1.1.0 the release keystore `~/.android/giga-share-release.p12` (alias `gigashare`, password in `giga-share-release.pass`; CI secrets `ANDROID_KEYSTORE_B64` / `ANDROID_KEY_PASS`). 1.0 was signed with a Linux debug keystore that is lost, and the updater key was replaced in 1.1.0 too, so 1.0 installs had to update by hand once; `build-all.sh` sets the Android versionCode to minutes since 2020 so it always rises. Update errors show the real message plus a "download page" fallback; downloads retry 3×.
- **Idle / background**: closing the desktop window destroys the webview (`RunEvent::ExitRequested` prevented in `lib.rs`, `desktop::keep_running`); the tray recreates it (`desktop::show_main`). Tray-only ≈ 75 MB PSS on Linux vs 160 MB with a hidden webview. Open requests and running transfers live in `AppState.requests/active` and come back via `frontend_ready`. An incoming request opens the window on desktop.
- **Android background** (`src-tauri/src/android.rs` ⇄ `GigaNotify.kt` via JNI): setting `minimize_to_tray` = "Receive in the background" runs `GigaService` (foreground service, type connectedDevice, multicast lock) so the Rust receiver keeps running after the app is swiped away. Notifications: request with Accept/Decline (`nativeRespond`), progress with Cancel (`nativeCancel`), done/failed; wake + Wi-Fi lock while transferring. A new activity in a surviving process calls `nativeEnsureWindow` to get a webview again.
- **Auto-accept**: `auto_accept_lan` / `auto_accept_online` (online: friends only); old `auto_accept` migrates into both.
- **Friends on phones**: rename/remove are hidden inline below 560 px (`hide-sm`); a ⋮ button (`show-sm`) opens an options dialog instead.
- **Back / overlays** (`src/lib/back.ts`): every Modal/sheet registers with `useBackClose`; MainActivity's back callback calls `window.__nativeBack()` (closes the newest overlay, else the app leaves). Everything behind the newest overlay gets `inert`. `Modal` portals into `<body>`: rendered inside a page (Friends → Add friend) it used to go inert with the page and be clipped by the column's transform (1.0 bug: add-friend dialog did not react).
- **Android shell**: edge-to-edge; `MainActivity.onWebViewCreate` adds `window.GigaNative` (insets, status-bar icon color per theme, update download), forwards system-bar/cut-out insets as `--native-inset-*` (CSS uses `--safe-*`), shrinks the WebView above the keyboard. Theme-colored window background in `values(-night)/colors.xml`.
- **Lock → check** (`components/Seal.tsx`, 1.2.1): `Seal` is one SVG whose padlock snaps shut when bytes flow and morphs into the green check (tile, dock, transfer card); `ArrowMark` folds the direction arrow into a check or cross; `SecureStream` shows files going into the lock and leaving as ciphertext; new chat bubbles get a one-time `.cipher` sweep. Paths of a pair must keep the same point count.
- **Animations switch** (Settings → Appearance, `localStorage gs-motion`): `setMotion` in `lib/motion.ts` sets `MotionGlobalConfig.skipAnimations` and `html.no-motion`; use `reducedMotion()` before any `el.animate`. Small motions live in styles.css "Small motions" (nav icon gestures, dialog parts, pings); `Roll.tsx` = rolling digits; the press wave is a `pointerdown` listener in `motion.ts` on the `::after` of the listed controls; accepting a request shows a check for `answerPause()` before the dialog closes.
- **Theme switch**: circular View-Transition reveal only on Chromium engines (WebView2, Android WebView); WebKitGTK crashed on it and gets a colour fade. Theme applied before first paint by an inline script in `index.html`.
- **i18n**: `src/lib/i18n.tsx`, one table `key: [en, de, tr]`, plurals `{n|one|many}`, `explain()` translates known backend errors by pattern (keep in sync with the Rust strings); default = first supported `navigator.languages`, override in Settings (`localStorage gs-lang`). Backend notifications localized via `set_language` + `desktop::text`. Backend error strings are English.
- **Linux/NVIDIA**: `WEBKIT_DISABLE_DMABUF_RENDERER=1` set at startup when `/proc/driver/nvidia` exists (animations froze otherwise). Radar sweep is rAF-driven SVG, not CSS.
- **Events** (backend → UI): `peers_changed`, `lan_status`, `p2p_status`, `message`, `messages_read`, `transfer_state`, `transfer_request`, `transfer_started`, `transfer_progress` (bytes, total, speed), `transfer_finished` (status done/rejected/failed/cancelled), `cli_send_files`, `app_error`, `friends_changed`, `friend_request`, `friend_request_closed`, `friend_answer`, `presence`. `frontend_ready` returns all initial state in one call.

## Added in 1.2.5

- **Multi-send**: long-press / Ctrl-click selects several targets (`send_many`, per-device files possible). `swarm.rs` (`giga-share/swarm/1`): receivers pass blocks to each other; once a receiver's files are named, `In::sealed` blocks late duplicate writes. `components/Fan.tsx` draws one lock with a line per device.
- **Chat**: emojis (`lib/emojiData.ts`, device font), reactions, replies, voice messages, stickers (`StickerEditor.tsx`, cut-out in `lib/segment.ts`, no AI model). Groups with mesh relay (`mesh.rs`, `giga-share/mesh/1`).
- **Calls** (`call.rs`, `giga-share/call/1`): 1:1 WebRTC tunnelled over a local UDP relay on iroh; settings in `CallSettings.tsx`.
- **Profiles** (`profile.rs`, `giga-share/profile/1`): name, picture, `os` and device `kind` of contacts; `Avatar` shows the device badge, `OsIcon` has the TV icon.
- **Encryption** (`secure.rs`): X25519MLKEM768 between 1.2.5 devices, AES-256-GCM for data at rest (key bound with DPAPI on Windows).
- **TV** (`TvApp.tsx`, `lib/spatial.ts`): own UI for remotes; test at 960×540 (a 1080p TV). `localStorage gs-tv=true` forces it on a PC.
- **UI wording**: "Friends" are called contacts in all three languages (code still says friend).
- **Settings** is a page with tabs (`views/SettingsView.tsx`); first start shows `components/Welcome.tsx` (`Settings.setup_done`).
- **Website** `docs/`: `index.html`, `site.css`, `site.js` (strings de/en/tr), screenshots in `docs/img`. `impressum.html` / `datenschutz.html` are local drafts with placeholders: fill them in before committing and linking them.

## Key Modules (src-tauri/src)

- `lib.rs` — plugin setup, command registration, exit hook
- `state.rs` — `Settings` (JSON, atomic write), `AppState`, portable mode, defaults
- `discovery.rs` — UDP discovery, subnet broadcast addresses via `if-addrs`
- `protocol.rs` — transfer protocol, progress, speed limiter, cancel (`CancellationToken`)
- `transfer.rs` — TCP server/client
- `p2p.rs` — iroh endpoint, protocol handler, online send
- `messages.rs` — chat storage, sending, queue
- `friends.rs` — friend code encode/decode
- `desktop.rs` — tray, close-to-tray, single instance + `--send`/file args, notifications, context menu (Nemo/Dolphin/Nautilus on Linux, SendTo on Windows)
- `commands.rs` — Tauri commands; Android `content://` resolution via tauri-plugin-fs, real file names via `android::display_name` (ContentResolver DISPLAY_NAME)

## Linux integration

- Bundles: `.deb`, `.rpm`, `.AppImage` (`npx tauri build`). Binary name `giga-share`.
- Tray icon (needs libayatana-appindicator), close-to-tray, autostart (`--minimized`).
- Single instance: launching with files (`giga-share --send a b`) hands them to the running app.
- "Send with Giga-Share" right-click entry written to `~/.local/share/{nemo/actions,kio/servicemenus,nautilus/scripts}` (setting `context_menu`, default on). AppImage uses `$APPIMAGE` as exec path.
- Build deps: `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev build-essential patchelf rpm`

## Build

- **Linux**: `npx tauri build` → `src-tauri/target/release/bundle/{deb,rpm,appimage}/`
- **Windows**: `npx tauri build` → `src-tauri/target/release/bundle/nsis/`
- **All from Linux**: `./build-all.sh [linux|windows|android]` → `dist-apps/`. Windows = MinGW cross-compile (`x86_64-pc-windows-gnu`, NSIS only; MSI needs a Windows host/CI). Android signed with `GIGASHARE_KEYSTORE`/`_KEY_ALIAS`/`_KEY_PASS`, default the release keystore above.
- **Android**: `src-tauri/gen/android` is committed-worthy: `MainActivity.kt` holds the share intent (copies to `cache/shared/`, appends `inbox.txt`, polled by `desktop::watch_share_inbox`) and a WifiManager MulticastLock (needed to receive discovery broadcasts). Permissions in `AndroidManifest.xml`. SDK at `~/Android/Sdk`, NDK 27.
- **APK signing**: Must use `zipalign` + `apksigner` (not `jarsigner`) for Android 7+
- **Tests**: `cargo test --manifest-path src-tauri/Cargo.toml`
- **Two instances on one PC** (debug builds only): set `GIGASHARE_CONFIG_DIR` and `GIGASHARE_DISCOVERY_PORT` per instance, give each its own port and put `ip:discovery_port` of the other into `lan_hosts`. With `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=N` Playwright can drive them. Such instances never touch the Send To entry.
- **CI / releases**: `.github/workflows/build-all.yml`: pushing tag `v{version}` builds Windows (NSIS, MSI, portable), Linux (deb, rpm, AppImage) and Android (signed APK), writes `latest.json` and uploads everything to that GitHub release. Mark it latest afterwards (`gh release edit vX --latest`).

## Friend Code Format

Friend codes encode the iroh NodeId (32-byte Ed25519 public key) as hex, formatted:
`GIGA-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`

## Bug History (Session 2026-05-11)

Bugs found and fixed during initial review:

### Round 1
1. **Port hardcoded** — `send_files` always used 52526, ignored settings port
2. **Transfer ID mismatch** — Frontend generated ID via `Math.random()`, backend generated UUID
3. **No handshake ACK** — Sender sent data immediately after manifest, no confirmation
4. **Stale closure** — `activeTransfer` captured as `null` in `useEffect` closure
5. **Discovery crash** — `expect()` on UDP bind
6. **Radar circles invisible** — CSS `.radar-circle` had no width/height
7. **Double discovery** — No guard against calling `start_discovery` multiple times
8. **Error swallowing** — `let _ = transfer::send_files(...)` discarded all errors
9. **No incoming transfer UI** — No `transfer_request` event listener
10. **Android permissions missing** — No `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, `POST_NOTIFICATIONS`

### Round 2
11. **APK signing** — Used `jarsigner` instead of `apksigner`
12. **Self-discovery** — Device saw its own UDP broadcast
13. **Device type wrong** — `cfg!(target_os)` is compile-time
14. **Hostname "localhost"** — `hostname::get()` returns "localhost" on some configs
15. **Broadcast limited** — Only 255.255.255.255 (often blocked by routers)
16. **Download path not settable** — Missing capabilities + mobile can't use directory picker
17. **Peer port not sent** — Discovery protocol missing port field
18. **Path separators** — Windows backslashes in file names caused issues

### Fixes applied
- Subnet-specific broadcast addresses via `local_ip_address::list_afinet_netifas()`
- Self-IP filtering in discovery listener
- Proper ACK handshake (receiver sends 1=accept, 0=reject)
- Transfer approval flow with `oneshot` channels
- `AtomicBool` guard for single discovery start
- `apksigner` for APK signing (v2+v3 scheme)
- Mobile text input for download path
- Port included in discovery protocol
- Path separator normalization (backslash → forward slash)
- Full framer-motion animations throughout UI

## Bug History (Session 2026-05-14)

### Root causes fixed
19. **P2P endpoint conflict** — `send_files_p2p` created second `iroh::Endpoint` with same secret key → NodeId conflicts in relay. Fix: store single endpoint in `AppState.p2p_endpoint: tokio::sync::Mutex<Option<Endpoint>>`, clone it for outgoing. Never call `ep.close()` on shared endpoint.
20. **Android content:// URIs** — `open()` dialog returns `content://` URIs; `tokio::fs::File::open` fails. Fix: JNI via `ndk-context` → `ContentResolver.openInputStream()` → stream to temp file → return real path. Frontend calls `resolve_file_paths` Tauri command before any send.
21. **Device names wrong** — Discovery broadcaster called `get_device_name()` once before loop on Android (hostname returns "Android"). Fix: read `settings.device_name` inside loop each iteration. Android default name reads `ro.product.model=` from `/system/build.prop`.
22. **Stale closure on `activeTransfer`** — Fixed by changing to `Map<string, TransferState>` + `transfersRef`; removes stale closure issue entirely.
23. **Windows firewall blocking LAN** — Added `netsh advfirewall firewall add rule` for TCP 52526 + UDP 52525 at startup (best-effort).

### Features added (Session 2026-05-14)
- Transfer resume (V2 protocol): `.part` files, `ResumeResponse`, seek offsets
- Discovery V2 protocol: `os_type` field (`windows`/`macos`/`linux`/`android`/`ios`)
- OS-specific SVG icons: `OsIcon.tsx` component, shown on radar + friends
- Concurrent transfers: `Map<string, TransferState>` in frontend, badge in header, extra-transfers list
- QR code pairing: `QRPairing.tsx` with `qrcode.react` + `html5-qrcode` camera
- Drag & drop: per-peer drop targets on radar, app-level drop overlay
- Send Text: modal → temp `.txt` → mode picker flow
- Android share intent: `AndroidManifest.xml` + `MainActivity.kt`
- Windows Send To: shortcut + `--send` CLI arg handling
- Mode picker dialog for share intent / Send To / drag & drop
- Toast notification system (error/success/info, 5s auto-dismiss)
- Reveal in Explorer for received files (`reveal_file` command)
- IP address in footer, `get_local_ips` command
- Portable mode: `portable.marker` → local config dir
- GitHub Actions CI: `.github/workflows/build-all.yml` for Linux/macOS/Android/Windows
- `apksigner.bat` on Windows: call via `cmd /c` with full `.bat` path
- `android_utils.rs`: JNI content URI resolver + Android model detection

## Bug History (1.2.0, 2026-12-22)

- **Devices not found on Android 17**: missing `ACCESS_LOCAL_NETWORK` (see above). Elsewhere: VPNs that block the LAN (now shown in the UI) and routers that drop broadcasts (multicast, direct replies, sweep, manual address).
- **Android background**: `GigaNotify.post` is called only from Rust by name; keep rules in `proguard-rules.pro` must cover every such method.
- `.part` files of another sender with the same file name were continued (corrupt result); LAN transfers were unencrypted; `csp` was null; port scanners caused "failed" notifications.
