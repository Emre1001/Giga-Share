import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Copy, MessageCircle, Pencil, QrCode, RotateCw, Search, Send, Share2, Trash2, UserPlus, Upload, ChevronRight } from "lucide-react";
import type { Friend, P2pStatus, Peer, Presence } from "../lib/api";
import { useT, type T } from "../lib/i18n";
import { item, spring, swap } from "../lib/motion";
import { Avatar } from "../components/Avatar";
import { DialogHead, Modal } from "../components/Modal";
import { DrawnCheck } from "../components/Seal";
import type { AddTab } from "../components/AddFriendDialog";

interface Props {
  friends: Friend[];
  p2p: P2pStatus;
  myName: string;
  peers: Peer[];
  presence: Record<string, Presence>;
  dropTarget: string | null;
  onAdd: (tab: AddTab) => void;
  onRemove: (f: Friend) => void;
  onRename: (f: Friend, name: string) => void;
  onSend: (target: string) => void;
  onChat: (id: string) => void;
  onAgain: (f: Friend) => void;
}

/** What to say about how a friend can be reached. */
export function reach(t: T, f: Friend, nearby: boolean, p?: Presence): { text: string; tone: "ok" | "wait" | "off" } {
  if (f.link === "declined") return { text: t("linkDeclined"), tone: "off" };
  if (f.link === "pending") return { text: t("linkPending"), tone: "wait" };
  if (nearby) return { text: t("onSameNetwork"), tone: "ok" };
  if (!p) return { text: t("stChecking"), tone: "wait" };
  if (!p.online) return { text: t("stOffline"), tone: "off" };
  const via = p.route === "direct" ? t("routeDirect") : p.route === "relay" ? t("routeRelay") : t("stOnline");
  return { text: p.rtt !== null ? `${via} · ${p.rtt} ms` : via, tone: "ok" };
}

