import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { QRCodeSVG } from "qrcode.react";
import { X, Smartphone, Loader2, Copy, Check, Plus, RefreshCw, FileText, Info } from "lucide-react";
import { api, formatBytes, type WebStatus } from "../lib/api";
import { Modal } from "./Modal";
import { useT } from "../lib/i18n";

interface Props {
  open: boolean;
  status: WebStatus;
  onStatus: (s: WebStatus) => void;
  onClose: () => void;
  onError: (e: string) => void;
  /** Opens the file picker and shares the picked files. */
  onAdd: () => void;
}

const OFF: WebStatus = { running: false, urls: [], files: [], clients: [] };

/** iPhone & browser: QR code to the page this device serves on the LAN, plus what it shares there. */
export function WebShareDialog({ open, status, onStatus, onClose, onError, onAdd }: Props) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pick, setPick] = useState(0);
  const url = status.urls[Math.min(pick, status.urls.length - 1)] ?? "";

  const run = async (f: () => Promise<WebStatus | unknown>, after?: (r: unknown) => void) => {
    setBusy(true);
    try { after?.(await f()); } catch (e) { onError(String(e)); }
    setBusy(false);
  };
  const copy = async () => {
    await navigator.clipboard.writeText(url).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <Modal open={open} onClose={onClose}>
      <div className="dialog-head">
        <div>
          <p className="eyebrow" style={{ marginBottom: 8 }}><b>{t("webShare")}</b> · {t("noAppNeeded")}</p>
          <h3>{t("webTitle")}</h3>
          <p className="sub">{t("webSub")}</p>
        </div>
        <button className="icon-btn" onClick={onClose}><X /></button>
      </div>
      <AnimatePresence mode="wait" initial={false}>
        {status.running ? (
          <motion.div key="on" style={{ display: "grid", gap: 12, justifyItems: "center" }}
            initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }}>
            <div className="qr live-ring">
              {url ? <QRCodeSVG value={url} size={190} level="M" /> : <Loader2 className="spin" />}
            </div>
            <button className="code-chip mono" onClick={copy} disabled={!url} title={t("webCopy")} style={{ maxWidth: "100%" }}>
              <span className="ellipsis">{url || "—"}</span>{copied ? <Check /> : <Copy />}
            </button>
            {status.urls.length > 1 && (
              <div className="chips">
                {status.urls.map((u, i) => (
                  <button key={u} className={`chip ${i === pick ? "on" : ""}`} onClick={() => setPick(i)}>{new URL(u).hostname}</button>
                ))}
              </div>
            )}
            <p className={`web-clients ${status.clients.length ? "live" : ""}`}>
              {status.clients.length
                ? <><span className="dot" />{t("webConnected", { name: status.clients.join(", ") })}</>
                : <><Loader2 className="spin" size={13} />{t("webWaiting")}</>}
            </p>

            <div className="web-files">
              <div className="card-head" style={{ marginBottom: 4 }}>
                <span className="eyebrow">{t("webShared")}</span>
                <span className="right" style={{ display: "flex", gap: 6 }}>
                  {status.files.length > 0 && (
                    <button className="btn btn-ghost btn-sm" onClick={() => run(() => api.webUnshare(null), r => onStatus(r as WebStatus))}>{t("webClear")}</button>
                  )}
                  <button className="btn btn-line btn-sm" onClick={onAdd}><Plus />{t("webAdd")}</button>
                </span>
              </div>
              {status.files.length === 0 ? (
                <p className="muted" style={{ fontSize: 13 }}>{t("webNoFiles")}</p>
              ) : (
                <ul className="files">
                  {status.files.map(f => (
                    <li key={f.id}>
                      <FileText size={14} />
                      <span className="ellipsis" style={{ flex: 1 }}>{f.name}</span>
                      <span className="muted mono" style={{ fontSize: 12 }}>{formatBytes(f.size)}</span>
                      <button className="icon-btn sm" title={t("remove")} onClick={() => run(() => api.webUnshare(f.id), r => onStatus(r as WebStatus))}><X /></button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="dialog-actions" style={{ width: "100%", marginTop: 4 }}>
              <button className="btn btn-ghost btn-sm" style={{ marginRight: "auto" }} title={t("webNewLinkHint")} disabled={busy}
                onClick={() => run(() => api.webResetLink(), r => onStatus(r as WebStatus))}><RefreshCw />{t("webNewLink")}</button>
              <button className="btn btn-danger" disabled={busy} onClick={() => run(() => api.webStop(), () => onStatus(OFF))}>
                {busy ? <Loader2 className="spin" /> : null}{t("webStop")}
              </button>
            </div>
          </motion.div>
        ) : (
          <motion.div key="off" style={{ display: "grid", justifyItems: "center", gap: 16, padding: "10px 0" }}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="empty-art big pulse"><Smartphone /></div>
            <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.webStart(), r => onStatus(r as WebStatus))}>
              {busy ? <Loader2 className="spin" /> : <Smartphone />}{t("webStart")}
            </button>
            <p className="muted web-note"><Info size={13} />{t("webAirdrop")}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </Modal>
  );
}
