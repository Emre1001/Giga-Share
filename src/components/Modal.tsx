import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence, useDragControls } from "framer-motion";
import { X } from "lucide-react";
import { useBackClose } from "../lib/back";
import { useT } from "../lib/i18n";
import { easeIn, spring, useCompact } from "../lib/motion";

interface Props { open: boolean; onClose?: () => void; label: string; children: ReactNode }

/** Dialogs render into <body>, outside `.app`: a dialog opened from inside a page would otherwise sit inside
 *  an animated view, whose transform turns `position: fixed` into "fixed to the view" and clips it, and it
 *  would go inert with that page. On phones the dialog is a sheet that can be pulled down. */
export function Modal({ open, onClose, label, children }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const compact = useCompact();
  const drag = useDragControls();
  useBackClose(open, onClose, root);
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    // Focus moves into the dialog, unless a field in it already took it.
    const raf = requestAnimationFrame(() => {
      const r = root.current;
      if (r && !r.contains(document.activeElement)) r.querySelector<HTMLElement>("[role=dialog]")?.focus();
    });
    return () => { cancelAnimationFrame(raf); if (before?.isConnected) before.focus?.({ preventScroll: true }); };
  }, [open]);
  useEffect(() => {
    if (!open || !onClose) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const hidden = compact ? { y: "105%" } : { opacity: 0, y: 22, scale: 0.95 };
  const node = (
    <AnimatePresence>
      {open && (
        <motion.div ref={root} className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.2 } }}
          onMouseDown={e => e.target === e.currentTarget && onClose?.()}>
          <motion.div className="dialog" role="dialog" aria-modal aria-label={label} tabIndex={-1}
            initial={hidden} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ ...hidden, transition: { duration: 0.2, ease: easeIn } }} transition={spring}
            drag={compact && onClose ? "y" : false} dragListener={false} dragControls={drag} dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0.04, bottom: 1 }}
            onDragEnd={(_, i) => { if (i.offset.y > 110 || i.velocity.y > 600) onClose?.(); }}>
            {compact && onClose && <div className="grabber" onPointerDown={e => drag.start(e)} aria-hidden />}
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
  return createPortal(node, document.body);
}

export function DialogHead({ title, sub, onClose, lead }: { title: ReactNode; sub?: ReactNode; onClose?: () => void; lead?: ReactNode }) {
  const { t } = useT();
  return (
    <div className="dialog-head">
      {lead}
      <div className="grow">
        <h3>{title}</h3>
        {sub && <p className="sub">{sub}</p>}
      </div>
      {onClose && <button className="icon-btn" aria-label={t("close")} onClick={onClose}><X /></button>}
    </div>
  );
}
