import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, Info, MessageCircle, MessagesSquare, Send, Settings as SettingsIcon, Trash2, Users, X, ArrowUpDown } from "lucide-react";
import {
  api, formatSpeed, setLocale,
  type Bootstrap, type Friend, type FriendRequest, type Group, type Sticker, type HotspotInfo, type IncomingRequest, type LanStatus, type Message,
  type P2pStatus, type Peer, type Presence, type Route, type Settings, type StartedTransfer, type Status,
} from "./lib/api";
import { explain, I18nProvider, makeT, resolveLang, useT, type Key, type LangSetting } from "./lib/i18n";
import { answerPause, fly, spring, swap, useCompact, view, type Dir } from "./lib/motion";
import { store } from "./lib/store";
import { applyTheme, switchTheme, type Theme } from "./lib/theme";
import { isRunning, transfers, useActive, useRunningCount } from "./lib/transfers";
import { pickAndroidFolder } from "./lib/native";
import { useUpdater } from "./lib/update";
import { AddFriendDialog, type AddTab } from "./components/AddFriendDialog";
import { AddHostDialog } from "./components/AddHostDialog";
import { Avatar, setPictures, setDevices } from "./components/Avatar";
import { HotspotDialog } from "./components/HotspotDialog";
import { DialogHead, Modal } from "./components/Modal";
import { Ring } from "./components/Ring";
import { ArrowMark, DrawnCheck, Seal } from "./components/Seal";
import { FriendRequestDialog, TransferRequest } from "./components/Requests";
import { SettingsView } from "./views/SettingsView";
import { StickerEditor } from "./components/StickerEditor";
import { TvApp } from "./components/TvApp";
import { Welcome } from "./components/Welcome";
import { CallScreen } from "./components/CallScreen";
import { FileBrowser } from "./components/FileBrowser";
import { calls } from "./lib/call";
import { preview } from "./lib/preview";
import { UpdateDialog } from "./components/UpdateDialog";
import { ActivityView } from "./views/ActivityView";
import { FriendsView } from "./views/FriendsView";
import { MessagesView } from "./views/MessagesView";
import { SendView } from "./views/SendView";

type View = "send" | "messages" | "friends" | "activity" | "settings";
const VIEWS = [
  { id: "send", label: "send", icon: Send },
  { id: "messages", label: "messages", icon: MessagesSquare },
  { id: "friends", label: "friends", icon: Users },
  { id: "activity", label: "activity", icon: ArrowUpDown },
  { id: "settings", label: "settings", icon: SettingsIcon },
] as const satisfies readonly { id: View; label: Key; icon: unknown }[];

