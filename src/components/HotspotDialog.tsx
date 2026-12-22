import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { QRCodeSVG } from "qrcode.react";
import { Zap, Loader2, Wifi, KeyRound } from "lucide-react";
import { api, type HotspotInfo } from "../lib/api";
import { item, spring } from "../lib/motion";
import { DialogHead, Modal } from "./Modal";
import { Sonar } from "./Sonar";
import { useT } from "../lib/i18n";

interface Props {
  open: boolean;
  isDesktop: boolean;
  info: HotspotInfo | null;
  onInfo: (i: HotspotInfo | null) => void;
  onClose: () => void;
  onError: (e: string) => void;
}

/** Characters with a meaning in `WIFI:` codes have to be escaped. */
const esc = (s: string) => s.replace(/([\\;,:"])/g, "\\$1");

/** Direct link: this computer opens a Wi-Fi hotspot, the other device joins via QR. */
export function HotspotDialog({ open, isDesktop, info, onInfo, onClose, onError }: Props) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    try { onInfo(await api.hotspotStart()); } catch (e) { onError(String(e)); }
    setBusy(false);
  };
  const stop = async () => {
    setBusy(true);
    await api.hotspotStop().catch(e => onError(String(e)));
    onInfo(null);
    setBusy(false);
  };
  const morph = { initial: { opacity: 0, scale: 0.9 }, animate: { opacity: 1, scale: 1 }, exit: { opacity: 0, scale: 0.9, transition: { duration: 0.15 } }, transition: spring };

  return (
    <Modal open={open} onClose={onClose} label={t("directLink")}>
      <DialogHead title={t("directTitle")} sub={t(isDesktop ? "directSub" : "directSubPhone")} onClose={onClose} />
      <AnimatePresence mode="popLayout" initial={false}>
        {!isDesktop ? (
          <motion.ol key="mobile" className="steps">
            {(["directStep1", "directStep2", "directStep3"] as const).map((k, i) => <motion.li key={k} {...item(i)}><b>{i + 1}</b>{t(k)}</motion.li>)}
          </motion.ol>
        ) : info ? (
          <motion.div key="on" className="qr-view" {...morph}>
            <div className="qr"><QRCodeSVG value={`WIFI:T:WPA;S:${esc(info.ssid)};P:${esc(info.password)};;`} size={200} level="M" /></div>
            <div className="wifi-creds mono">
              <span><Wifi />{info.ssid}</span>
              <span><KeyRound />{info.password}</span>
            </div>
            <p>{t("directScan")}</p>
            <button className="btn btn-danger" disabled={busy} onClick={stop}>{busy && <Loader2 className="spin" />}{t("directStop")}</button>
          </motion.div>
        ) : (
          <motion.div key="off" className="qr-view" {...morph}>
            <Sonar active={busy}><Zap /></Sonar>
            <button className="btn btn-primary" disabled={busy} onClick={start}>{busy ? <Loader2 className="spin" /> : <Zap />}{t("directStart")}</button>
          </motion.div>
        )}
      </AnimatePresence>
    </Modal>
  );
}
