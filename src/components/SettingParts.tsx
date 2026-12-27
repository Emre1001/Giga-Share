import type { ReactNode } from "react";
import { motion } from "framer-motion";
import { item } from "../lib/motion";

/** The whole row switches, not only the small knob. */
export function Toggle({ title, sub, on, onChange }: { title: string; sub?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className="setting" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="grow"><b>{title}</b>{sub && <small>{sub}</small>}</span>
      <span className="switch" aria-hidden />
    </button>
  );
}

export function Group({ title, i, children }: { title: string; i: number; children: ReactNode }) {
  return (
    <motion.section className="group" {...item(i)}>
      <h4>{title}</h4>
      <div className="group-box">{children}</div>
    </motion.section>
  );
}
