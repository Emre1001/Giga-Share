import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, ArrowDownLeft, ArrowUpRight, Check, CheckCircle2, Info, MessageCircle, MessagesSquare, Send, Settings as SettingsIcon, Trash2, Users, X, ArrowUpDown } from "lucide-react";
import {
  api, formatSpeed, setLocale,
  type Bootstrap, type Friend, type FriendRequest, type HotspotInfo, type IncomingRequest, type LanStatus, type Message,
  type P2pStatus, type Peer, type Presence, type Route, type Settings, type StartedTransfer, type Status,
} from "./lib/api";
import { explain, I18nProvider, makeT, resolveLang, useT, type Key, type LangSetting } from "./lib/i18n";
import { fly, item, spring, swap, useCompact, view, type Dir } from "./lib/motion";
import { store } from "./lib/store";
import { applyTheme, switchTheme, type Theme } from "./lib/theme";
import { isRunning, transfers, useActive, useRunningCount } from "./lib/transfers";
import { useUpdater } from "./lib/update";
import { AddFriendDialog, type AddTab } from "./components/AddFriendDialog";
import { AddHostDialog } from "./components/AddHostDialog";
import { Avatar } from "./components/Avatar";
import { HotspotDialog } from "./components/HotspotDialog";
import { DialogHead, Modal } from "./components/Modal";
import { Ring } from "./components/Ring";
import { FriendRequestDialog, TransferRequest } from "./components/Requests";
import { SettingsSheet } from "./components/SettingsSheet";
import { UpdateDialog } from "./components/UpdateDialog";
import { ActivityView } from "./views/ActivityView";
import { FriendsView } from "./views/FriendsView";
import { MessagesView } from "./views/MessagesView";
import { SendView, trayCount, type Tray } from "./views/SendView";

type View = "send" | "messages" | "friends" | "activity";
const VIEWS = [
  { id: "send", label: "send", icon: Send },
  { id: "messages", label: "messages", icon: MessagesSquare },
  { id: "friends", label: "friends", icon: Users },
  { id: "activity", label: "activity", icon: ArrowUpDown },
] as const satisfies readonly { id: View; label: Key; icon: unknown }[];

interface Toast { id: number; text: string; kind: "error" | "success" | "info" | "message"; run?: () => void }
const EMPTY: Tray = { files: [], text: null };
const uniq = (l: string[]) => [...new Set(l)];

