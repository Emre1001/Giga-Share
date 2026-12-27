// A remote control only has arrows and OK: the arrows move to the nearest thing in that direction.
import { useEffect } from "react";

const WAYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const CAN_FOCUS = 'button:not(:disabled),a[href],input:not([type="hidden"]):not([hidden]),select,textarea,[tabindex="0"]';

const reachable = () => [...document.querySelectorAll<HTMLElement>(CAN_FOCUS)].filter(el => !el.closest("[inert]") && el.getClientRects().length > 0);

/** Focus the marked element of the newest dialog, else of the page. */
export function focusFirst() {
  const all = reachable();
  const best = all.find(el => el.closest(".overlay,.call-back,.call") && el.matches(".btn-primary,.call-btn.green,[data-first]"))
    ?? all.find(el => el.matches("[data-first]"))
    // Otherwise stay on the page that was just chosen.
    ?? all.find(el => el.matches(".tv-item[aria-current]")) ?? all[0];
  best?.focus();
}

export function useSpatialNav(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      const way = WAYS[e.key];
      if (!way) return;
      const here = document.activeElement as HTMLElement | null;
      // Left and right belong to the text cursor and to sliders.
      if (way[0] && here && (here.matches('input[type="text"],input[type="range"],input:not([type]),textarea'))) return;
      const all = reachable();
      if (!here || here === document.body || !all.includes(here)) {
        e.preventDefault();
        focusFirst();
        return;
      }
      const a = here.getBoundingClientRect();
      const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
      let best: HTMLElement | undefined, score = Infinity;
      for (const el of all) {
        if (el === here) continue;
        const b = el.getBoundingClientRect();
        const dx = b.left + b.width / 2 - ax, dy = b.top + b.height / 2 - ay;
        const along = dx * way[0] + dy * way[1];
        if (along < 4) continue;
        // Sideways distance costs more, and not at all while the two overlap in that direction.
        const overlap = way[0] ? b.top < a.bottom && b.bottom > a.top : b.left < a.right && b.right > a.left;
        const across = overlap ? 0 : Math.abs(way[0] ? dy : dx);
        const s = along + across * 2.5;
        if (s < score) { score = s; best = el; }
      }
      e.preventDefault();
      if (best) {
        best.focus();
        best.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
        return;
      }
      // Nothing further that way: scroll the surrounding list, so that plain text can be read too.
      for (let el = here.parentElement; el && way[1]; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
          el.scrollBy({ top: way[1] * el.clientHeight * 0.6, behavior: "smooth" });
          break;
        }
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [on]);
}
