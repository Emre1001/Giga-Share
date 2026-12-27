import { memo, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useIsPresent } from "framer-motion";
import { CheckCheck, Check, Clock, Copy, PhoneCall, PhoneMissed, Plus, Reply, SmilePlus, Star, TriangleAlert } from "lucide-react";
import { api, formatTime, hueOf, type Message } from "../lib/api";
import { useBackClose } from "../lib/back";
import { onlyEmoji, QUICK, usedEmoji } from "../lib/emoji";
import { useHold } from "../lib/hold";
import { useT } from "../lib/i18n";
import { useMedia } from "../lib/media";
import { spring, swap } from "../lib/motion";
import { callLine } from "../lib/preview";
import { Avatar } from "./Avatar";
import { EmojiGrid } from "./EmojiPanel";
import { cipher, DrawnCheck } from "./Seal";
import { VoicePlayer } from "./Voice";

const LINK = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;

export type Status = "queued" | "refused" | "sent" | "read";

export interface Quote { id: string; name: string; text: string }
export interface Reactions { emoji: string; count: number; mine: boolean; who: string }

export interface BubbleProps {
  m: Message;
  joinsPrev: boolean;
  joinsNext: boolean;
  fresh: boolean;
  status: Status;
  /** Line under the bubble ("Read", "Read by 2"). */
  note?: string;
  /** Group only: who wrote it. */
  author?: { id: string; name: string };
  quote?: Quote;
  reactions: Reactions[];
  flash: boolean;
  onActions: (m: Message, at: DOMRect) => void;
  onReply: (m: Message) => void;
  onJump: (id: string) => void;
  onReact: (m: Message, emoji: string) => void;
  onCall: () => void;
}

const touch = () => matchMedia("(pointer: coarse)").matches;

export const Bubble = memo(function Bubble(p: BubbleProps) {
  const { t } = useT();
  const { m, joinsPrev, joinsNext, fresh, status, author, quote, reactions } = p;
  const box = useRef<HTMLDivElement>(null);
  const [swiping] = useState(touch);
  const open = () => box.current && p.onActions(m, box.current.getBoundingClientRect());
  const { swallow, handlers } = useHold(open);
  const big = m.kind === "text" && !quote && onlyEmoji(m.text);
  const bare = m.kind === "sticker" || big;
  const Mark = status === "queued" ? Clock : status === "refused" ? TriangleAlert : status === "read" || status === "sent" ? CheckCheck : Check;
  const label = t(status === "queued" ? "msgQueued" : status === "refused" ? "msgRefused" : status === "read" ? "msgRead" : "msgSent");

  return (
    <div className={`msg ${m.out ? "out" : "in"} ${joinsPrev ? "jp" : ""} ${joinsNext ? "jn" : ""} ${p.flash ? "flash" : ""}`} data-msg={m.id}>
      {author && !m.out && <span className="msg-avatar">{!joinsNext && <Avatar id={author.id} name={author.name} size={30} />}</span>}
      <motion.div className="msg-col" drag={swiping ? "x" : false} dragDirectionLock dragConstraints={{ left: 0, right: 0 }} dragElastic={0.35}
        onDragEnd={(_, i) => { if (i.offset.x > 56) p.onReply(m); }}>
        <motion.div ref={box} className={`bubble ${m.out ? "out" : "in"} ${joinsPrev ? "jp" : ""} ${joinsNext ? "jn" : ""} ${bare ? "bare" : ""}`}
          {...handlers} onClickCapture={e => { if (swallow()) { e.preventDefault(); e.stopPropagation(); } }}
          initial={fresh ? { opacity: 0, scale: 0.7, y: 18 } : false} animate={{ opacity: 1, scale: 1, y: 0 }} transition={spring}
          style={{ transformOrigin: m.out ? "100% 100%" : "0% 100%" }}>
          {author && !m.out && !joinsPrev && <b className="msg-author" style={{ "--hue": hueOf(author.id) } as CSSProperties}>{author.name}</b>}
          {quote && (
            <button type="button" className="quote" onClick={() => p.onJump(quote.id)}>
              <b>{quote.name}</b><span>{quote.text}</span>
            </button>
          )}
          <Body m={m} big={big} fresh={fresh} onCall={p.onCall} />
          <span className="bubble-foot">
            <button type="button" className="msg-more" aria-label={t("react")} title={t("react")} onClick={open}><SmilePlus /></button>
            <time>{formatTime(m.at)}</time>
            {m.out && m.kind !== "call" && (
              <span className={`mark ${status}`} title={label} role="img" aria-label={label}>
                <AnimatePresence mode="popLayout" initial={false}><motion.span key={status} {...swap}><Mark /></motion.span></AnimatePresence>
              </span>
            )}
          </span>
        </motion.div>
        <AnimatePresence initial={false}>
          {reactions.length > 0 && (
            <motion.div className="reactions" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
              <AnimatePresence mode="popLayout">
                {reactions.map(r => (
                  <motion.button type="button" key={r.emoji} layout className={r.mine ? "mine" : ""} title={r.who} aria-pressed={r.mine}
                    onClick={() => p.onReact(m, r.mine ? "" : r.emoji)} initial={{ scale: 0, rotate: -40 }} animate={{ scale: 1, rotate: 0 }} exit={{ scale: 0 }} transition={spring}>
                    <span>{r.emoji}</span>{r.count > 1 && <small>{r.count}</small>}
                  </motion.button>
                ))}
              </AnimatePresence>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {p.note && <motion.small className="msg-note" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>{p.note}</motion.small>}
        </AnimatePresence>
        {status === "queued" && !joinsNext && <small className="msg-note">{t("msgQueued")}</small>}
        {status === "refused" && <small className="msg-note err">{t("msgRefused")}</small>}
      </motion.div>
      <span className="swipe-hint" aria-hidden><Reply /></span>
    </div>
  );
});

function Body({ m, big, fresh, onCall }: { m: Message; big: boolean; fresh: boolean; onCall: () => void }) {
  const { t } = useT();
  const picture = useMedia(m.kind === "sticker" ? m.media?.hash : null, m.media?.mime);
  if (m.kind === "sticker") {
    return (
      <div className="sticker">
        {picture && <motion.img src={picture} alt={t("sticker")} draggable={false} initial={fresh ? { scale: 0.3, rotate: -18 } : false} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 260, damping: 14 }} />}
      </div>
    );
  }
  if (m.kind === "voice" && m.media) return <VoicePlayer media={m.media} />;
  if (m.kind === "call") {
    const missed = !Number(m.text);
    return (
      <button type="button" className={`call-line ${missed ? "missed" : ""}`} onClick={onCall}>
        <span>{missed ? <PhoneMissed /> : <PhoneCall />}</span>
        <span><b>{callLine(t, m)}</b><small>{t("callBack")}</small></span>
      </button>
    );
  }
  return (
    <p className={big ? "emoji-big" : ""}>
      {m.text.split(LINK).map((part, i) => i % 2
        ? <a key={i} href={part} onClick={e => { e.preventDefault(); api.openLink(part).catch(() => {}); }}>{part}</a>
        : part)}
      {/* Written: ciphertext runs over it once. Received: the text comes out of the ciphertext. */}
      {fresh && !big && <span className="cipher" aria-hidden>{cipher(Math.min(900, Math.ceil(m.text.length * 1.1) + 6), m.text.length + 3)}</span>}
    </p>
  );
}

