import type { Transition, Variants } from "framer-motion";
import { useSyncExternalStore } from "react";

/** One motion language: things arrive fast and land softly, leave quickly, and what the user moves is springy. */
export const easeOut = [0.16, 1, 0.3, 1] as const;
export const easeIn = [0.7, 0, 0.84, 0] as const;
export const spring: Transition = { type: "spring", stiffness: 420, damping: 27, mass: 0.9 };
export const softSpring: Transition = { type: "spring", stiffness: 240, damping: 24 };
export const leave: Transition = { duration: 0.18, ease: easeIn };

/** List entry: rises in with an offset per item, glides to its new place, shrinks away. */
export const item = (i = 0) => ({
  initial: { opacity: 0, y: 14, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, scale: 0.94, transition: leave },
  transition: { duration: 0.42, ease: easeOut, delay: 0.05 * Math.min(i, 8), layout: spring },
});

/** Morph between two states in the same spot (icon ↔ icon, label ↔ label). */
export const swap = {
  initial: { opacity: 0, scale: 0.5, rotate: -30 },
  animate: { opacity: 1, scale: 1, rotate: 0 },
  exit: { opacity: 0, scale: 0.5, rotate: 30, transition: { duration: 0.12, ease: easeIn } },
  transition: spring,
};

export interface Dir { x: number; y: number }
/** Views slide along the navigation: up/down next to the sidebar, sideways above the bottom bar. */
export const view: Variants = {
  enter: (d: Dir) => ({ opacity: 0, x: d.x * 36, y: d.y * 36, scale: 0.985 }),
  center: { opacity: 1, x: 0, y: 0, scale: 1, transition: { duration: 0.42, ease: easeOut } },
  exit: (d: Dir) => ({ opacity: 0, x: d.x * -28, y: d.y * -28, scale: 0.985, transition: { duration: 0.2, ease: easeIn } }),
};

function useMedia(q: string) {
  return useSyncExternalStore(
    cb => { const m = matchMedia(q); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => matchMedia(q).matches,
  );
}
/** Same limit as the stylesheet: below it there is a bottom bar and one column. */
export const useCompact = () => useMedia("(max-width: 759px)");

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The chosen files fly from the tray to the device they are sent to. */
export function fly(from: Element | null | undefined, to: Element | null | undefined) {
  if (!from || !to || reducedMotion()) return;
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  if (!a.width || !b.width) return;
  for (let i = 0; i < 3; i++) {
    const el = document.createElement("span");
    el.className = "flyer";
    el.setAttribute("aria-hidden", "true");
    el.style.left = `${a.left + a.width / 2 - 16}px`;
    el.style.top = `${a.top + a.height / 2 - 20}px`;
    document.body.append(el);
    const dx = b.left + b.width / 2 - (a.left + a.width / 2), dy = b.top + b.height / 2 - (a.top + a.height / 2);
    const bend = (dx >= 0 ? -1 : 1) * (30 + i * 14);
    el.animate(
      [
        { transform: `translate(${(i - 1) * 10}px,0) rotate(${(i - 1) * 10}deg) scale(.9)`, opacity: 0 },
        { transform: `translate(${(i - 1) * 14}px,-10px) rotate(${(i - 1) * 14}deg) scale(1)`, opacity: 1, offset: 0.18 },
        { transform: `translate(${dx * 0.55 + bend}px,${dy * 0.55 - 20}px) rotate(${(i - 1) * -8}deg) scale(.85)`, opacity: 1, offset: 0.62 },
        { transform: `translate(${dx}px,${dy}px) rotate(0) scale(.25)`, opacity: 0 },
      ],
      { duration: 620, delay: i * 60, easing: "cubic-bezier(.5,0,.2,1)", fill: "both" },
    ).finished.catch(() => {}).finally(() => el.remove());
  }
}
