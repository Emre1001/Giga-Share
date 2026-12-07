import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { useBackClose } from "../lib/back";

/** Dialogs render into <body>, outside `.app`: a dialog opened from inside a page (the friends page's
 *  "Add friend") would otherwise sit inside an animated column, whose transform/filter turns
 *  `position: fixed` into "fixed to the column" and clips it, and it would go inert with that page. */
export function Modal({ open, onClose, children }: { open: boolean; onClose?: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useBackClose(open, onClose, root);
  useEffect(() => {
    if (!open || !onClose) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const node = (
    <AnimatePresence>
      {open && (
        <motion.div ref={root} className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          onMouseDown={e => e.target === e.currentTarget && onClose?.()}>
          <motion.div className="dialog" role="dialog" aria-modal
            initial={{ opacity: 0, y: 16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ type: "spring", damping: 26, stiffness: 320 }}>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
  return createPortal(node, document.body);
}
