import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Clock3, Plus, Trash2 } from "lucide-react";
import type { Sticker } from "../lib/api";
import { canDraw, EMOJI, recentEmoji, savedTone, saveTone, TONES, usedEmoji, withTone } from "../lib/emoji";
import { useHold } from "../lib/hold";
import { useT } from "../lib/i18n";
import { useMedia } from "../lib/media";
import { spring, swap } from "../lib/motion";
import { Segmented } from "./Segmented";

/** Emoji by group, the last used ones first. */
export function EmojiGrid({ onPick }: { onPick: (e: string) => void }) {
  const { t } = useT();
  const [recent] = useState(recentEmoji);
  const [group, setGroup] = useState(recent.length ? "recent" : EMOJI[0].id);
  const [tone, setTone] = useState(savedTone);
  const list = useMemo(() => {
    if (group === "recent") return recent;
    const all: readonly string[] = EMOJI.find(g => g.id === group)!.list;
    return (group === "emoPeople" ? all.map(e => withTone(e, tone)) : all).filter(canDraw);
  }, [group, tone, recent]);
  const pick = (e: string) => { usedEmoji(e); onPick(e); };
  return (
    <div className="emoji-grid-wrap">
      <div className="emoji-tabs" role="tablist">
        {recent.length > 0 && <Tab on={group === "recent"} label={t("emoRecent")} onClick={() => setGroup("recent")}><Clock3 /></Tab>}
        {EMOJI.map(g => <Tab key={g.id} on={group === g.id} label={t(g.id)} onClick={() => setGroup(g.id)}>{g.icon}</Tab>)}
      </div>
      {group === "emoPeople" && (
        <div className="tone-row" role="radiogroup" aria-label={t("skinTone")}>
          {TONES.map(x => <button type="button" role="radio" aria-checked={tone === x} aria-label={`${t("skinTone")} ✋${x}`} key={x} onClick={() => { setTone(x); saveTone(x); }}>✋{x}</button>)}
        </div>
      )}
      <motion.div key={group} className="emoji-grid" initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0 }} transition={spring}>
        {list.map(e => <button type="button" key={e} onClick={() => pick(e)}>{e}</button>)}
      </motion.div>
    </div>
  );
}

function Tab({ on, label, onClick, children }: { on: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={on} aria-label={label} title={label} onClick={onClick}>
      {on && <motion.span className="emoji-tab-bg" layoutId="emoji-tab" transition={spring} />}
      <span>{children}</span>
    </button>
  );
}

function StickerCell({ s, removing, onUse, onHold, onRemove }: { s: Sticker; removing: boolean; onUse: () => void; onHold: () => void; onRemove: () => void }) {
  const { t } = useT();
  const url = useMedia(s.hash, s.mime);
  const { swallow, handlers } = useHold(onHold);
  return (
    <motion.div className="sticker-cell" layout initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.4 }} transition={spring}>
      <button type="button" className="sticker-use" {...handlers} onClick={() => { if (!swallow()) onUse(); }} aria-label={t("sticker")}>
        {url && <img src={url} alt="" draggable={false} />}
      </button>
      <AnimatePresence>
        {removing && <motion.button type="button" className="sticker-remove" aria-label={t("removeSticker")} onClick={onRemove} {...swap}><Trash2 /></motion.button>}
      </AnimatePresence>
    </motion.div>
  );
}

interface Props {
  onEmoji: (e: string) => void;
  stickers: Sticker[];
  onSticker: (s: Sticker) => void;
  onCreate: () => void;
  onRemove: (s: Sticker) => void;
}

/** The panel under the message field: emoji and the own stickers. */
export function EmojiPanel({ onEmoji, stickers, onSticker, onCreate, onRemove }: Props) {
  const { t } = useT();
  const [tab, setTab] = useState<"emoji" | "sticker">("emoji");
  const [removing, setRemoving] = useState<string | null>(null);
  return (
    <motion.div className="emoji-panel" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}>
      <div className="emoji-panel-inner">
        <Segmented label={t("emojiAndStickers")} value={tab} onChange={setTab} options={[{ value: "emoji", label: t("emoji") }, { value: "sticker", label: t("stickers") }]} />
        {tab === "emoji" ? (
          <EmojiGrid onPick={onEmoji} />
        ) : (
          <div className="sticker-grid">
            <button type="button" className="sticker-new" onClick={onCreate}><Plus /><span>{t("createSticker")}</span></button>
            <AnimatePresence mode="popLayout">
              {stickers.map(s => (
                <StickerCell key={s.hash} s={s} removing={removing === s.hash} onHold={() => setRemoving(r => (r === s.hash ? null : s.hash))}
                  onUse={() => (removing ? setRemoving(null) : onSticker(s))} onRemove={() => { setRemoving(null); onRemove(s); }} />
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>
    </motion.div>
  );
}
