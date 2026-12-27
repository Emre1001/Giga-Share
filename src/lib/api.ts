import { invoke } from "@tauri-apps/api/core";

export interface Settings {
  device_name: string;
  download_path: string;
  port: number;
  auto_accept_lan: boolean;
  auto_accept_online: boolean;
  friends_only: boolean;
  lan_allow_old: boolean;
  read_receipts: boolean;
  auto_accept_close: boolean;
  /** Own profile picture (hash). */
  avatar?: string | null;
  lan_hosts: string[];
  speed_limit_lan_mbps: number;
  speed_limit_online_mbps: number;
  minimize_to_tray: boolean;
  context_menu: boolean;
  open_on_request: boolean;
  open_on_message: boolean;
  swarm_help: boolean;
  setup_done: boolean;
}

export interface Peer {
  id: string;
  name: string;
  ip: string;
  port: number;
  device_type: string;
  os_type: string;
  p2p_id: string | null;
  quic_port: number | null;
}
/** Transfers to this device are encrypted (Giga-Share 1.2 and later). */
export const isSecure = (p: Peer) => !!p.p2p_id && !!p.quic_port;

export interface Friend {
  id: string;
  display_name: string;
  added_at: number;
  link: "ok" | "pending" | "declined";
  /** May send without being asked. */
  close?: boolean;
  /** What they call themselves; `display_name` may be our nickname for them. */
  real_name?: string | null;
  /** Their profile picture, and one we chose for them instead. */
  avatar?: string | null;
  photo?: string | null;
  /** Their device, for the small symbol on their picture. */
  os?: string | null;
  kind?: string | null;
}

export interface P2pStatus {
  friend_code: string | null;
  error: string | null;
  /** Reachable from the internet. */
  online: boolean;
}

export interface LanStatus {
  ips: string[];
  /** The system refuses our packets (missing permission, VPN lockdown, firewall). */
  blocked: boolean;
  vpn: boolean;
}

export interface Message {
  id: string;
  /** P2P id of the other side. */
  peer: string;
  name: string;
  out: boolean;
  text: string;
  at: number;
  read: boolean;
  delivery: "queued" | "sent" | "refused";
  kind: MessageKind;
  /** Who wrote it, in a group. */
  author?: string;
  media?: Media;
  reply?: string;
  reactions?: { by: string; emoji: string; pending?: boolean }[];
  /** Ours: who has read it. */
  seen_by?: string[];
}
export type MessageKind = "text" | "sticker" | "voice" | "call";
export interface Media { hash: string; mime: string; ms: number; peaks: number[] }
export interface NewMedia { data: string; mime: string; ms?: number; peaks?: number[] }
export interface Group { id: string; name: string; members: { id: string; name: string }[]; rev: number }
export interface Sticker { hash: string; mime: string }
export interface CallInfo { id: string; peer: string; name: string; video: boolean; incoming: boolean }
export interface Relay { ip: string; port: number }
export interface FileEntry { name: string; path: string; dir: boolean; size: number; mtime: number }
export interface Listing { path: string; parent: string | null; entries: FileEntry[] }
export interface Sent { target: string; id: string | null; error: string | null }

export interface Presence {
  id: string;
  online: boolean;
  route: Route;
  rtt: number | null;
}

export type Route = "direct" | "relay" | null;
export type UpdateKind = "nsis" | "appimage" | "android" | "manual";
export type Via = "lan" | "online";
export type Status = "waiting" | "active" | "reconnecting" | "done" | "failed" | "cancelled" | "rejected";

export interface StartedTransfer {
  id: string;
  direction: "send" | "receive";
  peer: string;
  via: Via;
  secure: boolean;
  file_name: string;
  file_count: number;
  /** All of it is one folder; `file_name` is its name. */
  folder: boolean;
  total: number;
  /** Sends started together. */
  group?: string;
}

export interface Transfer {
  id: string;
  direction: "send" | "receive";
  peer: string;
  via: Via;
  secure?: boolean;
  route?: Route;
  name: string;
  count: number;
  folder?: boolean;
  /** The file on its way, counted from 1, and its path. */
  index?: number;
  file?: string;
  total: number;
  bytes: number;
  speed: number;
  status: Status;
  error?: string;
  path?: string;
  at: number;
  group?: string;
  /** Receiving from several devices at once: how many. */
  sources?: number;
}

/** A file or folder as it was selected. */
export interface PathInfo {
  name: string;
  folder: boolean;
  files: number;
  size: number;
}

export interface IncomingRequest {
  id: string;
  peer: string;
  via: Via;
  known: boolean;
  secure: boolean;
  peer_id: string | null;
  file_count: number;
  total_size: number;
  /** The first few selected things, out of `item_count`. */
  items: PathInfo[];
  item_count: number;
  /** For a single folder: the first few files in it. */
  inside: string[];
}

export interface FriendRequest {
  id: string;
  from: string;
  name: string;
}

export interface HotspotInfo {
  ssid: string;
  password: string;
}

export interface Bootstrap {
  settings: Settings;
  peers: Peer[];
  friends: Friend[];
  p2p: P2pStatus;
  lan_error: string | null;
  lan: LanStatus;
  messages: Message[];
  friend_requests: FriendRequest[];
  os: string;
  version: string;
  cli_files: string[];
  update_kind: UpdateKind;
  requests: IncomingRequest[];
  active: StartedTransfer[];
  groups: Group[];
  stickers: Sticker[];
  call: CallInfo | null;
  my_id: string | null;
  tv: boolean;
}

