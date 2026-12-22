import { MotionGlobalConfig, type Transition, type Variants } from "framer-motion";
import { useSyncExternalStore } from "react";
import { store } from "./store";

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

const REDUCE = "(prefers-reduced-motion: reduce)";
export const useSystemReduced = () => useMedia(REDUCE);

/** Settings → Animations. Off: everything takes its final state at once (framer-motion, CSS via `.no-motion`, theme reveal). */
const KEY = "gs-motion";
let motionOn = store.get(KEY, true);
const motionSubs = new Set<() => void>();
const applyMotion = () => {
  MotionGlobalConfig.skipAnimations = !motionOn;
  document.documentElement.classList.toggle("no-motion", !motionOn);
};
applyMotion();
export function setMotion(on: boolean) {
  motionOn = on;
  store.set(KEY, on);
  applyMotion();
  motionSubs.forEach(f => f());
}
export const useMotionOn = () => useSyncExternalStore(cb => { motionSubs.add(cb); return () => { motionSubs.delete(cb); }; }, () => motionOn);

export const reducedMotion = () => !motionOn || matchMedia(REDUCE).matches;

/** How long an answered request stays to show its check. */
export const answerPause = () => (reducedMotion() ? 0 : 620);

/** A wave of light runs from the finger over the pressed control (its `::after`, see styles.css). */
const WAVE = ".btn,.action,.tile-main,.nav-item,.row-main,.chat-row,.dock,button.setting";
addEventListener("pointerdown", e => {
  const el = e.button === 0 && e.target instanceof Element ? e.target.closest<HTMLElement>(WAVE) : null;
  if (!el || (el as HTMLButtonElement).disabled || reducedMotion()) return;
  const b = el.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
  const r = Math.hypot(Math.max(x, b.width - x), Math.max(y, b.height - y));
  el.animate(
    [{ clipPath: `circle(0px at ${x}px ${y}px)`, opacity: 0.16 }, { clipPath: `circle(${r}px at ${x}px ${y}px)`, opacity: 0.12, offset: 0.6 }, { clipPath: `circle(${r}px at ${x}px ${y}px)`, opacity: 0 }],
    { duration: 620, easing: "cubic-bezier(.16,1,.3,1)", pseudoElement: "::after" },
  );
}, { passive: true });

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
  // The device catches them.
  to.animate([{ transform: "scale(1)" }, { transform: "scale(.88)", offset: 0.3 }, { transform: "scale(1.1)", offset: 0.62 }, { transform: "scale(1)" }], { duration: 460, delay: 560, easing: "ease-out" });
}
