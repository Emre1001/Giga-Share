import { useEffect, useRef, type RefObject } from "react";

// Open overlays, newest last. Android's back gesture closes the newest one instead of leaving the app.
// An overlay without onClose (e.g. an incoming transfer that needs an answer) swallows back.
type Entry = { close: () => void; closable: () => boolean; els: RefObject<HTMLElement | null>[] };
const stack: Entry[] = [];

declare global {
  interface Window { __nativeBack?: () => boolean }
}

/** Called by MainActivity on back; `false` lets the system leave the app. */
window.__nativeBack = () => {
  const top = stack[stack.length - 1];
  if (top?.closable()) { stack.pop(); top.close(); syncInert(); }
  return !!top;
};

const inerted = new Set<HTMLElement>();

/** Everything behind the newest overlay is inert: not focusable, not tappable, hidden from screen readers.
 *  An overlay may sit deep inside `.app` (e.g. a dialog rendered by a page): its ancestors stay live and only
 *  their other children go inert, so the overlay itself can never end up inside an inert subtree. */
function syncInert() {
  for (const el of inerted) el.inert = false;
  inerted.clear();
  const app = document.querySelector(".app");
  const top = stack[stack.length - 1];
  if (!app || !top) return;
  const els = top.els.map(r => r.current).filter((e): e is HTMLElement => !!e);
  if (!els.length) return; // not mounted yet; the rAF in useBackClose syncs again
  const keep = els.filter(e => app.contains(e));
  const walk = (parent: Element) => {
    for (const c of Array.from(parent.children) as HTMLElement[]) {
      if (keep.includes(c) || c.classList.contains("toasts")) continue;
      if (keep.some(k => c.contains(k))) walk(c);
      else { c.inert = true; inerted.add(c); }
    }
  };
  walk(app);
  // Older overlays portaled out of `.app` (dialogs in <body>) go inert too.
  for (const e of stack.slice(0, -1))
    for (const r of e.els) {
      const el = r.current;
      if (el && !app.contains(el) && !els.includes(el)) { el.inert = true; inerted.add(el); }
    }
}

/** Registers an open overlay. `els` are its top-level elements (backdrop, panel), inside `.app` or portaled out of it. */
export function useBackClose(open: boolean, onClose: (() => void) | undefined, ...els: RefObject<HTMLElement | null>[]) {
  const cb = useRef(onClose);
  cb.current = onClose;
  const elsRef = useRef(els);
  elsRef.current = els;
  useEffect(() => {
    if (!open) return;
    const entry: Entry = { close: () => cb.current?.(), closable: () => !!cb.current, els: elsRef.current };
    stack.push(entry);
    syncInert();
    // AnimatePresence may attach the element a frame later; sync again once it is in the DOM.
    const raf = requestAnimationFrame(syncInert);
    return () => {
      cancelAnimationFrame(raf);
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      syncInert();
    };
  }, [open]);
}