export default function App() {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [p2p, setP2p] = useState<P2pStatus>({ friend_code: null, error: null, online: false });
  const [lan, setLan] = useState<LanStatus>({ ips: [], blocked: false, vpn: false });
  const [messages, setMessages] = useState<Message[]>([]);
  const [presence, setPresence] = useState<Record<string, Presence>>({});
  const [requests, setRequests] = useState<IncomingRequest[]>([]);
  const [friendReqs, setFriendReqs] = useState<FriendRequest[]>([]);

  const [page, setPage] = useState<View>("send");
  const [dir, setDir] = useState(1);
  const [chat, setChat] = useState<string | null>(null);
  const [tray, setTray] = useState<Tray>(EMPTY);
  const [dragging, setDragging] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [showText, setShowText] = useState(false);
  const [showHotspot, setShowHotspot] = useState(false);
  const [showHosts, setShowHosts] = useState(false);
  const [adding, setAdding] = useState<AddTab | null>(null);
  const [removing, setRemoving] = useState<Friend | null>(null);
  const [hotspot, setHotspot] = useState<HotspotInfo | null>(null);
  const [asleep, setAsleep] = useState(document.hidden);

  const [theme, setTheme] = useState<Theme>(() => store.get("gs-theme", "system"));
  const [langSetting, setLangSetting] = useState<LangSetting>(() => store.get("gs-lang", "system"));
  const lang = resolveLang(langSetting);
  setLocale(lang);
  const t = useMemo(() => makeT(lang), [lang]);
  useEffect(() => {
    document.documentElement.lang = lang;
    api.setLanguage(lang).catch(() => {});
  }, [lang]);
  useEffect(() => { applyTheme(theme); }, []);
  const changeTheme = (n: Theme, el: Element) => {
    switchTheme(theme, n, el, () => setTheme(n));
    store.set("gs-theme", n);
  };

  const compact = useCompact();
  const updater = useUpdater(boot?.update_kind ?? "manual", boot?.version ?? "");

  // Event handlers are registered once and need the latest values.
  const live = useRef({ peers, requests, friends, t, page, chat, tray });
  live.current = { peers, requests, friends, t, page, chat, tray };

  const toast = useCallback((text: string, kind: Toast["kind"] = "info", run?: () => void) => {
    const id = Date.now() + Math.random();
    setToasts(l => [...l.filter(x => x.text !== text).slice(-2), { id, text, kind, run }]);
    setTimeout(() => setToasts(l => l.filter(x => x.id !== id)), kind === "error" ? 8000 : 5000);
  }, []);
  const fail = useCallback((e: unknown) => toast(explain(live.current.t, String(e)), "error"), [toast]);

  const go = useCallback((next: View) => {
    const at = (v: View) => VIEWS.findIndex(x => x.id === v);
    setDir(at(next) >= at(live.current.page) ? 1 : -1);
    setPage(next);
  }, []);
  const openChat = useCallback((id: string | null) => {
    setChat(id);
    if (id) go("messages");
  }, [go]);

  // ── Backend events ──────────────────────────────────────────────────────
  useEffect(() => {
    const tr: typeof t = (k, v) => live.current.t(k, v);
    const friendName = (id: string) => live.current.friends.find(x => x.id === id)?.display_name;
    const upsert = (m: Message) => setMessages(l => {
      const i = l.findIndex(x => x.id === m.id && x.out === m.out && x.peer === m.peer);
      return i < 0 ? [...l, m] : l.map((x, k) => (k === i ? m : x));
    });
    const subs = [
      listen<Peer[]>("peers_changed", e => setPeers(e.payload)),
      listen<P2pStatus>("p2p_status", e => setP2p(e.payload)),
      listen<LanStatus>("lan_status", e => setLan(e.payload)),
      listen<Settings>("settings_changed", e => setSettings(e.payload)),
      listen<string>("app_error", e => fail(e.payload)),
      listen<Friend[]>("friends_changed", e => setFriends(e.payload)),
      listen<Presence>("presence", e => setPresence(p => ({ ...p, [e.payload.id]: e.payload }))),
      listen<FriendRequest>("friend_request", e => setFriendReqs(r => [...r.filter(x => x.id !== e.payload.id), e.payload])),
      listen<string>("friend_request_closed", e => setFriendReqs(r => r.filter(x => x.id !== e.payload))),
      listen<{ id: string; accepted: boolean; name?: string; error?: string }>("friend_answer", ({ payload: a }) => {
        const name = friendName(a.id) ?? a.name ?? "?";
        if (a.accepted) toast(tr("friendAccepted", { name }), "success");
        else toast(tr(a.error ? "friendUnreachable" : "friendDeclined", { name }));
      }),
      listen<Message>("message", ({ payload: m }) => {
        upsert(m);
        const l = live.current;
        if (m.out || m.read) return;
        if (l.page === "messages" && l.chat === m.peer && !document.hidden) return;
        toast(`${friendName(m.peer) ?? m.name}: ${m.text.slice(0, 140)}`, "message", () => openChat(m.peer));
      }),
      listen<string>("messages_read", e => setMessages(l => l.map(m => (m.peer === e.payload && !m.read ? { ...m, read: true } : m)))),
      listen<string[]>("cli_send_files", e => { setTray(x => ({ ...x, files: uniq(e.payload) })); go("send"); }),
      listen<IncomingRequest>("transfer_request", e => setRequests(r => [...r.filter(x => x.id !== e.payload.id), e.payload])),
      listen<StartedTransfer>("transfer_started", e => transfers.start(e.payload)),
      listen<{ id: string; bytes: number; total: number; speed: number; route: Route }>("transfer_progress", e => transfers.progress(e.payload)),
      listen<{ id: string }>("transfer_state", e => transfers.reconnecting(e.payload.id)),
      listen<{ id: string; status: Status; error: string | null; path: string | null }>("transfer_finished", ({ payload: p }) => {
        const req = live.current.requests.find(r => r.id === p.id);
        setRequests(r => r.filter(x => x.id !== p.id));
        if (req && p.status !== "rejected") toast(tr("senderCancelled", { name: req.peer }));
        const error = p.error && explain(live.current.t, p.error);
        const done = transfers.finish({ ...p, error });
        if (!done) return;
        if (p.status === "failed") toast(error || tr("failed"), "error");
        else if (p.status === "rejected") toast(tr("friendDeclinedFiles", { name: done.peer }));
        else if (p.status === "done" && live.current.page !== "activity")
          toast(tr(done.direction === "send" ? "sentTo" : "receivedFrom", { file: done.name, name: done.peer }), "success", () => go("activity"));
      }),
    ];

    // Native file drops: find the device/friend under the cursor via data-drop.
    const targetAt = (pos: { x: number; y: number }) => {
      const r = window.devicePixelRatio || 1;
      return document.elementFromPoint(pos.x / r, pos.y / r)?.closest("[data-drop]")?.getAttribute("data-drop") ?? null;
    };
    const dnd = getCurrentWebview().onDragDropEvent(({ payload: e }) => {
      if (e.type === "enter" || e.type === "over") {
        if (e.type === "enter" && live.current.page !== "friends") go("send");
        setDragging(true);
        setDropTarget(targetAt(e.position));
        return;
      }
      setDragging(false);
      setDropTarget(null);
      if (e.type !== "drop" || !e.paths.length) return;
      const target = targetAt(e.position);
      if (target) deliver(target, { files: e.paths, text: null }, null);
      else { setTray(x => ({ ...x, files: uniq([...x.files, ...e.paths]) })); go("send"); }
    });

    let alive = true;
    Promise.all([...subs, dnd]).then(() => api.ready()).then(b => {
      if (!alive) return;
      setBoot(b);
      setSettings(b.settings);
      setPeers(b.peers);
      setFriends(b.friends);
      setP2p(b.p2p);
      setLan(b.lan);
      setMessages(b.messages);
      if (b.cli_files.length) setTray(x => ({ ...x, files: uniq(b.cli_files) }));
      // Requests and transfers that began while no window was open (tray / Android background).
      setRequests(r => [...r, ...b.requests.filter(x => !r.some(y => y.id === x.id))]);
      setFriendReqs(r => [...r, ...b.friend_requests.filter(x => !r.some(y => y.id === x.id))]);
      b.active.forEach(p => transfers.has(p.id) || transfers.start(p));
      if (b.lan_error) fail(b.lan_error);
    }).catch(fail);

    // Tapped message notification on Android.
    const takeChat = () => { const id = window.GigaNative?.takeChat?.(); if (id) openChat(id); };
    takeChat();
    window.addEventListener("gs-open-chat", takeChat);
    const onHide = () => setAsleep(document.hidden);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      alive = false;
      window.removeEventListener("gs-open-chat", takeChat);
      document.removeEventListener("visibilitychange", onHide);
      [...subs, dnd].forEach(p => p.then(un => un()));
    };
  }, []);

  // Friends are only asked for while someone is looking.
  const ready = !!p2p.friend_code;
  useEffect(() => {
    if (!ready || asleep) return;
    api.checkPresence().catch(() => {});
    const x = setInterval(() => api.checkPresence().catch(() => {}), 45_000);
    return () => clearInterval(x);
  }, [ready, asleep, friends.length]);

  // An open conversation counts as read.
  const unreadHere = !!chat && page === "messages" && !asleep && messages.some(m => m.peer === chat && !m.read);
  useEffect(() => { if (unreadHere && chat) api.markRead(chat).catch(() => {}); }, [unreadHere, chat]);
  const unread = useMemo(() => messages.filter(m => !m.read && !m.out).length, [messages]);

  // ── Actions ─────────────────────────────────────────────────────────────
  const pickFiles = async (folder = false): Promise<string[]> => {
    const sel = await openDialog({ multiple: true, directory: folder }).catch(e => { fail(e); return null; });
    return sel ? (Array.isArray(sel) ? sel : [sel]) : [];
  };

  /** `from`: element the files fly off from. */
  const deliver = async (target: string, what: Tray, from: Element | null | undefined) => {
    const cut = target.indexOf(":");
    const [kind, id] = [target.slice(0, cut), target.slice(cut + 1)];
    const peer = live.current.peers.find(p => p.id === id);
    fly(from, document.querySelector(`[data-drop="${CSS.escape(target)}"] .tile-ic`));
    try {
      if (kind === "lan" && !peer) throw "Device went offline";
      const files = [...what.files];
      if (what.text) {
        const to = kind === "friend" ? id : peer?.quic_port ? peer.p2p_id : null;
        // Older versions know no messages: they get the text as a file.
        if (to) { await api.sendMessage(to, what.text); toast(live.current.t("textSent"), "success", () => openChat(to)); }
        else files.push(await api.createTextFile(what.text));
      }
      setTray(EMPTY);
      if (files.length) transfers.aim(kind === "lan" ? await api.sendLan(id, files) : await api.sendOnline(id, files), target);
    } catch (e) {
      setTray(what);
      fail(e);
    }
  };

  const sendTo = async (target: string) => {
    const from = document.querySelector("[data-tray]");
    if (trayCount(tray)) return deliver(target, tray, from);
    const files = await pickFiles();
    if (files.length) deliver(target, { files, text: null }, from);
  };

  /** Files from a conversation: over the network when they are near, else over the internet. */
  const sendToPerson = (id: string) => {
    const near = peers.find(p => p.p2p_id === id);
    return sendTo(near ? `lan:${near.id}` : `friend:${id}`);
  };

  const saveSettings = async (s: Settings) => {
    try { setSettings(await api.updateSettings(s)); return true; } catch (e) { fail(e); return false; }
  };
  const addFriend = async (code: string, name: string) => {
    try {
      const f = await api.addFriend(code, name);
      toast(t("requestSent", { name: f.display_name }), "success");
      return true;
    } catch (e) { fail(e); return false; }
  };
  const answerTransfer = (r: IncomingRequest, accept: boolean, befriend?: boolean) => {
    api.respond(r.id, accept).catch(fail);
    setRequests(l => l.filter(x => x.id !== r.id));
    if (befriend && r.peer_id) addFriend(r.peer_id, "");
  };
  const answerFriend = (r: FriendRequest, accept: boolean) => {
    api.respond(r.id, accept).catch(fail);
    setFriendReqs(l => l.filter(x => x.id !== r.id));
    if (accept) toast(t("nowFriends", { name: r.name }), "success");
  };
  const dropFriend = (f: Friend) => api.removeFriend(f.id).then(() => setFriends(l => l.filter(x => x.id !== f.id)));

  if (!boot || !settings) return <div className="app loading" />;

  const isDesktop = !["android", "ios"].includes(boot.os);
  const fresh = peers.filter(p => p.p2p_id && !friends.some(f => f.id === p.p2p_id));
  const slide: Dir = compact ? { x: dir, y: 0 } : { x: 0, y: dir };

  const content: Record<View, () => ReactNode> = {
    send: () => (
      <SendView tray={tray} onTray={setTray} peers={peers} friends={friends} presence={presence} lan={lan} isDesktop={isDesktop} hotspot={!!hotspot}
        dropTarget={dropTarget} dragging={dragging} onSend={sendTo} onText={() => setShowText(true)}
        onPickFiles={async folder => { const f = await pickFiles(folder); if (f.length) setTray(x => ({ ...x, files: uniq([...x.files, ...f]) })); }}
        onAddFriend={p => addFriend(p.p2p_id!, p.name)} onScan={() => api.scanNow().catch(fail)} onHotspot={() => setShowHotspot(true)}
        onAddHost={() => setShowHosts(true)} onFriends={() => setAdding(fresh.length ? "nearby" : "code")} />
    ),
    messages: () => (
      <MessagesView messages={messages} friends={friends} peers={peers} presence={presence} chat={chat} onChat={setChat}
        onSend={(id, text) => api.sendMessage(id, text).then(() => true, e => { fail(e); return false; })}
        onFiles={sendToPerson} onAddFriend={() => setAdding(fresh.length ? "nearby" : "code")}
        onDelete={id => api.deleteChat(id).then(() => { setChat(null); setMessages(l => l.filter(m => m.peer !== id)); }).catch(fail)} />
    ),
    friends: () => (
      <FriendsView friends={friends} p2p={p2p} myName={settings.device_name} peers={peers} presence={presence} dropTarget={dropTarget}
        onAdd={setAdding} onRemove={setRemoving} onSend={sendTo} onChat={openChat}
        onAgain={f => dropFriend(f).then(() => addFriend(f.id, f.display_name)).catch(fail)}
        onRename={(f, name) => {
          if (!name || name === f.display_name) return;
          api.renameFriend(f.id, name).then(() => setFriends(l => l.map(x => (x.id === f.id ? { ...x, display_name: name } : x)))).catch(fail);
        }} />
    ),
    activity: () => <ActivityView onError={fail} isDesktop={isDesktop} />,
  };

  return (
    <I18nProvider lang={lang}>
      <div className={`app ${asleep ? "asleep" : ""} ${compact && page === "messages" && chat ? "in-chat" : ""}`}>
        <header className="brand">
          <img src="/icon.png" alt="" width={32} height={32} />
          <span>Giga-Share</span>
          <button className="icon-btn only-compact" aria-label={t("settings")} onClick={() => setShowSettings(true)}><SettingsIcon /></button>
        </header>

        <nav className="nav" aria-label={t("mainNav")}>
          {VIEWS.map(v => (
            <button key={v.id} className="nav-item" aria-current={page === v.id ? "page" : undefined}
              onClick={() => { if (page === v.id && v.id === "messages") setChat(null); go(v.id); }}>
              {page === v.id && <motion.span className="nav-bg" layoutId="nav-bg" transition={spring} />}
              <span className="nav-ic"><v.icon /><NavBadge view={v.id} unread={unread} friendReqs={friendReqs.length} /></span>
              <span className="nav-label">{t(v.label)}</span>
            </button>
          ))}
          <button className="nav-item only-wide push" onClick={() => setShowSettings(true)}>
            <span className="nav-ic"><SettingsIcon /></span><span className="nav-label">{t("settings")}</span>
          </button>
        </nav>

        <div className="dock-slot">{page !== "activity" && <Dock onOpen={() => go("activity")} />}</div>

        <footer className="me only-wide">
          <Avatar id={p2p.friend_code ?? settings.device_name} name={settings.device_name} size={34} online={p2p.error ? false : p2p.online || lan.ips.length ? true : null} />
          <span className="grow">
            <b className="ellipsis">{settings.device_name}</b>
            <small className="ellipsis">{p2p.online ? t("reachable") : lan.ips.length ? t("reachableLan") : t("offline")}</small>
          </span>
        </footer>

        <main className="main">
          <AnimatePresence initial={false} custom={slide}>
            <motion.div key={page} className={`view view-${page}`} custom={slide} variants={view} initial="enter" animate="center" exit="exit">
              {content[page]()}
            </motion.div>
          </AnimatePresence>
        </main>

        <div className="toasts" role="status">
          <AnimatePresence mode="popLayout">
            {toasts.map(x => (
              <motion.div key={x.id} className={`toast ${x.kind}`} layout initial={{ opacity: 0, y: 40, scale: 0.85 }} animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.85, transition: { duration: 0.16 } }} transition={spring}
                drag="x" dragSnapToOrigin onDragEnd={(_, i) => { if (Math.abs(i.offset.x) > 90) setToasts(l => l.filter(y => y.id !== x.id)); }}>
                {x.kind === "error" ? <AlertCircle /> : x.kind === "success" ? <CheckCircle2 /> : x.kind === "message" ? <MessageCircle /> : <Info />}
                {x.run
                  ? <button className="toast-txt" onClick={() => { x.run!(); setToasts(l => l.filter(y => y.id !== x.id)); }}>{x.text}</button>
                  : <p className="toast-txt">{x.text}</p>}
                <button className="toast-x" aria-label={t("close")} onClick={() => setToasts(l => l.filter(y => y.id !== x.id))}><X /></button>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>

        <TransferRequest req={requests[0]} more={requests.length - 1} onAnswer={answerTransfer} />
        <FriendRequestDialog req={requests.length ? undefined : friendReqs[0]} onAnswer={answerFriend} />
        <TextDialog open={showText} initial={tray.text ?? ""} onClose={() => setShowText(false)} onDone={text => { setTray(x => ({ ...x, text })); setShowText(false); }} />

        <Modal open={!!removing} onClose={() => setRemoving(null)} label={t("remove")}>
          {removing && (
            <>
              <DialogHead lead={<Avatar id={removing.id} name={removing.display_name} size={48} />} title={t("confirmRemove", { name: removing.display_name })} sub={t("confirmRemoveSub")} />
              <div className="btn-row end">
                <button className="btn btn-line" onClick={() => setRemoving(null)}>{t("cancel")}</button>
                <button className="btn btn-danger" onClick={() => { const f = removing; setRemoving(null); dropFriend(f).catch(fail); }}><Trash2 />{t("remove")}</button>
              </div>
            </>
          )}
        </Modal>

        <AddFriendDialog tab={adding} onTab={setAdding} code={p2p.friend_code ?? ""} nearby={fresh}
          onAdd={async (c, n) => { const ok = await addFriend(c, n); if (ok) setAdding(null); return ok; }} />
        <HotspotDialog open={showHotspot} isDesktop={isDesktop} info={hotspot} onInfo={setHotspot} onClose={() => setShowHotspot(false)} onError={fail} />
        <SettingsSheet open={showSettings} settings={settings} isDesktop={isDesktop} version={boot.version}
          onClose={() => setShowSettings(false)} onSave={saveSettings} langSetting={langSetting} onLang={l => { setLangSetting(l); store.set("gs-lang", l); }}
          theme={theme} onTheme={changeTheme} onCheckUpdate={() => updater.check(true)} onHosts={() => { setShowSettings(false); setShowHosts(true); }} />
        <AddHostDialog open={showHosts} myIp={lan.ips[0]} hosts={settings.lan_hosts} onClose={() => setShowHosts(false)} onSave={lan_hosts => saveSettings({ ...settings, lan_hosts })} />
        <UpdateDialog u={updater} kind={boot.update_kind} />
      </div>
    </I18nProvider>
  );
}

