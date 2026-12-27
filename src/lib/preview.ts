import type { Message } from "./api";
import type { T } from "./i18n";

export const duration = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** What a call line says: `text` holds the seconds, 0 when nobody answered. */
export function callLine(t: T, m: Message): string {
  const seconds = Number(m.text) || 0;
  if (seconds) return `${t("callLog")} · ${duration(seconds * 1000)}`;
  return t(m.out ? "callNoAnswer" : "callMissed");
}

/** A message in one line: chat list, quoted reply, notification. */
export function preview(t: T, m: Message): string {
  switch (m.kind) {
    case "sticker": return `🖼️ ${t("sticker")}`;
    case "voice": return `🎤 ${t("voiceMessage")} ${duration(m.media?.ms ?? 0)}`;
    case "call": return `📞 ${callLine(t, m)}`;
    default: return m.text;
  }
}
