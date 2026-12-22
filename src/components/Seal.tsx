import type { CSSProperties } from "react";
import { motion, type Transition } from "framer-motion";
import { easeOut, spring } from "../lib/motion";

/* Shapes that turn into each other: every path of a pair has the same points, so nothing is swapped, it moves. */

export type SealState = "open" | "closed" | "done";
const snap: Transition = { type: "spring", stiffness: 520, damping: 19, mass: 0.8 };
const LOCK = { attrX: 5, attrY: 10.5, width: 14, height: 10, rx: 3 };
const SPARKS = [0, 45, 90, 135, 180, 225, 270, 315];
const DISC = { attrX: 1.5, attrY: 1.5, width: 21, height: 21, rx: 10.5 };

/** A padlock that snaps shut when the encrypted connection stands and becomes a green check when all has arrived. */
export function Seal({ state, size = 26 }: { state: SealState; size?: number }) {
  return (
    <svg className={`seal ${state}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {state !== "open" && (
        <motion.circle key={state} className="seal-wave" cx={12} cy={12} r={11} initial={{ scale: 0.7, opacity: 0.6 }} animate={{ scale: 1.9, opacity: 0 }}
          transition={{ duration: 0.8, ease: easeOut, delay: 0.08 }} />
      )}
      {/* Sparks fly off the big one when everything has arrived. */}
      {state === "done" && size > 40 && SPARKS.map((a, i) => (
        <motion.path key={a} className="seal-spark" d="M12 -1V-4" transform-origin="12 12" style={{ rotate: a, originX: "12px", originY: "12px", transformBox: "view-box" }}
          initial={{ pathLength: 0, pathOffset: 0, opacity: 1 }} animate={{ pathLength: [0, 1, 0], pathOffset: [0, 0, 1], opacity: [1, 1, 0] }} transition={{ duration: 0.6, ease: easeOut, delay: 0.14 + (i % 2) * 0.05 }} />
      ))}
      <motion.path className="seal-bow" d="M8 11.5V8a4 4 0 0 1 8 0V11.5" initial={false} style={{ originX: 0, originY: 1 }} transition={snap}
        animate={state === "open" ? { rotate: -24, y: -1.5, scaleY: 1, opacity: 1 } : state === "closed" ? { rotate: 0, y: 0, scaleY: 1, opacity: 1 } : { rotate: 0, y: 4, scaleY: 0.2, opacity: 0 }} />
      <motion.rect className="seal-body" initial={false} animate={state === "done" ? DISC : LOCK} transition={spring} />
      <motion.path className="seal-mark" initial={false} transition={state === "done" ? { ...spring, delay: 0.1 } : spring}
        animate={{ d: state === "done" ? "M7.4 12.4L10.6 15.6L16.8 8.9" : "M12 14.4L12 15.5L12 16.6" }} />
    </svg>
  );
}

const ARROW = {
  send: ["M7 17L12 12L17 7", "M7 7L17 7L17 17"],
  receive: ["M17 7L12 12L7 17", "M17 17L7 17L7 7"],
};
const CHECK = ["M5 12.6L9.8 17.4L19 7.4", "M19 7.4L19 7.4L19 7.4"];
const CROSS = ["M7 7L12 12L17 17", "M17 7L12 12L7 17"];

/** The direction arrow of a transfer; its lines fold into a check, or a cross when it failed. */
export function ArrowMark({ direction, state }: { direction: "send" | "receive"; state: "run" | "done" | "failed" }) {
  const d = state === "done" ? CHECK : state === "failed" ? CROSS : ARROW[direction];
  return (
    <svg className="mark-svg" width={22} height={22} viewBox="0 0 24 24" aria-hidden>
      {d.map((x, i) => <motion.path key={i} initial={false} animate={{ d: x, opacity: state === "done" && i ? 0 : 1 }} transition={{ ...spring, delay: i * 0.05 }} />)}
    </svg>
  );
}

/** A check that is drawn, with a circle around it on request. */
export function DrawnCheck({ circle, size = 18 }: { circle?: boolean; size?: number }) {
  return (
    <svg className="mark-svg" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {circle && <motion.circle cx={12} cy={12} r={10} initial={{ pathLength: 0, rotate: -90 }} animate={{ pathLength: 1, rotate: -90 }} transition={{ duration: 0.5, ease: easeOut }} />}
      <motion.path d={circle ? "M8 12.3L11 15.2L16.2 9.4" : CHECK[0]} initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 1 }}
        transition={{ duration: 0.38, ease: easeOut, delay: circle ? 0.22 : 0.08, opacity: { duration: 0.01, delay: circle ? 0.22 : 0.08 } }} />
    </svg>
  );
}

const HEX = "0123456789ABCDEF";
/** Looks like encrypted data; the same input gives the same output. */
export function cipher(n: number, seed = 7) {
  let s = "", x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += HEX[(x >> 16) & 15]; }
  return s;
}

const LANES = [-13, 9, -4, 14, -9, 3];
function Flow({ hex, side }: { hex: boolean; side: "from" | "to" }) {
  return (
    <span className={`flow ${side} ${hex ? "hex" : "raw"}`}>
      {LANES.map((y, i) => <i key={i} style={{ "--i": i, "--y": `${y}px` } as CSSProperties}><b>{hex ? cipher(2, i * 97 + 11) : ""}</b></i>)}
    </span>
  );
}

/** Data on its way: loose files go into the lock and leave it as ciphertext (the other way round when receiving).
 *  When everything has arrived, both sides are drawn into the lock and it turns into the check. */
export function SecureStream({ state, direction, moving, secure }: { state: SealState; direction: "send" | "receive"; moving: boolean; secure: boolean }) {
  return (
    <div className={`stream ${state} ${moving ? "moving" : ""} ${secure ? "" : "plain"}`} aria-hidden>
      <Flow side="from" hex={secure && direction === "receive"} />
      <Seal state={secure || state === "done" ? state : "open"} size={46} />
      <Flow side="to" hex={secure && direction === "send"} />
    </div>
  );
}
