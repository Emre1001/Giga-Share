import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft, ArrowUp, CheckCheck, Clock, Copy, Lock, MessageCircle, MoreVertical, Paperclip, PenLine, Trash2, TriangleAlert,
} from "lucide-react";
import { api, dayKey, formatDay, formatTime, isSecure, isToday, isYesterday, type Friend, type Message, type Peer, type Presence } from "../lib/api";
import { useBackClose } from "../lib/back";
import { useT, type T } from "../lib/i18n";
import { easeIn, easeOut, item, spring, swap, useCompact } from "../lib/motion";
import { Avatar } from "../components/Avatar";
import { DialogHead, Modal } from "../components/Modal";
import { cipher, DrawnCheck } from "../components/Seal";

interface Props {
  messages: Message[];
  friends: Friend[];
  peers: Peer[];
  presence: Record<string, Presence>;
  chat: string | null;
  onChat: (id: string | null) => void;
  onSend: (peer: string, text: string) => Promise<boolean>;
  onFiles: (peer: string) => void;
  onDelete: (peer: string) => void;
  onAddFriend: () => void;
}

const LINK = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;
const dayLabel = (t: T, at: number) => (isToday(at) ? t("today") : isYesterday(at) ? t("yesterday") : formatDay(at));

export function MessagesView(p: Props) {
  const { t } = useT();
  const { messages, friends, peers, presence, chat, onChat } = p;
  const compact = useCompact();
  const [picking, setPicking] = useState(false);

  const nameOf = (id: string) =>
    friends.find(f => f.id === id)?.display_name ?? peers.find(x => x.p2p_id === id)?.name ??
    [...messages].reverse().find(m => m.peer === id && m.name)?.name ?? t("unknownDevice");
  const online = (id: string): boolean | null => (peers.some(x => x.p2p_id === id) ? true : presence[id]?.online ?? null);

  const chats = useMemo(() => {
    const by = new Map<string, { id: string; last: Message; unread: number }>();
    for (const m of messages) {
      const c = by.get(m.peer);
      const unread = (c?.unread ?? 0) + (m.read || m.out ? 0 : 1);
      by.set(m.peer, { id: m.peer, last: !c || m.at >= c.last.at ? m : c.last, unread });
    }
    return [...by.values()].sort((a, b) => b.last.at - a.last.at);
  }, [messages]);

  const people = [
    ...friends.filter(f => f.link !== "declined").map(f => ({ id: f.id, name: f.display_name })),
    ...peers.filter(x => isSecure(x) && !friends.some(f => f.id === x.p2p_id)).map(x => ({ id: x.p2p_id!, name: x.name })),
  ];

  const list = (
    <motion.div key="list" className="chat-list" initial={compact ? { opacity: 0, x: -36 } : false} animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -28, transition: { duration: 0.18, ease: easeIn } }} transition={{ duration: 0.4, ease: easeOut }}>
      <div className="block-head">
        <h1>{t("messages")}</h1>
        <span className="grow" />
        <button className="btn btn-primary btn-sm" onClick={() => setPicking(true)}><PenLine />{t("newMessage")}</button>
      </div>
      {chats.length === 0 ? (
        <motion.div className="empty" {...item(0)}>
          <span className="empty-art"><MessageCircle /></span>
          <b>{t("noMessages")}</b>
          <p>{t("noMessagesSub")}</p>
        </motion.div>
      ) : (
        <div className="list">
          <AnimatePresence initial mode="popLayout">
            {chats.map((c, i) => (
              <motion.button key={c.id} className={`row chat-row ${chat === c.id ? "on" : ""}`} {...item(i)} layout onClick={() => onChat(c.id)}>
                {chat === c.id && !compact && <motion.span className="row-bg" layoutId="chat-bg" transition={spring} />}
                <Shared id={c.id} on={compact}><Avatar id={c.id} name={nameOf(c.id)} online={online(c.id)} /></Shared>
                <span className="grow">
                  <b className="ellipsis">{nameOf(c.id)}</b>
                  <small className="ellipsis">{c.last.out ? `${t("you")}: ` : ""}{c.last.text}</small>
                </span>
                <span className="chat-meta">
                  <time>{isToday(c.last.at) ? formatTime(c.last.at) : dayLabel(t, c.last.at)}</time>
                  <AnimatePresence>{c.unread > 0 && <motion.i className="badge" {...swap}>{c.unread}</motion.i>}</AnimatePresence>
                </span>
              </motion.button>
            ))}
          </AnimatePresence>
        </div>
      )}
    </motion.div>
  );

  const thread = chat && (
    <Thread key={chat} {...p} id={chat} name={nameOf(chat)} online={online(chat)} compact={compact}
      canWrite={people.some(x => x.id === chat)} />
  );

  return (
    <div className={`chats ${chat ? "open" : ""}`}>
      {compact ? (
        <AnimatePresence initial={false}>{thread || list}</AnimatePresence>
      ) : (
        <>
          {list}
          <div className="chat-pane">
            <AnimatePresence initial={false}>
              {thread || (
                <motion.div key="none" className="empty center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                  <span className="empty-art"><Lock /></span>
                  <b>{t("pickChat")}</b>
                  <p>{t("pickChatSub")}</p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </>
      )}

      <Modal open={picking} onClose={() => setPicking(false)} label={t("newMessage")}>
        <DialogHead title={t("newMessage")} sub={t("newMessageSub")} onClose={() => setPicking(false)} />
        {people.length === 0 ? (
          <div className="empty">
            <p>{t("nobodyToWrite")}</p>
            <button className="btn btn-primary" onClick={() => { setPicking(false); p.onAddFriend(); }}>{t("addFriend")}</button>
          </div>
        ) : (
          <div className="list">
            {people.map((x, i) => (
              <motion.button key={x.id} className="row" {...item(i)} onClick={() => { setPicking(false); onChat(x.id); }}>
                <Avatar id={x.id} name={x.name} online={online(x.id)} />
                <span className="grow"><b className="ellipsis">{x.name}</b></span>
              </motion.button>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}

/** On phones the avatar of the row travels into the header of the conversation and back. */
function Shared({ id, on, children }: { id: string; on: boolean; children: ReactNode }) {
  return <motion.span className="shared" layoutId={on ? `chat-${id}` : undefined} transition={spring}>{children}</motion.span>;
}

function Thread({ id, name, online, compact, canWrite, messages, presence, onChat, onSend, onFiles, onDelete }:
  Props & { id: string; name: string; online: boolean | null; compact: boolean; canWrite: boolean }) {
  const { t } = useT();
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [menu, setMenu] = useState(false);
  const [sent, setSent] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [limit, setLimit] = useState(80);
  const all = useMemo(() => messages.filter(m => m.peer === id).sort((a, b) => a.at - b.at), [messages, id]);
  const shown = all.slice(-limit);
  // Messages that were there when the chat opened do not animate in one by one.
  const opened = useRef(Date.now());
  const close = () => onChat(null);
  useBackClose(compact, close, root);

  const last = all[all.length - 1]?.id;
  const first = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 260;
    if (first.current || near || all[all.length - 1]?.out) el.scrollTo({ top: el.scrollHeight, behavior: first.current ? "instant" : "smooth" });
    first.current = false;
  }, [last]);
  useEffect(() => { if (!compact) input.current?.focus(); }, [compact]);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
  }, [text]);

  const submit = async () => {
    const v = text.trim();
    if (!v) return;
    setText("");
    setSent(n => n + 1);
    input.current?.focus();
    if (!(await onSend(id, v))) setText(v);
  };
  const touch = matchMedia("(pointer: coarse)").matches;

  return (
    <motion.div ref={root} className="thread" initial={{ opacity: 0, x: compact ? 48 : 24 }} animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: compact ? 48 : 0, transition: { duration: 0.18, ease: easeIn } }} transition={{ duration: 0.4, ease: easeOut }}>
      <header className="thread-head">
        {compact && <button className="icon-btn" aria-label={t("back")} onClick={close}><ArrowLeft /></button>}
        <Shared id={id} on={compact}><Avatar id={id} name={name} size={44} online={online} /></Shared>
        <div className="grow">
          <b className="ellipsis">{name}</b>
          <small>{t(online === null ? "stChecking" : online ? "stOnline" : "stOffline")}{presence[id]?.online && presence[id].rtt !== null ? ` · ${presence[id].rtt} ms` : ""}</small>
        </div>
        <button className="icon-btn" aria-label={t("options")} onClick={() => setMenu(true)}><MoreVertical /></button>
      </header>

      <div className="bubbles" ref={scroller} role="log" aria-label={t("messages")}>
        <p className="e2e"><Lock />{t("chatEncrypted")}</p>
        {all.length > limit && <button className="btn btn-quiet btn-sm older" onClick={() => setLimit(n => n + 200)}>{t("showOlder")}</button>}
        {shown.map((m, i) => {
          const prev = shown[i - 1], next = shown[i + 1];
          const joinsPrev = !!prev && prev.out === m.out && m.at - prev.at < 180_000 && dayKey(prev.at) === dayKey(m.at);
          const joinsNext = !!next && next.out === m.out && next.at - m.at < 180_000 && dayKey(next.at) === dayKey(m.at);
          return (
            <div key={m.id} className="bubble-slot">
              {(!prev || dayKey(prev.at) !== dayKey(m.at)) && <div className="day"><span>{dayLabel(t, m.at)}</span></div>}
              <Bubble m={m} joinsPrev={joinsPrev} joinsNext={joinsNext} fresh={m.at > opened.current - 500} />
            </div>
          );
        })}
      </div>

      <form className="writer" onSubmit={e => { e.preventDefault(); submit(); }}>
        <button type="button" className="icon-btn" aria-label={t("sendFiles")} title={t("sendFiles")} disabled={!canWrite} onClick={() => onFiles(id)}><Paperclip /></button>
        <textarea ref={input} className="input" rows={1} value={text} disabled={!canWrite} maxLength={8000} enterKeyHint={touch ? "enter" : "send"}
          placeholder={t(canWrite ? "writeMessage" : "cantWrite")} aria-label={t("writeMessage")}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !touch && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
        <motion.button type="submit" className="send-btn" aria-label={t("send")} disabled={!text.trim()}
          animate={{ scale: text.trim() ? 1 : 0.84, rotate: text.trim() ? 0 : 45 }} transition={spring} whileTap={{ scale: 0.9 }}>
          {/* The arrow leaves with the message, the next one moves up. */}
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={sent} initial={{ y: 26, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -30, opacity: 0, transition: { duration: 0.24, ease: easeOut } }} transition={spring}><ArrowUp /></motion.span>
          </AnimatePresence>
        </motion.button>
      </form>

      <Modal open={menu} onClose={() => { setMenu(false); setConfirm(false); }} label={name}>
        <DialogHead title={name} sub={t(confirm ? "deleteChatSub" : "options")} lead={<Avatar id={id} name={name} size={48} />} onClose={() => { setMenu(false); setConfirm(false); }} />
        <div className="menu-list">
          {confirm ? (
            <>
              <button className="btn btn-danger" onClick={() => { setMenu(false); onDelete(id); }}><Trash2 />{t("deleteForever")}</button>
              <button className="btn btn-line" onClick={() => setConfirm(false)}>{t("cancel")}</button>
            </>
          ) : (
            <>
              <button className="btn btn-line" disabled={!canWrite} onClick={() => { setMenu(false); onFiles(id); }}><Paperclip />{t("sendFiles")}</button>
              <button className="btn btn-danger" onClick={() => setConfirm(true)}><Trash2 />{t("deleteChat")}</button>
            </>
          )}
        </div>
      </Modal>
    </motion.div>
  );
}

const Bubble = memo(function Bubble({ m, joinsPrev, joinsNext, fresh }: { m: Message; joinsPrev: boolean; joinsNext: boolean; fresh: boolean }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(m.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }).catch(() => {});
  const Mark = m.delivery === "queued" ? Clock : m.delivery === "refused" ? TriangleAlert : CheckCheck;
  return (
    <motion.div className={`bubble ${m.out ? "out" : "in"} ${joinsPrev ? "jp" : ""} ${joinsNext ? "jn" : ""}`}
      initial={fresh ? { opacity: 0, scale: 0.7, y: 18 } : false} animate={{ opacity: 1, scale: 1, y: 0 }} transition={spring}
      style={{ transformOrigin: m.out ? "100% 100%" : "0% 100%" }}>
      <p>
        {m.text.split(LINK).map((part, i) => i % 2
          ? <a key={i} href={part} onClick={e => { e.preventDefault(); api.openLink(part).catch(() => {}); }}>{part}</a>
          : part)}
        {/* Written: ciphertext runs over it once. Received: the text comes out of the ciphertext. */}
        {fresh && <span className="cipher" aria-hidden>{cipher(Math.min(900, Math.ceil(m.text.length * 1.1) + 6), m.text.length + 3)}</span>}
      </p>
      <span className="bubble-foot">
        <button aria-label={t("copy")} title={t("copy")} onClick={copy}>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={String(copied)} {...swap}>{copied ? <DrawnCheck size={14} /> : <Copy />}</motion.span>
          </AnimatePresence>
        </button>
        <time>{formatTime(m.at)}</time>
        {m.out && (
          <span className={`mark ${m.delivery}`} title={t(m.delivery === "queued" ? "msgQueued" : m.delivery === "refused" ? "msgRefused" : "msgSent")}>
            <AnimatePresence mode="popLayout" initial={false}><motion.span key={m.delivery} {...swap}><Mark /></motion.span></AnimatePresence>
          </span>
        )}
      </span>
      {m.delivery === "queued" && !joinsNext && <small className="bubble-note">{t("msgQueued")}</small>}
      {m.delivery === "refused" && <small className="bubble-note err">{t("msgRefused")}</small>}
    </motion.div>
  );
});
