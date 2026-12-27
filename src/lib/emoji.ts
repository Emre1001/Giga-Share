import { store } from "./store";

export { EMOJI } from "./emojiData";

export const TONES = ["", "🏻", "🏼", "🏽", "🏾", "🏿"];
export const savedTone = () => { const x = store.get<unknown>("gs-tone", ""); return TONES.includes(x as string) ? (x as string) : ""; };
export const saveTone = (tone: string) => store.set("gs-tone", tone);

let known: RegExp | null | undefined;
/** The emoji with this skin tone for every person in it, or unchanged where there is no such picture. */
export function withTone(e: string, tone: string): string {
  if (!tone) return e;
  const toned = e.replace(/(\p{Emoji_Modifier_Base})\uFE0F?/gu, `$1${tone}`);
  if (known === undefined) {
    try { known = new RegExp("^\\p{RGI_Emoji}$", "v"); } catch { known = null; }
  }
  if (known) return known.test(toned) ? toned : e;
  return e.includes("\u200D👦") || e.includes("\u200D👧") || e.includes("\u200D🧒") ? e : toned;
}

// Each device draws with its own emoji. What its font does not know yet is left out instead of showing boxes.
const NEWEST = new Set("🫩 🫆 🪾 🫜 🪉 🪏 🫟 🫪 🫯 🫈 🫍 🛘 🪊 🪎".split(" "));
let probe: CanvasRenderingContext2D | null | undefined;
export function canDraw(e: string): boolean {
  // Windows shows flags as two letters; they still arrive as flags on the other side.
  if (/^\p{Regional_Indicator}/u.test(e)) return true;
  if (probe === undefined) {
    probe = Object.assign(document.createElement("canvas"), { width: 24, height: 24 }).getContext("2d", { willReadFrequently: true });
    if (probe) { probe.font = '16px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif'; probe.textBaseline = "top"; }
  }
  if (!probe) return true;
  // A sequence the font cannot join falls apart into several pictures and gets wider.
  if (probe.measureText(e).width > probe.measureText("😀").width * 1.5) return false;
  if (!NEWEST.has(e)) return true;
  probe.clearRect(0, 0, 24, 24);
  probe.fillText(e, 0, 2);
  const d = probe.getImageData(0, 0, 24, 24).data;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 40 && (Math.abs(d[i] - d[i + 1]) > 12 || Math.abs(d[i + 1] - d[i + 2]) > 12)) return true;
  return false;
}

export const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

const KEY = "gs-emoji";
export function recentEmoji(): string[] {
  const list = store.get<unknown>(KEY, []);
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string").slice(0, 24) : [];
}
export function usedEmoji(e: string) {
  store.set(KEY, [e, ...recentEmoji().filter(x => x !== e)].slice(0, 24));
}

/** One to three emoji and nothing else: shown large. */
export function onlyEmoji(text: string): boolean {
  if (text.length > 48) return false;
  return /^(?:(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|[\u{E0020}-\u{E007F}])*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)\s*){1,3}$/u.test(text);
}
