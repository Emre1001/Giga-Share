import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  FilePlus2, FolderPlus, X, FileText, Folder, RefreshCw, Zap, Lock, LockOpen, ShieldAlert,
  WifiOff, Network, Upload, UserPlus, Radar,
} from "lucide-react";
import { api, baseName, formatBytes, isSecure, type Friend, type LanStatus, type PathInfo, type Peer, type Presence } from "../lib/api";
import { useT } from "../lib/i18n";
import { easeOut, item, spring, swap } from "../lib/motion";
import { useNativeStatus } from "../lib/native";
import { useTargetProgress } from "../lib/transfers";
import { Avatar } from "../components/Avatar";
import { OsIcon } from "../components/OsIcon";
import { Ring } from "../components/Ring";
import { Roll } from "../components/Roll";
import { DrawnCheck, Seal } from "../components/Seal";
import { Sonar } from "../components/Sonar";

interface Props {
  /** Paths that are ready to be sent. */
  tray: string[];
  onTray: (t: string[]) => void;
  onPickFiles: (folder: boolean) => void;
  peers: Peer[];
  friends: Friend[];
  presence: Record<string, Presence>;
  lan: LanStatus;
  isDesktop: boolean;
  hotspot: boolean;
  dropTarget: string | null;
  dragging: boolean;
  onSend: (target: string) => void;
  onAddFriend: (p: Peer) => void;
  onScan: () => void;
  onHotspot: () => void;
  onAddHost: () => void;
  onFriends: () => void;
}

export function SendView(p: Props) {
  const { t } = useT();
  const { peers, friends, presence, tray } = p;
  const count = tray.length;
  const nearbyIds = new Set(peers.map(x => x.p2p_id));
  const away = friends
    .filter(f => !nearbyIds.has(f.id) && f.link !== "declined")
    .sort((a, b) => Number(presence[b.id]?.online ?? 0) - Number(presence[a.id]?.online ?? 0) || a.display_name.localeCompare(b.display_name));

  return (
    <div className="page">
      <Composer {...p} count={count} />

      <section className="block" aria-labelledby="h-near">
        <div className="block-head">
          <h2 id="h-near">{t("nearby")}</h2>
          <span className="count"><Roll value={peers.length} /></span>
          <span className="grow" />
          <ScanButton onScan={p.onScan} />
          <button className={`btn btn-soft btn-sm ${p.hotspot ? "live" : ""}`} onClick={p.onHotspot} title={t("directLink")} aria-label={t("directLink")}><Zap /><span className="label-wide">{t("directLink")}</span></button>
        </div>

        <LanNotice {...p} />

        <motion.div className="tiles" layout="position">
          <AnimatePresence mode="popLayout" initial={false}>
            {peers.map((d, i) => (
              <DeviceTile key={d.id} peer={d} i={i} armed={count > 0} over={p.dropTarget === `lan:${d.id}`}
                friend={friends.some(f => f.id === d.p2p_id)} onSend={p.onSend} onAddFriend={p.onAddFriend} />
            ))}
          </AnimatePresence>
        </motion.div>
        <AnimatePresence initial={false}>
          {peers.length === 0 && <Searching key="search" {...p} />}
        </AnimatePresence>
      </section>

      <section className="block" aria-labelledby="h-friends">
        <div className="block-head">
          <h2 id="h-friends">{t("friendsAnywhere")}</h2>
          <span className="grow" />
          <button className="btn btn-soft btn-sm" onClick={p.onFriends}><UserPlus />{t("addFriend")}</button>
        </div>
        {away.length === 0 ? (
          <p className="hint">{t(friends.length ? "allNearby" : "noFriendsSend")}</p>
        ) : (
          <motion.div className="tiles" layout="position">
            <AnimatePresence mode="popLayout" initial={false}>
              {away.map((f, i) => (
                <FriendTile key={f.id} friend={f} i={i} armed={count > 0} over={p.dropTarget === `friend:${f.id}`} presence={presence[f.id]} onSend={p.onSend} />
              ))}
            </AnimatePresence>
          </motion.div>
        )}
      </section>
    </div>
  );
}

/** Name, kind and size of the selected paths; what is not known yet is missing. */
function usePathInfo(files: string[]) {
  const [info, setInfo] = useState<Record<string, PathInfo | null>>({});
  useEffect(() => {
    const ask = files.filter(f => !(f in info));
    if (!ask.length) return;
    let alive = true;
    // One by one: a huge folder must not hold back the others.
    ask.forEach(f => api.describePaths([f]).then(r => { if (alive) setInfo(o => ({ ...o, [f]: r?.[0] ?? null })); }, () => {}));
    return () => { alive = false; };
  }, [files]);
  return info;
}