interface Toast { id: number; text: string; kind: "error" | "success" | "info" | "message"; run?: () => void }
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
  const [tray, setTray] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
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
  // Every avatar in the app looks its picture up by id.
  useEffect(() => {
    setPictures(Object.fromEntries(friends.flatMap(f => { const p = f.photo ?? f.avatar; return p ? [[f.id, p]] : []; })));
  }, [friends]);
  // And the symbol of its device: what a friend told us, or better what a device nearby announces right now.
  useEffect(() => {
    setDevices(Object.fromEntries([
      ...friends.flatMap(f => (f.os ? [[f.id, { os: f.os, kind: f.kind ?? "desktop" }]] : [])),
      ...peers.flatMap(p => (p.p2p_id ? [[p.p2p_id, { os: p.os_type, kind: p.device_type }]] : [])),
    ]));
  }, [friends, peers]);
  const changeTheme = (n: Theme, el: Element) => {
    switchTheme(theme, n, el, () => setTheme(n));
    store.set("gs-theme", n);
  };

  const compact = useCompact();
  const updater = useUpdater(boot?.update_kind ?? "manual", boot?.version ?? "");

  // Event handlers are registered once and need the latest values.
  const [groups, setGroups] = useState<Group[]>([]);
  const [stickers, setStickers] = useState<Sticker[]>([]);
  const [makingSticker, setMakingSticker] = useState(false);
  const [tvMode, setTvMode] = useState(() => store.get<boolean | null>("gs-tv", null));
  // A folder shown inside the app (Android, TV).
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [focused, setFocused] = useState(() => document.hasFocus());
  const live = useRef({ peers, requests, friends, groups, t, page, chat, tray });
  live.current = { peers, requests, friends, groups, t, page, chat, tray };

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
        const group = l.groups.find(g => `g:${g.id}` === m.peer);
        const from = group ? `${group.name} · ${group.members.find(x => x.id === m.author)?.name ?? m.name}` : friendName(m.peer) ?? m.name;
        toast(`${from}: ${preview(tr, m).slice(0, 140)}`, "message", () => openChat(m.peer));
      }),
      listen<Group[]>("groups_changed", e => setGroups(e.payload)),
      listen<string>("messages_read", e => setMessages(l => l.map(m => (m.peer === e.payload && !m.read ? { ...m, read: true } : m)))),
      listen<string[]>("cli_send_files", e => { setTray(uniq(e.payload)); go("send"); }),
      listen<IncomingRequest>("transfer_request", e => setRequests(r => [...r.filter(x => x.id !== e.payload.id), e.payload])),
      listen<StartedTransfer>("transfer_started", e => transfers.start(e.payload)),
      listen<{ id: string; bytes: number; total: number; speed: number; route: Route; index: number; file: string }>("transfer_progress", e => transfers.progress(e.payload)),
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
      if (target) deliver(target, e.paths, null);
      else { setTray(x => uniq([...x, ...e.paths])); go("send"); }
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
      setGroups(b.groups);
      setStickers(b.stickers);
      if (b.cli_files.length) setTray(uniq(b.cli_files));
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
    const onFocus = () => setFocused(document.hasFocus());
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onFocus);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      alive = false;
      window.removeEventListener("gs-open-chat", takeChat);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onFocus);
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

  // An open conversation counts as read, on a computer only while the window is the one in use.
  const looking = !asleep && (focused || /android|iphone|ipad/i.test(navigator.userAgent));
  const unreadHere = !!chat && page === "messages" && looking && messages.some(m => m.peer === chat && !m.read);
  useEffect(() => { if (unreadHere && chat) api.markRead(chat).catch(() => {}); }, [unreadHere, chat]);
  const unread = useMemo(() => messages.filter(m => !m.read && !m.out).length, [messages]);

  // ── Actions ─────────────────────────────────────────────────────────────
  const pickFiles = async (folder = false): Promise<string[]> => {
    // Android has its own folder picker; the dialog plugin only knows files there.
    if (folder && window.GigaNative?.pickFolder) return pickAndroidFolder();
    const sel = await openDialog({ multiple: true, directory: folder }).catch(e => { fail(e); return null; });
    return sel ? (Array.isArray(sel) ? sel : [sel]) : [];
  };

  /** `from`: element the files fly off from. */
  const deliver = async (target: string, files: string[], from: Element | null | undefined) => {
    const cut = target.indexOf(":");
    const [kind, id] = [target.slice(0, cut), target.slice(cut + 1)];
    const peer = live.current.peers.find(p => p.id === id);
    fly(from, document.querySelector(`[data-drop="${CSS.escape(target)}"] .tile-ic`));
    try {
      if (kind === "lan" && !peer) throw "Device went offline";
      setTray([]);
      transfers.aim(kind === "lan" ? await api.sendLan(id, files) : await api.sendOnline(id, files), target);
    } catch (e) {
      setTray(files);
      fail(e);
    }
  };

  const sendTo = async (target: string) => {
    const from = document.querySelector("[data-tray]");
    if (tray.length) return deliver(target, tray, from);
    const files = await pickFiles();
    if (files.length) deliver(target, files, from);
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
    setTimeout(() => setRequests(l => l.filter(x => x.id !== r.id)), accept ? answerPause() : 0);
    if (befriend && r.peer_id) addFriend(r.peer_id, "");
  };
  const answerFriend = (r: FriendRequest, accept: boolean) => {
    api.respond(r.id, accept).catch(fail);
    setTimeout(() => setFriendReqs(l => l.filter(x => x.id !== r.id)), accept ? answerPause() : 0);
    if (accept) toast(t("nowFriends", { name: r.name }), "success");
  };
  const setClose = (f: Friend, close: boolean) =>
    api.setCloseFriend(f.id, close).then(() => setFriends(l => l.map(x => (x.id === f.id ? { ...x, close } : x)))).catch(fail);
  /** Several sends at once: the devices pass parts on to each other. */
  const sendMany = async (deliveries: { target: string; paths: string[] }[]) => {
    const from = document.querySelector("[data-tray]");
    deliveries.forEach((d, i) => setTimeout(() => fly(from, document.querySelector(`[data-drop="${CSS.escape(d.target)}"] .tile-ic`)), i * 70));
    const before = tray;
    try {
      setTray([]);
      for (const sent of await api.sendMany(crypto.randomUUID(), deliveries)) {
        if (sent.id) transfers.aim(sent.id, sent.target);
        else if (sent.error) fail(sent.error);
      }
    } catch (e) {
      setTray(before);
      fail(e);
    }
  };
  /** The common selection, except where a device has its own. */
  const sendSelected = async (targets: string[], own: Record<string, string[]>) => {
    let common = tray;
    if (!common.length && targets.some(x => !own[x]?.length)) common = await pickFiles();
    const deliveries = targets.map(target => ({ target, paths: own[target]?.length ? own[target] : common })).filter(d => d.paths.length);
    if (deliveries.length) await sendMany(deliveries);
  };
  /** A received file or folder. */
  const openReceived = (path: string, folder: boolean) => {
    const native = window.GigaNative;
    if (native) {
      if (folder) return setBrowsing(path);
      const why = native.openFile?.(path) ?? "";
      if (why) fail(why === "noapp" ? "No app can open this file" : why === "gone" ? "The file is no longer there" : why);
      return;
    }
    api.openFile(path).then(opened => { if (!opened) toast(t("shownOnly")); }).catch(fail);
  };
  /** Files to everyone in a group: over the network where they are nearby. */
  const sendGroup = async (group: Group) => {
    const files = tray.length ? tray : await pickFiles();
    if (!files.length) return;
    const targets = group.members.filter(m => m.id !== boot?.my_id).map(m => {
      const near = live.current.peers.find(p => p.p2p_id === m.id);
      return near ? `lan:${near.id}` : live.current.friends.some(f => f.id === m.id) ? `friend:${m.id}` : `p2p:${m.id}`;
    });
    await sendMany(targets.map(target => ({ target, paths: files })));
  };
  const quiet = (e: unknown) => { fail(e); return null; };
  const createGroup = (name: string, members: { id: string; name: string }[]) =>
    api.createGroup(name, members).then(g => { setGroups(l => [...l.filter(x => x.id !== g.id), g]); return g.id; }, quiet);
  const addSticker = (data: string | null, hash: string | null) =>
    api.stickerAdd(data, hash).then(list => { setStickers(list); toast(t("stickerSaved"), "success"); return true; }, e => { fail(e); return false; });
  const setMyPicture = (data: string | null) => api.setAvatar(data).then(setSettings).catch(fail);
  const setFriendPicture = (f: Friend, data: string | null) => api.setFriendPhoto(f.id, data).then(setFriends).catch(fail);
  const dropFriend = (f: Friend) => api.removeFriend(f.id).then(() => setFriends(l => l.filter(x => x.id !== f.id)));

  if (!boot || !settings) return <div className="app loading" />;

  const isDesktop = !["android", "ios"].includes(boot.os);
  const fresh = peers.filter(p => p.p2p_id && !friends.some(f => f.id === p.p2p_id));
  const slide: Dir = compact ? { x: dir, y: 0 } : { x: 0, y: dir };
  // A television gets its own interface; it can also be chosen by hand.
  const tv = tvMode ?? boot.tv;

  const content: Record<View, () => ReactNode> = {
    send: () => (
      <SendView tray={tray} onTray={setTray} peers={peers} friends={friends} presence={presence} lan={lan} isDesktop={isDesktop} hotspot={!!hotspot}
        dropTarget={dropTarget} dragging={dragging} onSend={sendTo} groups={groups} onSendMany={sendSelected} onPick={pickFiles} onGroupSend={sendGroup}
        onPickFiles={async folder => { const f = await pickFiles(folder); if (f.length) setTray(x => uniq([...x, ...f])); }}
        onAddFriend={p => addFriend(p.p2p_id!, p.name)} onScan={() => api.scanNow().catch(fail)} onHotspot={() => setShowHotspot(true)}
        onAddHost={() => setShowHosts(true)} onFriends={() => setAdding(fresh.length ? "nearby" : "code")} />
    ),
    messages: () => (
      <MessagesView messages={messages} friends={friends} peers={peers} presence={presence} chat={chat} onChat={setChat}
        groups={groups} stickers={stickers} myId={boot.my_id ?? ""}
        onSend={(id, text, reply) => api.sendMessage(id, "text", text, reply).then(() => true, e => { fail(e); return false; })}
        onSticker={(id, s, reply) => api.sendSticker(id, s.hash, reply).catch(fail)}
        onVoice={(id, voice, reply) => api.sendMessage(id, "voice", "", reply, voice).catch(fail)}
        onReact={(id, message, emoji) => api.react(id, message, emoji).catch(fail)}
        onCall={(id, video) => calls.start(id, video, friends.find(f => f.id === id)?.display_name ?? peers.find(x => x.p2p_id === id)?.name ?? "")}
        onFiles={id => { const group = groups.find(g => `g:${g.id}` === id); if (group) sendGroup(group); else sendToPerson(id); }}
        onAddFriend={() => setAdding(fresh.length ? "nearby" : "code")}
        onCreateGroup={createGroup} onCreateSticker={() => setMakingSticker(true)}
        onRemoveSticker={s => api.stickerRemove(s.hash).then(setStickers).catch(fail)}
        onSaveSticker={m => { if (m.media) addSticker(null, m.media.hash); }}
        onMicError={() => fail("No microphone")}
        onDelete={id => api.deleteChat(id).then(() => {
          setChat(null);
          setMessages(l => l.filter(m => m.peer !== id));
          setGroups(l => l.filter(g => `g:${g.id}` !== id));
        }).catch(fail)} />
    ),
    friends: () => (
      <FriendsView friends={friends} p2p={p2p} myName={settings.device_name} peers={peers} presence={presence} dropTarget={dropTarget}
        onAdd={setAdding} onRemove={setRemoving} onSend={sendTo} onChat={openChat} onClose={setClose}
        myPicture={settings.avatar} onMyPicture={setMyPicture} onFriendPicture={setFriendPicture}
        onAgain={f => dropFriend(f).then(() => addFriend(f.id, f.display_name)).catch(fail)}
        onRename={(f, name) => {
          const shown = name || f.real_name;
          if (!shown || shown === f.display_name) return;
          api.renameFriend(f.id, name).then(() => setFriends(l => l.map(x => (x.id === f.id ? { ...x, display_name: shown } : x)))).catch(fail);
        }} />
    ),
    activity: () => <ActivityView onError={fail} isDesktop={isDesktop} onOpen={openReceived} />,
    settings: () => (
      <SettingsView settings={settings} isDesktop={isDesktop} version={boot.version} friends={friends} onCloseFriend={setClose} tv={tv}
        onTv={on => { setTvMode(on); store.set("gs-tv", on); }} onSave={saveSettings} langSetting={langSetting} onLang={l => { setLangSetting(l); store.set("gs-lang", l); }}
        theme={theme} onTheme={changeTheme} onCheckUpdate={() => updater.check(true)} onHosts={() => setShowHosts(true)} />
    ),
  };

  return (
    <I18nProvider lang={lang}>
      <div className={`app ${asleep ? "asleep" : ""} ${tv ? "is-tv" : ""} ${!tv && compact && page === "messages" && chat ? "in-chat" : ""}`}>
        {tv ? (
          <TvApp name={settings.device_name} p2p={p2p} lan={lan} peers={peers} friends={friends} presence={presence}
            activity={<ActivityView onError={fail} isDesktop={false} onOpen={openReceived} />} asking={requests[0]?.id ?? friendReqs[0]?.id}
            onSend={(targets, paths) => sendMany(targets.map(target => ({ target, paths })))}
            onAddFriend={() => setAdding("code")} settings={content.settings()} />
        ) : (
        <>
        <header className="brand">
          <img src="/icon.png" alt="" width={32} height={32} />
          <span>Giga-Share</span>
        </header>

        <nav className="nav" aria-label={t("mainNav")}>
          {VIEWS.map(v => (
            <button key={v.id} className={`nav-item ${v.id === "settings" ? "push" : ""}`} aria-current={page === v.id ? "page" : undefined}
              onClick={() => { if (page === v.id && v.id === "messages") setChat(null); go(v.id); }}>
              {page === v.id && <motion.span className="nav-bg" layoutId="nav-bg" transition={spring} />}
              <span className="nav-ic"><v.icon /><NavBadge view={v.id} unread={unread} friendReqs={friendReqs.length} /></span>
              <span className="nav-label">{t(v.label)}</span>
            </button>
          ))}
        </nav>

        <div className="dock-slot">{page !== "activity" && <Dock onOpen={() => go("activity")} />}</div>

        <footer className="me only-wide">
          <Avatar id={p2p.friend_code ?? settings.device_name} name={settings.device_name} picture={settings.avatar ?? null} size={34} online={p2p.error ? false : p2p.online || lan.ips.length ? true : null} />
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
        </>
        )}

        <div className="toasts" role="status">
          <AnimatePresence mode="popLayout">
            {toasts.map(x => (
              <motion.div key={x.id} className={`toast ${x.kind}`} layout initial={{ opacity: 0, y: 40, scale: 0.85 }} animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.85, transition: { duration: 0.16 } }} transition={spring}
                drag="x" dragSnapToOrigin onDragEnd={(_, i) => { if (Math.abs(i.offset.x) > 90) setToasts(l => l.filter(y => y.id !== x.id)); }}>
                {x.kind === "error" ? <AlertCircle /> : x.kind === "success" ? <DrawnCheck circle size={20} /> : x.kind === "message" ? <MessageCircle /> : <Info />}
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
        <AddHostDialog open={showHosts} myIp={lan.ips[0]} hosts={settings.lan_hosts} onClose={() => setShowHosts(false)} onSave={lan_hosts => saveSettings({ ...settings, lan_hosts })} />
        {settings.setup_done && <UpdateDialog u={updater} kind={boot.update_kind} />}
        {!settings.setup_done && (
          <Welcome settings={settings} isDesktop={isDesktop} tv={tv} onPicture={setMyPicture} onDone={saveSettings}
            onLang={l => { setLangSetting(l); store.set("gs-lang", l); }} />
        )}
        <StickerEditor open={makingSticker} onClose={() => setMakingSticker(false)} onSave={async data => { if (await addSticker(data, null)) setMakingSticker(false); }} />
        <CallScreen onError={fail} initial={boot.call} />
        <FileBrowser path={browsing} onClose={() => setBrowsing(null)} onOpen={file => openReceived(file, false)} />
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
              <motion.span key={String(last.secure !== false)} {...swap}>{last.secure !== false ? <Seal size={24} state={!run.length ? "done" : speed > 0 ? "closed" : "open"} /> : <ArrowMark direction={last.direction} state={run.length ? "run" : "done"} />}</motion.span>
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
