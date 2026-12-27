import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

/** Holding (or the right mouse button) does `onHold`; `swallow` says whether this click only ends such a hold. */
export function useHold(onHold: () => void) {
  const timer = useRef(0);
  const at = useRef({ x: 0, y: 0 });
  const held = useRef(false);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  return {
    swallow: () => { const h = held.current; held.current = false; return h; },
    handlers: {
      onPointerDown: (e: PointerEvent) => {
        held.current = false;
        if (e.button !== 0) return;
        at.current = { x: e.clientX, y: e.clientY };
        timer.current = window.setTimeout(() => { held.current = true; navigator.vibrate?.(18); onHold(); }, 420);
      },
      onPointerMove: (e: PointerEvent) => { if (Math.hypot(e.clientX - at.current.x, e.clientY - at.current.y) > 10) stop(); },
      onPointerUp: stop,
      onPointerCancel: stop,
      onPointerLeave: stop,
      onContextMenu: (e: MouseEvent) => { e.preventDefault(); stop(); if (!held.current) { held.current = true; onHold(); } },
    },
  };
}