function Composer({ tray, onTray, onPickFiles, isDesktop, dragging, count }: Props & { count: number }) {
  const { t } = useT();
  const MAX = 6;
  const info = usePathInfo(tray);
  return (
    <motion.section className={`composer ${count ? "armed" : ""} ${dragging ? "drag" : ""}`} data-tray layout transition={spring} aria-label={t("chooseWhat")}>
      <motion.div className="composer-head" layout="position">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.h1 key={dragging ? "drag" : count ? "ready" : "idle"}
            initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12, transition: { duration: 0.15 } }}
            transition={{ duration: 0.4, ease: easeOut }}>
            {t(dragging ? "dropHere" : count ? "whoGetsIt" : "whatToSend")}
          </motion.h1>
        </AnimatePresence>
        {count > 0 && (
          <motion.button className="btn btn-quiet btn-sm" onClick={() => onTray([])} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>{t("discard")}</motion.button>
        )}
      </motion.div>

      <AnimatePresence mode="popLayout" initial={false}>
        {count > 0 && (
          <motion.ul key="chips" className="chips" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.16 } }}>
            <AnimatePresence mode="popLayout">
              {tray.slice(0, MAX).map((f, i) => {
                const x = info[f];
                const name = x?.name || baseName(f) || t("fileN", { n: i + 1 });
                return <Chip key={f} i={i} label={name} icon={x?.folder || f.includes("/tree/") ? <Folder /> : <FileText />}
                  sub={x?.folder ? (x.files ? `${t("filesN", { n: x.files })} · ${formatBytes(x.size)}` : t("emptyFolder")) : undefined}
                  onRemove={() => onTray(tray.filter(x => x !== f))} />;
              })}
              {tray.length > MAX && <motion.li key="more" className="chip more" layout {...item(MAX)}>{t("moreN", { n: tray.length - MAX })}</motion.li>}
            </AnimatePresence>
          </motion.ul>
        )}
      </AnimatePresence>

      <motion.div className={`actions ${count ? "small" : ""}`} layout transition={spring}>
        {([
          ["files", FilePlus2, count ? "addFiles" : "files", () => onPickFiles(false)],
          ...(isDesktop || window.GigaNative?.pickFolder ? [["folder", FolderPlus, "folder", () => onPickFiles(true)] as const] : []),
        ] as const).map(([k, Icon, label, run]) => (
          <motion.button key={k} layout className="action" onClick={run} transition={spring} whileTap={{ scale: 0.95 }}>
            <motion.span className="action-ic" layout="position"><Icon /></motion.span>
            <motion.span layout="position">{t(label)}</motion.span>
          </motion.button>
        ))}
      </motion.div>
      {isDesktop && !count && <motion.p className="hint" layout="position">{t("dropHint")}</motion.p>}
    </motion.section>
  );
}

function Chip({ icon, label, sub, onRemove, i }: { icon: React.ReactNode; label: string; sub?: string; onRemove: () => void; i: number }) {
  const { t } = useT();
  return (
    <motion.li className="chip" layout {...item(i)} title={label}>
      {icon}<span className="chip-txt"><span className="ellipsis">{label}</span>{sub && <small>{sub}</small>}</span>
      <button aria-label={t("removeItem", { name: label.slice(0, 40) })} onClick={onRemove}><X /></button>
    </motion.li>
  );
}

function ScanButton({ onScan }: { onScan: () => void }) {
  const { t } = useT();
  const [turn, setTurn] = useState(0);
  return (
    <button className="icon-btn" title={t("searchAgain")} aria-label={t("searchAgain")} onClick={() => { setTurn(n => n + 1); onScan(); }}>
      <motion.span animate={{ rotate: turn * 360 }} transition={{ duration: 0.9, ease: easeOut }}><RefreshCw /></motion.span>
    </button>
  );
}

