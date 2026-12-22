import { useId, type ReactNode } from "react";
import { motion } from "framer-motion";
import { spring } from "../lib/motion";

interface Props<V extends string> {
  value: V;
  options: readonly { value: V; label: string; icon?: ReactNode }[];
  onChange: (v: V, el: Element) => void;
  label: string;
}

/** Choice between a few options with an indicator that slides to the chosen one. */
export function Segmented<V extends string>({ value, options, onChange, label }: Props<V>) {
  const id = useId();
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(o => (
        <button key={o.value} role="radio" aria-checked={value === o.value} onClick={e => onChange(o.value, e.currentTarget)}>
          {value === o.value && <motion.span className="seg-bg" layoutId={id} transition={spring} />}
          <span className="seg-label">{o.icon}<span>{o.label}</span></span>
        </button>
      ))}
    </div>
  );
}