export interface ActionTarget { m: Message; at: DOMRect }

/** Held (or right-clicked) message: reactions above, what can be done with it below. */
export function MessageActions({ target, mine, onClose, onReact, onReply, onSaveSticker, saved }: {
  target: ActionTarget | null; mine: string; saved: boolean;
  onClose: () => void; onReact: (m: Message, emoji: string) => void; onReply: (m: Message) => void; onSaveSticker: (m: Message) => void;
}) {
  return createPortal(
    <AnimatePresence>
      {target && <Pop key={target.m.id} {...target} mine={mine} saved={saved} onClose={onClose} onReact={onReact} onReply={onReply} onSaveSticker={onSaveSticker} />}
    </AnimatePresence>,
    document.body,
  );
}

function Pop({ m, at, mine, saved, onClose, onReact, onReply, onSaveSticker }: ActionTarget & {
  mine: string; saved: boolean; onClose: () => void; onReact: (m: Message, emoji: string) => void; onReply: (m: Message) => void; onSaveSticker: (m: Message) => void;
}) {
  const { t } = useT();
  const root = useRef<HTMLDivElement>(null), card = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pos, setPos] = useState<CSSProperties>({ visibility: "hidden" });
  // While it fades out it no longer counts as open, so the chat behind takes the focus again.
  useBackClose(useIsPresent(), onClose, root);

  // Above the message when there is room, otherwise below; never off the screen.
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const top = at.top - h - 8 >= 12 ? at.top - h - 8 : Math.min(at.bottom + 8, innerHeight - h - 12);
    const left = Math.min(Math.max(12, m.out ? at.right - w : at.left), innerWidth - w - 12);
    setPos({ top: Math.max(12, top), left, transformOrigin: `${m.out ? "100%" : "0%"} ${top < at.top ? "100%" : "0%"}` });
  }, [all]);

  const react = (e: string) => { usedEmoji(e); onReact(m, e === mine ? "" : e); onClose(); };
  const copy = () => navigator.clipboard.writeText(m.text).then(() => { setCopied(true); setTimeout(onClose, 550); }).catch(() => {});

  return (
    <motion.div ref={root} className="pop-back" onPointerDown={e => e.target === root.current && onClose()} onContextMenu={e => e.preventDefault()}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.14 } }}>
      <motion.div ref={card} className="pop" style={pos} role="menu" initial={{ scale: 0.6 }} animate={{ scale: 1 }} exit={{ scale: 0.85 }} transition={spring}>
        {m.kind !== "call" && (
          <div className="pop-emoji">
            {QUICK.map((e, i) => (
              <motion.button type="button" key={e} className={e === mine ? "mine" : ""} onClick={() => react(e)}
                initial={{ scale: 0, y: 10 }} animate={{ scale: 1, y: 0 }} transition={{ ...spring, delay: 0.03 * i }}>{e}</motion.button>
            ))}
            <button type="button" aria-label={t("moreReactions")} aria-expanded={all} onClick={() => setAll(a => !a)}><Plus /></button>
          </div>
        )}
        {all ? <EmojiGrid onPick={react} /> : (
          <div className="pop-list">
            {m.kind !== "call" && <button type="button" role="menuitem" onClick={() => { onReply(m); onClose(); }}><Reply />{t("reply")}</button>}
            {m.kind === "text" && (
              <button type="button" role="menuitem" onClick={copy}>
                <AnimatePresence mode="popLayout" initial={false}><motion.span key={String(copied)} className="ic-swap" {...swap}>{copied ? <DrawnCheck size={16} /> : <Copy />}</motion.span></AnimatePresence>
                {t(copied ? "copied" : "copy")}
              </button>
            )}
            {m.kind === "sticker" && !saved && <button type="button" role="menuitem" onClick={() => { onSaveSticker(m); onClose(); }}><Star />{t("saveSticker")}</button>}
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}
