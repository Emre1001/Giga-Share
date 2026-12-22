import type { CSSProperties } from "react";

const DIGITS = "0123456789".split("");

/** A number whose digits roll to their new value like a counter. Keyed from the right, so 9 → 10 adds a digit in front. */
export function Roll({ value }: { value: number }) {
  const s = String(value);
  return (
    <span className="roll">
      <span className="sr">{s}</span>
      {s.split("").map((d, i) => (
        <span key={s.length - i} className="roll-d" aria-hidden><span style={{ "--d": d } as CSSProperties}>{DIGITS.map(n => <i key={n}>{n}</i>)}</span></span>
      ))}
    </span>
  );
}