function NavBadge({ view: v, unread, friendReqs }: { view: View; unread: number; friendReqs: number }) {
  const running = useRunningCount();
  const n = v === "messages" ? unread : v === "friends" ? friendReqs : v === "activity" ? running : 0;
  return <AnimatePresence>{n > 0 && <motion.i key="b" className="badge" {...swap}><motion.span key={n} initial={{ y: -10, opacity: 0 }} animate={{ y: 0, opacity: 1 }}>{n > 99 ? "99+" : n}</motion.span></motion.i>}</AnimatePresence>;
}

/** Running transfers at a glance on every other page. Has its own place in the layout, so it covers nothing. */
function Dock({ onOpen }: { onOpen: () => void }) {
  const { t } = useT();
  const active = useActive();
  const run = active.filter(isRunning);
  const last = active[0];
  const total = run.reduce((n, x) => n + x.total, 0), bytes = run.reduce((n, x) => n + x.bytes, 0), speed = run.reduce((n, x) => n + x.speed, 0);
  const pct = run.length ? (total ? Math.floor((bytes / total) * 100) : 0) : 101;
  const show = run.length > 0 || last?.status === "done";
  return (
    <AnimatePresence>
      {show && last && (
        <motion.button className="dock" onClick={onOpen} initial={{ opacity: 0, y: 30, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 20, scale: 0.92, transition: { duration: 0.18 } }} transition={spring}
          aria-label={t("openActivity")}>
          <span className="dock-ic">
            <Ring percent={pct} />
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span key={run.length ? last.direction : "done"} {...swap}>{!run.length ? <Check /> : last.direction === "send" ? <ArrowUpRight /> : <ArrowDownLeft />}</motion.span>
            </AnimatePresence>
          </span>
          <span className="grow">
            <b className="ellipsis">{run.length > 1 ? t("transfersN", { n: run.length }) : last.name}</b>
            <small className="ellipsis">{!run.length ? t("done") : speed > 0 ? `${pct} % · ${formatSpeed(speed)}` : t(last.status === "reconnecting" ? "reconnecting" : last.direction === "send" ? "waitingAccept" : "connecting")}</small>
          </span>
        </motion.button>
      )}
    </AnimatePresence>
  );
}

function TextDialog({ open, initial, onClose, onDone }: { open: boolean; initial: string; onClose: () => void; onDone: (text: string) => void }) {
  const { t } = useT();
  const [text, setText] = useState("");
  useEffect(() => { if (open) setText(initial); }, [open]);
  const done = () => text.trim() && onDone(text.trim());
  return (
    <Modal open={open} onClose={onClose} label={t("text")}>
      <DialogHead title={t("sendText")} sub={t("sendTextSub")} onClose={onClose} />
      <textarea className="input" rows={6} autoFocus value={text} placeholder={t("typeOrPaste")} aria-label={t("text")} maxLength={8000}
        onChange={e => setText(e.target.value)} onKeyDown={e => e.key === "Enter" && (e.ctrlKey || e.metaKey) && done()} />
      <motion.div className="btn-row end" {...item(1)}>
        <button className="btn btn-primary" disabled={!text.trim()} onClick={done}>{t("chooseRecipient")}</button>
      </motion.div>
    </Modal>
  );
}