export function FriendsView(p: Props) {
  const { t } = useT();
  const { friends, p2p, myName, peers, presence } = p;
  const [copied, setCopied] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const near = (id: string) => peers.some(x => x.p2p_id === id);
  const isOn = (id: string) => near(id) || !!presence[id]?.online;

  const flash = () => { setCopied(true); setTimeout(() => setCopied(false), 1600); };
  const copy = () => p2p.friend_code && navigator.clipboard.writeText(p2p.friend_code).then(flash).catch(() => {});
  const share = async () => {
    const text = t("shareText", { code: p2p.friend_code ?? "" });
    if (navigator.share) await navigator.share({ text }).catch(() => {});
    else await navigator.clipboard.writeText(text).then(flash).catch(() => {});
  };

  const shown = friends
    .filter(f => f.display_name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(isOn(b.id)) - Number(isOn(a.id)) || a.display_name.localeCompare(b.display_name));
  const fresh = peers.filter(x => x.p2p_id && !friends.some(f => f.id === x.p2p_id));
  const current = friends.find(f => f.id === open);

  return (
    <div className="page">
      <motion.section className="profile" {...item(0)}>
        <Avatar id={p2p.friend_code ?? myName} name={myName} size={64} />
        <div className="grow">
          <h1 className="ellipsis">{myName}</h1>
          <p className={`status ${p2p.error ? "bad" : p2p.online ? "ok" : ""}`}><i />{p2p.error ?? t(p2p.online ? "reachable" : p2p.friend_code ? "reachableLan" : "connecting")}</p>
        </div>
        <div className="code-box">
          <span className="mono ellipsis" title={p2p.friend_code ?? ""}>{p2p.friend_code ?? "GIGA-····"}</span>
          <button className="btn btn-primary btn-sm" onClick={copy} disabled={!p2p.friend_code}>
            <AnimatePresence mode="popLayout" initial={false}><motion.span key={String(copied)} className="ic-swap" {...swap}>{copied ? <DrawnCheck size={16} /> : <Copy />}</motion.span></AnimatePresence>
            {t(copied ? "copied" : "copyCode")}
          </button>
          <button className="icon-btn" title={t("showQr")} aria-label={t("showQr")} onClick={() => p.onAdd("qr")} disabled={!p2p.friend_code}><QrCode /></button>
          <button className="icon-btn" title={t("shareCode")} aria-label={t("shareCode")} onClick={share} disabled={!p2p.friend_code}><Share2 /></button>
        </div>
      </motion.section>

      <section className="block" aria-labelledby="h-fl">
        <div className="block-head">
          <h2 id="h-fl">{t("friends")}</h2>
          {friends.length > 0 && <span className="count wide">{t("onlineOf", { a: friends.filter(f => isOn(f.id)).length, b: friends.length })}</span>}
          <span className="grow" />
          <button className="btn btn-primary btn-sm" onClick={() => p.onAdd(fresh.length ? "nearby" : "code")}><UserPlus />{t("addFriend")}</button>
        </div>

        <AnimatePresence initial={false}>
          {fresh.length > 0 && (
            <motion.button className="notice tap" onClick={() => p.onAdd("nearby")} initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.97 }} transition={spring}>
              <span className="stack">{fresh.slice(0, 3).map(x => <Avatar key={x.id} id={x.p2p_id!} name={x.name} size={32} />)}</span>
              <span className="grow">{t("nearbyToPair", { n: fresh.length })}</span>
              <ChevronRight />
            </motion.button>
          )}
        </AnimatePresence>

        {friends.length > 5 && (
          <div className="search">
            <Search />
            <input className="input" type="search" enterKeyHint="search" placeholder={t("searchFriends")} aria-label={t("searchFriends")} value={query} onChange={e => setQuery(e.target.value)} />
          </div>
        )}
        {friends.length === 0 ? (
          <motion.div className="empty" {...item(1)}>
            <span className="empty-art"><UserPlus /></span>
            <b>{t("noFriends")}</b>
            <p>{t("noFriendsHint")}</p>
          </motion.div>
        ) : (
          <div className="list">
            <AnimatePresence mode="popLayout">
              {shown.map((f, i) => {
                const r = reach(t, f, near(f.id), presence[f.id]);
                const over = p.dropTarget === `friend:${f.id}`;
                return (
                  <motion.div key={f.id} className={`row ${over ? "over" : ""}`} data-drop={`friend:${f.id}`} {...item(i)} layout>
                    <button className="row-main" onClick={() => setOpen(f.id)}>
                      {over ? <span className="avatar plain"><Upload /></span> : <Avatar id={f.id} name={f.display_name} online={near(f.id) ? true : presence[f.id]?.online ?? null} />}
                      <span className="grow">
                        <b className="ellipsis">{f.display_name}</b>
                        <small className={`tone-${r.tone}`}>{r.text}</small>
                      </span>
                    </button>
                    {f.link === "declined" ? (
                      <button className="btn btn-line btn-sm" onClick={() => p.onAgain(f)}><RotateCw />{t("askAgain")}</button>
                    ) : (
                      <>
                        <button className="icon-btn" title={t("message")} aria-label={t("messageTo", { name: f.display_name })} onClick={() => p.onChat(f.id)}><MessageCircle /></button>
                        <button className="icon-btn accent" title={t("sendFiles")} aria-label={t("sendTo", { name: f.display_name })} onClick={() => p.onSend(`friend:${f.id}`)}><Send /></button>
                      </>
                    )}
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </section>

      <FriendDialog {...p} friend={current} near={!!current && near(current.id)} onClose={() => setOpen(null)} />
    </div>
  );
}

function FriendDialog({ friend, near, presence, onClose, onRename, onRemove, onSend, onChat }: Props & { friend?: Friend; near: boolean; onClose: () => void }) {
  const { t } = useT();
  const [name, setName] = useState<string | null>(null);
  const f = friend;
  const done = () => { setName(null); onClose(); };
  const r = f && reach(t, f, near, presence[f.id]);
  return (
    <Modal open={!!f} onClose={done} label={f?.display_name ?? ""}>
      {f && r && (
        <>
          <DialogHead title={f.display_name} sub={<span className={`tone-${r.tone}`}>{r.text}</span>} onClose={done} lead={<Avatar id={f.id} name={f.display_name} size={56} online={near ? true : presence[f.id]?.online ?? null} />} />
          <AnimatePresence mode="popLayout" initial={false}>
            {name === null ? (
              <motion.div key="menu" className="menu-list" initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={spring}>
                <button className="btn btn-primary" onClick={() => { done(); onSend(`friend:${f.id}`); }}><Send />{t("sendFiles")}</button>
                <button className="btn btn-line" onClick={() => { done(); onChat(f.id); }}><MessageCircle />{t("message")}</button>
                <button className="btn btn-line" onClick={() => setName(f.display_name)}><Pencil />{t("rename")}</button>
                <button className="btn btn-danger" onClick={() => { done(); onRemove(f); }}><Trash2 />{t("remove")}</button>
              </motion.div>
            ) : (
              <motion.form key="name" className="menu-list" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={spring}
                onSubmit={e => { e.preventDefault(); onRename(f, name.trim()); setName(null); }}>
                <label className="field"><span>{t("name")}</span>
                  <input className="input" autoFocus maxLength={40} enterKeyHint="done" value={name} onChange={e => setName(e.target.value)} /></label>
                <div className="btn-row">
                  <button type="button" className="btn btn-line" onClick={() => setName(null)}>{t("cancel")}</button>
                  <button className="btn btn-primary" disabled={!name.trim()}>{t("save")}</button>
                </div>
              </motion.form>
            )}
          </AnimatePresence>
        </>
      )}
    </Modal>
  );
}
