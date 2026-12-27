import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { motion } from "framer-motion";
import { X } from "lucide-react";
import { easeOut, spring } from "../lib/motion";
import { Avatar } from "./Avatar";
import { cipher, DrawnCheck, Seal, type SealState } from "./Seal";

/** One receiver (or source) at the end of a branch. */
export interface Branch {
  key: string;
  /** Empty: a nameless source. */
  name: string;
  sub?: string;
  pct: number;
  state: "wait" | "run" | "done" | "failed";
}

/** More branches than this are folded into one "+n". */
const MAX = 24;

interface Props {
  branches: Branch[];
  state: SealState;
  moving: boolean;
  /** Receiving: the branches come in from the sources on the left. */
  merge?: boolean;
}

/** The lock of a transfer, with one line per device: it splits up when several receive, and joins when
 *  several send. Each line fills with that device's progress; ciphertext runs along it while bytes flow. */
export function Fan({ branches, state, moving, merge }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const over = branches.length - MAX;
  const shown = over > 0
    ? [...branches.slice(0, MAX - 1), {
        key: "more", name: `+${over + 1}`, state: (branches.slice(MAX - 1).every(b => b.state === "done") ? "done" : "run") as Branch["state"],
        pct: branches.slice(MAX - 1).reduce((n, b) => n + b.pct, 0) / (over + 1),
      }]
    : branches;
  const n = shown.length;
  const gap = n <= 3 ? 40 : n <= 6 ? 32 : n <= 12 ? 26 : 22;
  const height = Math.max(64, n * gap);
  const cy = height / 2;
  const label = merge ? 14 : Math.min(172, Math.max(96, width * 0.3));
  const lock = width < 480 ? 56 : Math.min(190, width * 0.28);
  // Built from the lock outwards, then mirrored for merging.
  const end = width - label;
  const lockX = merge ? width - lock : lock;
  const x = (v: number) => (merge ? width - v : v);
  const start = lock + 30;
  const bend = Math.max(24, Math.min(110, (end - start) * 0.5));
  const dense = n > 8;
  const dots = n <= 3 ? 4 : n <= 8 ? 3 : n <= 14 ? 2 : 1;

  const paths = shown.map((_, i) => {
    const y = (i + 0.5) * (height / n);
    return { y, d: `M${x(start)} ${cy}C${x(start + bend * 0.55)} ${cy} ${x(start + bend * 0.45)} ${y} ${x(start + bend)} ${y}L${x(end)} ${y}` };
  });
  const solo = merge ? { from: x(start), to: x(8) } : { from: 8, to: lock - 30 };

  return (
    <div ref={box} className={`fan ${dense ? "dense" : ""} ${moving ? "moving" : ""} ${merge ? "merge" : ""}`} style={{ height }}>
      {width > 0 && (
        <>
          <svg width={width} height={height} aria-hidden>
            <path className="fan-track" d={`M${merge ? width - 8 : solo.from} ${cy}H${merge ? width - lock + 30 : solo.to}`} />
            {paths.map((p, i) => (
              <g key={shown[i].key} className={shown[i].state}>
                <motion.path className="fan-track" d={p.d} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.05 * i }} />
                <motion.path className="fan-fill" d={p.d} initial={{ pathLength: 0 }} animate={{ pathLength: Math.max(0.001, shown[i].pct / 100), opacity: shown[i].pct > 0 ? 1 : 0 }}
                  transition={{ duration: 0.45, ease: easeOut }} />
              </g>
            ))}
          </svg>
          {/* The one side: loose data on its way into the lock, or out of it. */}
          <span className="fan-dots" aria-hidden>
            {[0, 1, 2, 3].map(i => (
              <i key={i} className="raw" style={{ offsetPath: `path("M${merge ? width - lock + 30 : 8} ${cy}H${merge ? width - 8 : lock - 30}")`, animationDelay: `${-i * 0.55}s` }} />
            ))}
          </span>
          <span className="fan-dots" aria-hidden>
            {paths.map((p, i) => shown[i].state === "run" && Array.from({ length: dots }, (_, k) => (
              <i key={`${shown[i].key}-${k}`} className="hex" style={{ offsetPath: `path("${p.d}")`, animationDelay: `${-(k * (2.2 / dots) + i * 0.17)}s`, animationDirection: merge ? "reverse" : "normal" } as CSSProperties}>
                {cipher(2, i * 31 + k * 97 + 11)}
              </i>
            )))}
          </span>
          <span className="fan-lock" style={{ left: lockX, top: cy }}>
            <Seal state={state} size={n > 3 ? 40 : 46} />
          </span>
          {shown.map((b, i) => (
            <motion.span key={b.key} className={`fan-node ${b.state}`} style={merge ? { left: 0, top: paths[i].y, width: label } : { left: end, top: paths[i].y, width: label }}
              initial={{ opacity: 0, scale: 0.5 }} animate={{ opacity: 1, scale: 1 }} transition={{ ...spring, delay: 0.12 + 0.05 * Math.min(i, 12) }}>
              {merge ? <i className="fan-end" /> : (
                <>
                  <span className="fan-ic">
                    {b.state === "done" ? <DrawnCheck size={14} /> : b.state === "failed" ? <X /> : <Avatar id={b.key} name={b.name} size={dense ? 18 : 24} />}
                  </span>
                  <span className="fan-name" title={b.sub ? `${b.name} · ${b.sub}` : b.name}>
                    <b className="ellipsis">{b.name}</b>
                    {b.sub && !dense && n <= 4 && <small className="ellipsis">{b.sub}</small>}
                  </span>
                  {b.state === "run" && <small className="fan-pct">{Math.floor(b.pct)}%</small>}
                </>
              )}
            </motion.span>
          ))}
        </>
      )}
    </div>
  );
}
