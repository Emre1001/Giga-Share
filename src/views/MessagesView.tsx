import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft, ArrowUp, ChevronRight, Lock, LogOut, MessageCircle, Mic, MoreVertical, Paperclip, PenLine, Phone, Smile, Trash2, Users, Video, X,
} from "lucide-react";
import {
  dayKey, formatDay, formatTime, isSecure, isToday, isYesterday,
  type Friend, type Group, type Message, type NewMedia, type Peer, type Presence, type Sticker,
} from "../lib/api";
import { useBackClose } from "../lib/back";
import { useT, type T } from "../lib/i18n";
import { easeIn, easeOut, item, spring, swap, useCompact } from "../lib/motion";
import { preview } from "../lib/preview";
import { Avatar } from "../components/Avatar";
import { EmojiPanel } from "../components/EmojiPanel";
import { Bubble, MessageActions, type ActionTarget, type Quote, type Reactions, type Status } from "../components/MessageBubble";
import { DialogHead, Modal } from "../components/Modal";
import { RecordBar } from "../components/Voice";

interface Props {
  messages: Message[];
  friends: Friend[];
  peers: Peer[];
  presence: Record<string, Presence>;
  groups: Group[];
  stickers: Sticker[];
  /** Our own P2P id. */
  myId: string;
  chat: string | null;
  onChat: (id: string | null) => void;
  onSend: (peer: string, text: string, reply: string | null) => Promise<boolean>;
  onSticker: (peer: string, s: Sticker, reply: string | null) => void;
  onVoice: (peer: string, voice: NewMedia, reply: string | null) => void;
  onReact: (peer: string, target: string, emoji: string) => void;
  onCall: (peer: string, video: boolean) => void;
  onFiles: (peer: string) => void;
  onDelete: (peer: string) => void;
  onAddFriend: () => void;
  onCreateGroup: (name: string, members: { id: string; name: string }[]) => Promise<string | null>;
  onCreateSticker: () => void;
  onRemoveSticker: (s: Sticker) => void;
  onSaveSticker: (m: Message) => void;
  onMicError: () => void;
}

interface Person { id: string; name: string }

const dayLabel = (t: T, at: number) => (isToday(at) ? t("today") : isYesterday(at) ? t("yesterday") : formatDay(at));

function GroupIcon({ size = 44 }: { size?: number }) {
  return <span className="avatar group-avatar" style={{ width: size, height: size }} aria-hidden><Users style={{ width: size * 0.46, height: size * 0.46 }} /></span>;
}

const Face = ({ id, name, size = 44, online }: { id: string; name: string; size?: number; online?: boolean | null }) =>
  id.startsWith("g:") ? <GroupIcon size={size} /> : <Avatar id={id} name={name} size={size} online={online} />;

export function MessagesView(p: Props) {
  const { t } = useT();
  const { messages, friends, peers, presence, groups, chat, onChat } = p;
  const compact = useCompact();
  const [composing, setComposing] = useState<"chat" | "group" | null>(null);

  const nameOf = (id: string) =>
    id.startsWith("g:")
      ? groups.find(g => `g:${g.id}` === id)?.name ?? t("group")
      : friends.find(f => f.id === id)?.display_name ?? peers.find(x => x.p2p_id === id)?.name ??
        [...messages].reverse().find(m => m.peer === id && m.name)?.name ?? t("unknownDevice");
  const online = (id: string): boolean | null | undefined =>
    id.startsWith("g:") ? undefined : peers.some(x => x.p2p_id === id) ? true : presence[id]?.online ?? null;

  const chats = useMemo(() => {
    const by = new Map<string, { id: string; last?: Message; unread: number }>();
    for (const g of groups) by.set(`g:${g.id}`, { id: `g:${g.id}`, unread: 0 });
    for (const m of messages) {
      const c = by.get(m.peer);
      const unread = (c?.unread ?? 0) + (m.read || m.out ? 0 : 1);
      by.set(m.peer, { id: m.peer, last: !c?.last || m.at >= c.last.at ? m : c.last, unread });
    }
    return [...by.values()].sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));
  }, [messages, groups]);

  const people: Person[] = [
    ...friends.filter(f => f.link !== "declined").map(f => ({ id: f.id, name: f.display_name })),
    ...peers.filter(x => isSecure(x) && !friends.some(f => f.id === x.p2p_id)).map(x => ({ id: x.p2p_id!, name: x.name })),
  ];

  const lastLine = (m?: Message) => {
    if (!m) return t("groupNew");
    const who = m.out ? `${t("you")}: ` : m.author ? `${groups.flatMap(g => g.members).find(x => x.id === m.author)?.name ?? m.name}: ` : "";
    return who + preview(t, m);
  };

  const list = (
    <motion.div key="list" className="chat-list" initial={compact ? { opacity: 0, x: -36 } : false} animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -28, transition: { duration: 0.18, ease: easeIn } }} transition={{ duration: 0.4, ease: easeOut }}>
      <div className="block-head">
        <h1>{t("messages")}</h1>
        <span className="grow" />
        <button className="btn btn-primary btn-sm" onClick={() => setComposing("chat")}><PenLine />{t("newMessage")}</button>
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
                <Shared id={c.id} on={compact}><Face id={c.id} name={nameOf(c.id)} online={online(c.id)} /></Shared>
                <span className="grow">
                  <b className="ellipsis">{nameOf(c.id)}</b>
                  <small className="ellipsis">{lastLine(c.last)}</small>
                </span>
                <span className="chat-meta">
                  {c.last && <time>{isToday(c.last.at) ? formatTime(c.last.at) : dayLabel(t, c.last.at)}</time>}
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
      group={groups.find(g => `g:${g.id}` === chat)} canWrite={chat.startsWith("g:") ? groups.some(g => `g:${g.id}` === chat) : people.some(x => x.id === chat)} />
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

      <NewChat mode={composing} onMode={setComposing} people={people} online={online} onOpen={id => { setComposing(null); onChat(id); }}
        onAddFriend={() => { setComposing(null); p.onAddFriend(); }} onCreateGroup={p.onCreateGroup} />
    </div>
  );
}