function TileIcon({ target, over, secure = true, children }: { target: string; over: boolean; secure?: boolean; children: React.ReactNode }) {
  const pct = useTargetProgress(target);
  // One lock for the whole way, so that it can turn into the check.
  const state = over ? "over" : pct === null ? "idle" : secure ? "seal" : pct === 101 ? "done" : "idle";
  return (
    <span className="tile-ic">
      <AnimatePresence>
        {pct !== null && <motion.span key="ring" className="ring-wrap" initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 1.25 }}><Ring percent={pct} /></motion.span>}
      </AnimatePresence>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={state} className={`tile-glyph ${state}`} {...swap}>
          {state === "over" ? <Upload /> : state === "seal" ? <Seal size={34} state={pct === 101 ? "done" : pct ? "closed" : "open"} /> : state === "done" ? <DrawnCheck size={26} /> : children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

const tileMotion = (i: number, over: boolean) => ({
  layout: true as const,
  initial: { opacity: 0, scale: 0.6, y: 10 },
  animate: { opacity: 1, scale: over ? 1.05 : 1, y: 0 },
  exit: { opacity: 0, scale: 0.7, transition: { duration: 0.18 } },
  transition: { ...spring, delay: 0.05 * Math.min(i, 8), layout: spring, scale: spring },
  whileTap: { scale: 0.96 },
});

function DeviceTile({ peer, i, armed, over, friend, onSend, onAddFriend }: {
  peer: Peer; i: number; armed: boolean; over: boolean; friend: boolean; onSend: (t: string) => void; onAddFriend: (p: Peer) => void;
}) {
  const { t } = useT();
  const target = `lan:${peer.id}`;
  const secure = isSecure(peer);
  return (
    <motion.div className={`tile ${armed ? "armed" : ""} ${over ? "over" : ""}`} data-drop={target} {...tileMotion(i, over)}>
      <button className="tile-main" onClick={() => onSend(target)} aria-label={t("sendTo", { name: peer.name })}>
        <TileIcon target={target} over={over} secure={secure}><OsIcon os={peer.os_type} type={peer.device_type} size={28} /></TileIcon>
        <b>{peer.name}</b>
        <small className={secure ? "" : "warn"} title={peer.ip}>{secure ? <Lock /> : <LockOpen />}{t(secure ? "encrypted" : "notEncrypted")}</small>
      </button>
      {peer.p2p_id && !friend && (
        <button className="tile-side" title={t("addAsFriend")} aria-label={t("addAsFriendName", { name: peer.name })} onClick={() => onAddFriend(peer)}><UserPlus /></button>
      )}
    </motion.div>
  );
}

function FriendTile({ friend, i, armed, over, presence, onSend }: {
  friend: Friend; i: number; armed: boolean; over: boolean; presence?: Presence; onSend: (t: string) => void;
}) {
  const { t } = useT();
  const target = `friend:${friend.id}`;
  return (
    <motion.div className={`tile ${armed && presence?.online ? "armed" : ""} ${over ? "over" : ""} ${presence && !presence.online ? "dim" : ""}`} data-drop={target} {...tileMotion(i, over)}>
      <button className="tile-main" onClick={() => onSend(target)} aria-label={t("sendTo", { name: friend.display_name })}>
        <TileIcon target={target} over={over}><Avatar id={friend.id} name={friend.display_name} size={52} online={presence ? presence.online : null} /></TileIcon>
        <b>{friend.display_name}</b>
        <small>{t(friend.link === "pending" ? "requestPending" : !presence ? "stChecking" : presence.online ? "stOnline" : "stOffline")}</small>
      </button>
    </motion.div>
  );
}

/** Says what keeps devices from finding each other, with the way out of it. */
function LanNotice({ lan, peers, isDesktop }: Props) {
  const { t } = useT();
  const native = useNativeStatus();
  const kind = native && !native.localNetwork ? "permission" : lan.blocked ? "blocked" : !lan.ips.length ? "offline" : lan.vpn && !peers.length ? "vpn" : null;
  return (
    <AnimatePresence initial={false} mode="popLayout">
      {kind && (
        <motion.div key={kind} className="notice" role="status" initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.18 } }} transition={spring}>
          {kind === "offline" ? <WifiOff /> : <ShieldAlert />}
          <div className="grow">
            <b>{t(kind === "permission" ? "lanPermission" : kind === "blocked" ? "lanBlocked" : kind === "offline" ? "lanOffline" : "lanVpn")}</b>
            <p>{t(kind === "permission" ? "lanPermissionSub" : kind === "blocked" ? (isDesktop ? "lanBlockedSub" : "lanBlockedSubPhone") : kind === "offline" ? "lanOfflineSub" : "lanVpnSub")}</p>
          </div>
          {kind === "permission" && <button className="btn btn-primary btn-sm" onClick={() => window.GigaNative?.requestLocalNetwork?.()}>{t("allow")}</button>}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Searching({ lan, onHotspot, onAddHost }: Props) {
  const { t } = useT();
  const [late, setLate] = useState(false);
  useEffect(() => { const x = setTimeout(() => setLate(true), 12_000); return () => clearTimeout(x); }, []);
  return (
    <motion.div className="searching" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.18 } }} transition={spring}>
      <Sonar active={lan.ips.length > 0}><Radar /></Sonar>
      <div className="searching-txt">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.b key={String(late)} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}>{t(late ? "nothingFound" : "lookingAround")}</motion.b>
        </AnimatePresence>
        <p>{t(late ? "nothingFoundSub" : "lookingAroundSub")}</p>
        <div className="btn-row">
          <button className="btn btn-line btn-sm" onClick={onHotspot}><Zap />{t("directLink")}</button>
          <button className="btn btn-line btn-sm" onClick={onAddHost}><Network />{t("addByIp")}</button>
        </div>
      </div>
      {lan.ips[0] && <span className="searching-ip">{t("yourIp")} <span className="mono">{lan.ips[0]}</span></span>}
    </motion.div>
  );
}
