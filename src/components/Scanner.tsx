import { useEffect, useRef, useState } from "react";
import { Html5Qrcode } from "html5-qrcode";
import { useT } from "../lib/i18n";

/** Camera view that reads a friend code. Loaded only when someone scans (the decoder is large). */
export default function Scanner({ onCode }: { onCode: (c: string) => void }) {
  const { t } = useT();
  const [error, setError] = useState("");
  const cb = useRef(onCode);
  cb.current = onCode;
  useEffect(() => {
    const scanner = new Html5Qrcode("qr-reader", false);
    let gone = false, done = false;
    const stop = () => scanner.stop().then(() => scanner.clear()).catch(() => {});
    const started = scanner
      .start({ facingMode: "environment" }, { fps: 10, qrbox: 220 }, text => {
        if (done || !/giga-/i.test(text)) return;
        done = true;
        cb.current(text.trim());
      }, () => {})
      // Closed while the camera was still starting: turn it off again.
      .then(() => { if (gone) stop(); return true; })
      .catch(e => { if (!gone) setError(String(e)); return false; });
    return () => { gone = true; started.then(ok => { if (ok && scanner.isScanning) stop(); }); };
  }, []);
  return (
    <div className="scanner">
      <div id="qr-reader" />
      {!error && <span className="scan-line" aria-hidden />}
      {error && <p className="error-text">{t("cameraUnavailable", { e: error })}</p>}
    </div>
  );
}