/** A new conversation, or a new group with several people. */
function NewChat({ mode, onMode, people, online, onOpen, onAddFriend, onCreateGroup }: {
  mode: "chat" | "group" | null; onMode: (m: "chat" | "group" | null) => void; people: Person[];
  online: (id: string) => boolean | null | undefined; onOpen: (id: string) => void; onAddFriend: () => void; onCreateGroup: Props["onCreateGroup"];
}) {
  const { t } = useT();
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!mode) { setName(""); setChosen([]); } }, [mode]);
  const create = async () => {
    setBusy(true);
    const id = await onCreateGroup(name.trim(), people.filter(x => chosen.includes(x.id)));
    setBusy(false);
    if (id) onOpen(`g:${id}`);
  };
  const title = t(mode === "group" ? "newGroup" : "newMessage");
  return (
    <Modal open={!!mode} onClose={() => onMode(null)} label={title}>
      <DialogHead title={title} sub={t(mode === "group" ? "newGroupSub" : "newMessageSub")} onClose={() => onMode(null)} />
      {people.length === 0 ? (
        <div className="empty">
          <p>{t("nobodyToWrite")}</p>
          <button className="btn btn-primary" onClick={onAddFriend}>{t("addFriend")}</button>
        </div>
      ) : mode === "group" ? (
        <form onSubmit={e => { e.preventDefault(); create(); }}>
          <label className="field"><span>{t("groupName")}</span>
            <input className="input" autoFocus maxLength={40} enterKeyHint="done" value={name} onChange={e => setName(e.target.value)} /></label>
          <div className="list">
            {people.map((x, i) => {
              const on = chosen.includes(x.id);
              return (
                <motion.button type="button" key={x.id} className={`row pick-row ${on ? "on" : ""}`} aria-pressed={on} {...item(i)}
                  onClick={() => setChosen(c => (on ? c.filter(y => y !== x.id) : [...c, x.id]))}>
                  <Avatar id={x.id} name={x.name} online={online(x.id)} />
                  <span className="grow"><b className="ellipsis">{x.name}</b></span>
                  <span className="pick-box">{on && <motion.i {...swap} />}</span>
                </motion.button>
              );
            })}
          </div>
          <div className="btn-row">
            <button type="button" className="btn btn-line" onClick={() => onMode("chat")}>{t("back")}</button>
            <button className="btn btn-primary" disabled={busy || !name.trim() || !chosen.length}>{t("createGroup")}</button>
          </div>
        </form>
      ) : (
        <div className="list">
          <motion.button className="row" {...item(0)} onClick={() => onMode("group")}>
            <GroupIcon />
            <span className="grow"><b>{t("newGroup")}</b></span>
            <ChevronRight />
          </motion.button>
          {people.map((x, i) => (
            <motion.button key={x.id} className="row" {...item(i + 1)} onClick={() => onOpen(x.id)}>
              <Avatar id={x.id} name={x.name} online={online(x.id)} />
              <span className="grow"><b className="ellipsis">{x.name}</b></span>
            </motion.button>
          ))}
        </div>
      )}
    </Modal>
  );
}

