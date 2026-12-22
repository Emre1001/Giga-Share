import { invoke } from "@tauri-apps/api/core";

export interface Settings {
  device_name: string;
  download_path: string;
  port: number;
  auto_accept_lan: boolean;
  auto_accept_online: boolean;
  friends_only: boolean;
  lan_encrypted_only: boolean;
  lan_hosts: string[];
  speed_limit_lan_mbps: number;
  speed_limit_online_mbps: number;
  minimize_to_tray: boolean;
  context_menu: boolean;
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
}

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
  sendMessage: (peer: string, text: string) => invoke<Message>("send_message", { peer, text }),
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