export const api = {
  ready: () => invoke<Bootstrap>("frontend_ready"),
  updateSettings: (settings: Settings) => invoke<Settings>("update_settings", { settings }),
  describePaths: (paths: string[]) => invoke<(PathInfo | null)[]>("describe_paths", { paths }),
  /** `peer` is the instance id of a nearby device. */
  sendLan: (peer: string, paths: string[]) => invoke<string>("send_lan", { peer, paths }),
  sendOnline: (friendId: string, paths: string[]) => invoke<string>("send_online", { friendId, paths }),
  scanNow: () => invoke("scan_now"),
  respond: (id: string, accept: boolean) => invoke("respond_transfer", { id, accept }),
  cancel: (id: string) => invoke("cancel_transfer", { id }),
  addFriend: (code: string, name: string) => invoke<Friend>("add_friend", { code, name }),
  removeFriend: (id: string) => invoke("remove_friend", { id }),
  renameFriend: (id: string, name: string) => invoke("rename_friend", { id, name }),
  setCloseFriend: (id: string, close: boolean) => invoke("set_close_friend", { id, close }),
  setAvatar: (data: string | null) => invoke<Settings>("set_avatar", { data }),
  setFriendPhoto: (id: string, data: string | null) => invoke<Friend[]>("set_friend_photo", { id, data }),
  sendMessage: (peer: string, kind: MessageKind, text: string, reply?: string | null, media?: NewMedia) =>
    invoke<Message>("send_message", { peer, kind, text, reply: reply ?? null, media: media ?? null }),
  sendSticker: (peer: string, hash: string, reply?: string | null) => invoke<Message>("send_sticker", { peer, hash, reply: reply ?? null }),
  react: (peer: string, target: string, emoji: string) => invoke("react", { peer, target, emoji }),
  media: (hash: string) => invoke<ArrayBuffer>("media", { hash }),
  stickerAdd: (data: string | null, hash: string | null) => invoke<Sticker[]>("sticker_add", { data, hash }),
  stickerRemove: (hash: string) => invoke<Sticker[]>("sticker_remove", { hash }),
  createGroup: (name: string, members: { id: string; name: string }[]) => invoke<Group>("create_group", { name, members }),
  sendMany: (group: string, deliveries: { target: string; paths: string[] }[]) => invoke<Sent[]>("send_many", { group, deliveries }),
  listDir: (dir: string | null) => invoke<Listing>("list_dir", { dir }),
  openFile: (path: string) => invoke<boolean>("open_file", { path }),
  callStart: (peer: string, video: boolean) => invoke<{ id: string; relay: Relay }>("call_start", { peer, video }),
  callAccept: (id: string) => invoke<Relay>("call_accept", { id }),
  callSignal: (id: string, data: unknown) => invoke("call_signal", { id, data }),
  callEnd: (id: string) => invoke("call_end", { id }),
  markRead: (peer: string) => invoke("mark_read", { peer }),
  deleteChat: (peer: string) => invoke("delete_chat", { peer }),
  openLink: (url: string) => invoke("open_link", { url }),
  reveal: (path: string) => invoke("reveal_file", { path }),
  openReleases: () => invoke("open_releases"),
  openDownloads: () => invoke("open_download_folder"),
  checkPresence: () => invoke("check_presence"),
  setLanguage: (lang: string) => invoke("set_language", { lang }),
  hotspotStart: () => invoke<HotspotInfo>("hotspot_start"),
  hotspotStop: () => invoke("hotspot_stop"),
};

let locale = "en";
export const setLocale = (l: string) => { locale = l; };

export function formatBytes(n: number): string {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  const digits = i === 0 || n >= 100 ? 0 : 1;
  return `${n.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${u[i]}`;
}

export const formatSpeed = (bps: number) => `${formatBytes(bps)}/s`;

export function formatEta(t: Transfer): string {
  if (t.speed <= 0) return "–";
  const s = Math.round((t.total - t.bytes) / t.speed);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

export const formatTime = (at: number) => new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
export const dayKey = (at: number) => new Date(at).toDateString();
export const isToday = (at: number) => dayKey(at) === dayKey(Date.now());
export const isYesterday = (at: number) => dayKey(at) === dayKey(Date.now() - 86_400_000);
export const formatDay = (at: number) => new Date(at).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" });

/** Folder picked on Android: `content://…/tree/…#name`. */
const TREE = /^content:\/\/.*\/tree\/[^#]*#(.*)$/;

/** File name of a path or an Android `content://` address ("" when that only carries a number). */
export function baseName(p: string): string {
  if (p.startsWith("content://")) {
    const tree = TREE.exec(p);
    if (tree) return decodeURIComponent(tree[1]);
    let d = p;
    try { d = decodeURIComponent(p); } catch { /* keep the raw address */ }
    const last = d.split(/[/:]/).pop() ?? "";
    return /\.\w{1,8}$/.test(last) ? last : "";
  }
  return p.split(/[/\\]/).filter(Boolean).pop() ?? p;
}

const HUES = [218, 262, 330, 12, 38, 152, 190];
/** Stable tint per person; the lightness comes from the theme (see `.avatar`). */
export function hueOf(id: string) {
  let h = 0;
  for (const c of id) h = (h * 33 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}
export const initials = (name: string) =>
  name.split(/[\s_-]+/).filter(Boolean).slice(0, 2).map(w => [...w][0]!.toUpperCase()).join("") || "?";