/** On phones the avatar of the row travels into the header of the conversation and back. */
function Shared({ id, on, children }: { id: string; on: boolean; children: ReactNode }) {
  return <motion.span className="shared" layoutId={on ? `chat-${id}` : undefined} transition={spring}>{children}</motion.span>;
}

function Thread({ id, name, online, compact, canWrite, group, ...p }: Props & { id: string; name: string; online: boolean | null | undefined; compact: boolean; canWrite: boolean; group?: Group }) {
  const { t } = useT();
  const { messages, presence, onChat, myId, stickers } = p;
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [menu, setMenu] = useState(false);
  const [sent, setSent] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [limit, setLimit] = useState(80);
  const [panel, setPanel] = useState(false);
  const [recording, setRecording] = useState(false);
  const [reply, setReply] = useState<Message | null>(null);
  const [target, setTarget] = useState<ActionTarget | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const all = useMemo(() => messages.filter(m => m.peer === id).sort((a, b) => a.at - b.at), [messages, id]);
  const shown = all.slice(-limit);
  // Messages that were there when the chat opened do not animate in one by one.
  const opened = useRef(Date.now());
  useBackClose(compact, () => onChat(null), root);
  useBackClose(panel, () => setPanel(false), root);

  const last = all[all.length - 1]?.id;
  const first = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 260;
    if (first.current || near || all[all.length - 1]?.out) el.scrollTo({ top: el.scrollHeight, behavior: first.current ? "instant" : "smooth" });
    first.current = false;
  }, [last, panel, reply]);
  useEffect(() => { if (!compact) input.current?.focus(); }, [compact]);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
  }, [text, recording]);

  const memberName = (mid: string) => group?.members.find(x => x.id === mid)?.name;
  const who = (m: Message) => (m.out ? t("you") : (m.author && memberName(m.author)) || m.name || name);
  const others = group ? group.members.filter(x => x.id !== myId) : [];

  const submit = async () => {
    const v = text.trim();
    if (!v) return;
    const answered = reply;
    setText("");
    setReply(null);
    setSent(n => n + 1);
    input.current?.focus();
    if (!(await p.onSend(id, v, answered?.id ?? null))) { setText(v); setReply(answered); }
  };
  const insert = (e: string) => {
    const el = input.current;
    const [from, to] = el ? [el.selectionStart, el.selectionEnd] : [text.length, text.length];
    setText(text.slice(0, from) + e + text.slice(to));
    requestAnimationFrame(() => el?.setSelectionRange(from + e.length, from + e.length));
  };
  const touch = matchMedia("(pointer: coarse)").matches;

  // Stable callbacks: a new message must not redraw every bubble.
  const live = useRef({ all, p, id });
  live.current = { all, p, id };
  const onActions = useCallback((m: Message, at: DOMRect) => setTarget({ m, at }), []);
  // The action menu keeps the chat inert until it is gone: the field takes the cursor just after.
  const onReply = useCallback((m: Message) => { setReply(m); setTimeout(() => input.current?.focus(), 60); }, []);
  const onJump = useCallback((mid: string) => {
    const index = live.current.all.findIndex(m => m.id === mid);
    if (index < 0) return;
    setLimit(n => Math.max(n, live.current.all.length - index + 10));
    requestAnimationFrame(() => scroller.current?.querySelector(`[data-msg="${CSS.escape(mid)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
    setFlash(mid);
    setTimeout(() => setFlash(null), 1300);
  }, []);
  const onReact = useCallback((m: Message, emoji: string) => live.current.p.onReact(live.current.id, m.id, emoji), []);
  const onCall = useCallback(() => live.current.p.onCall(live.current.id, false), []);

  // Reactions and quotes are kept per message so that unchanged bubbles stay as they are.
  const cache = useRef(new Map<string, { key: string; reactions: Reactions[]; quote?: Quote; author?: { id: string; name: string } }>());
  const details = (m: Message) => {
    const answered = m.reply ? all.find(x => x.id === m.reply) : undefined;
    const author = m.author ? { id: m.author, name: memberName(m.author) ?? m.name } : undefined;
    const key = JSON.stringify([m.reactions, answered?.id, answered && preview(t, answered), author?.name, answered && who(answered)]);
    const have = cache.current.get(m.id);
    if (have?.key === key) return have;
    const by = new Map<string, Reactions>();
    for (const r of m.reactions ?? []) {
      if (!r.emoji) continue;
      const x = by.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false, who: "" };
      const n = r.by ? memberName(r.by) ?? name : t("you");
      by.set(r.emoji, { ...x, count: x.count + 1, mine: x.mine || !r.by, who: x.who ? `${x.who}, ${n}` : n });
    }
    const quote = m.reply ? { id: m.reply, name: answered ? who(answered) : "", text: answered ? preview(t, answered) : t("replyGone") } : undefined;
    const next = { key, reactions: [...by.values()], quote, author };
    cache.current.set(m.id, next);
    return next;
  };

  const readers = (m: Message) => (group ? others.filter(x => m.seen_by?.includes(x.id)).length : m.seen_by?.includes(id) ? 1 : 0);
  const status = (m: Message): Status => {
    if (m.delivery !== "sent") return m.delivery;
    return readers(m) >= Math.max(1, others.length) ? "read" : "sent";
  };
  // "Read" stands under the newest message of ours that someone has read.
  const lastRead = [...shown].reverse().find(m => m.out && m.kind !== "call" && readers(m) > 0)?.id;
  const noteFor = (m: Message) => {
    if (m.id !== lastRead) return undefined;
    const n = readers(m);
    return group && n < others.length ? t("readBy", { n }) : t("msgRead");
  };

  const sub = group
    ? group.members.map(m => (m.id === myId ? t("you") : m.name)).join(", ")
    : `${t(online === null ? "stChecking" : online ? "stOnline" : "stOffline")}${presence[id]?.online && presence[id].rtt !== null ? ` · ${presence[id].rtt} ms` : ""}`;
  const stickerSaved = !!target && stickers.some(s => s.hash === target.m.media?.hash);
  const mine = target?.m.reactions?.find(r => !r.by)?.emoji ?? "";

  return (
    <motion.div ref={root} className="thread" initial={{ opacity: 0, x: compact ? 48 : 24 }} animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: compact ? 48 : 0, transition: { duration: 0.18, ease: easeIn } }} transition={{ duration: 0.4, ease: easeOut }}>
      <header className="thread-head">
        {compact && <button className="icon-btn" aria-label={t("back")} onClick={() => onChat(null)}><ArrowLeft /></button>}
        <Shared id={id} on={compact}><Face id={id} name={name} online={online} /></Shared>
        <div className="grow">
          <b className="ellipsis">{name}</b>
          <small className="ellipsis">{sub}</small>
        </div>
        {!group && (
          <>
            <button className="icon-btn" aria-label={t("call")} title={t("call")} disabled={!canWrite} onClick={() => p.onCall(id, false)}><Phone /></button>
            <button className="icon-btn" aria-label={t("videoCall")} title={t("videoCall")} disabled={!canWrite} onClick={() => p.onCall(id, true)}><Video /></button>
          </>
        )}
        <button className="icon-btn" aria-label={t("options")} onClick={() => setMenu(true)}><MoreVertical /></button>
      </header>

      <div className={`bubbles ${group ? "grouped" : ""}`} ref={scroller} role="log" aria-label={t("messages")}>
        <p className="e2e"><Lock />{t("chatEncrypted")}</p>
        {all.length > limit && <button className="btn btn-quiet btn-sm older" onClick={() => setLimit(n => n + 200)}>{t("showOlder")}</button>}
        {shown.map((m, i) => {
          const prev = shown[i - 1], next = shown[i + 1];
          const same = (a: Message, b: Message) => a.out === b.out && a.author === b.author && Math.abs(a.at - b.at) < 180_000 && dayKey(a.at) === dayKey(b.at);
          const d = details(m);
          return (
            <div key={m.id} className="bubble-slot">
              {(!prev || dayKey(prev.at) !== dayKey(m.at)) && <div className="day"><span>{dayLabel(t, m.at)}</span></div>}
              <Bubble m={m} joinsPrev={!!prev && same(prev, m)} joinsNext={!!next && same(m, next)} fresh={m.at > opened.current - 500}
                status={status(m)} note={noteFor(m)} author={d.author} quote={d.quote} reactions={d.reactions} flash={flash === m.id}
                onActions={onActions} onReply={onReply} onJump={onJump} onReact={onReact} onCall={onCall} />
            </div>
          );
        })}
      </div>

      <div className="writer-area">
        <AnimatePresence>
          {reply && (
            <motion.div className="replying" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease: easeOut }}>
              <div>
                <span className="quote"><b>{t("replyingTo", { name: who(reply) })}</b><span>{preview(t, reply)}</span></span>
                <button type="button" className="icon-btn" aria-label={t("cancel")} onClick={() => setReply(null)}><X /></button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence mode="popLayout" initial={false}>
          {recording ? (
            <RecordBar key="rec" onError={() => { setRecording(false); p.onMicError(); }}
              onDone={voice => { setRecording(false); if (voice) { p.onVoice(id, voice, reply?.id ?? null); setReply(null); } }} />
          ) : (
            <motion.form key="write" className="writer" onSubmit={e => { e.preventDefault(); submit(); }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <button type="button" className="icon-btn" aria-label={t("sendFiles")} title={t("sendFiles")} disabled={!canWrite} onClick={() => p.onFiles(id)}><Paperclip /></button>
              <div className="writer-field">
                <textarea ref={input} className="input" rows={1} value={text} disabled={!canWrite} maxLength={8000} enterKeyHint={touch ? "enter" : "send"}
                  placeholder={t(canWrite ? "writeMessage" : "cantWrite")} aria-label={t("writeMessage")}
                  onChange={e => setText(e.target.value)} onFocus={() => { if (touch) setPanel(false); }}
                  onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !touch && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
                <button type="button" className={`icon-btn writer-emoji ${panel ? "on" : ""}`} aria-label={t("emojiAndStickers")} aria-expanded={panel} disabled={!canWrite}
                  onClick={() => { setPanel(x => !x); if (touch) input.current?.blur(); }}><Smile /></button>
              </div>
              <motion.button type={text.trim() ? "submit" : "button"} className="send-btn" aria-label={t(text.trim() ? "send" : "record")} disabled={!canWrite}
                onClick={e => { if (!text.trim()) { e.preventDefault(); setPanel(false); setRecording(true); } }} transition={spring} whileTap={{ scale: 0.9 }}>
                {/* The arrow leaves with the message; without text the microphone stands there. */}
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span key={text.trim() ? `send-${sent}` : "mic"} initial={{ y: 26, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -30, opacity: 0, transition: { duration: 0.24, ease: easeOut } }} transition={spring}>
                    {text.trim() ? <ArrowUp /> : <Mic />}
                  </motion.span>
                </AnimatePresence>
              </motion.button>
            </motion.form>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {panel && !recording && (
            <EmojiPanel onEmoji={insert} stickers={stickers} onSticker={s => { p.onSticker(id, s, reply?.id ?? null); setReply(null); }}
              onCreate={p.onCreateSticker} onRemove={p.onRemoveSticker} />
          )}
        </AnimatePresence>
      </div>

      <MessageActions target={target} mine={mine} saved={stickerSaved} onClose={() => setTarget(null)} onReact={onReact} onReply={onReply} onSaveSticker={p.onSaveSticker} />

      <Modal open={menu} onClose={() => { setMenu(false); setConfirm(false); }} label={name}>
        <DialogHead title={name} sub={t(confirm ? (group ? "leaveGroupSub" : "deleteChatSub") : group ? "nMembers" : "options", { n: group?.members.length ?? 0 })}
          lead={<Face id={id} name={name} size={48} />} onClose={() => { setMenu(false); setConfirm(false); }} />
        {group && !confirm && (
          <div className="list">
            {group.members.map((m, i) => (
              <motion.div key={m.id} className="row" {...item(i)}>
                <Avatar id={m.id} name={m.name} size={36} />
                <span className="grow"><b className="ellipsis">{m.id === myId ? `${m.name} (${t("you")})` : m.name}</b></span>
              </motion.div>
            ))}
          </div>
        )}
        <div className="menu-list">
          {confirm ? (
            <>
              <button className="btn btn-danger" onClick={() => { setMenu(false); p.onDelete(id); }}>{group ? <LogOut /> : <Trash2 />}{t(group ? "leaveGroup" : "deleteForever")}</button>
              <button className="btn btn-line" onClick={() => setConfirm(false)}>{t("cancel")}</button>
            </>
          ) : (
            <>
              <button className="btn btn-line" disabled={!canWrite} onClick={() => { setMenu(false); p.onFiles(id); }}><Paperclip />{t("sendFiles")}</button>
              <button className="btn btn-danger" onClick={() => setConfirm(true)}>{group ? <LogOut /> : <Trash2 />}{t(group ? "leaveGroup" : "deleteChat")}</button>
            </>
          )}
        </div>
      </Modal>
    </motion.div>
  );
}
