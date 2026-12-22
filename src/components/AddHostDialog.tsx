import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Network, X } from "lucide-react";
import { item } from "../lib/motion";
import { useT } from "../lib/i18n";
import { DialogHead, Modal } from "./Modal";

interface Props { open: boolean; myIp?: string; hosts: string[]; onClose: () => void; onSave: (hosts: string[]) => Promise<boolean> }

/** Devices reached by address, for networks that drop broadcasts between their clients. */
export function AddHostDialog({ open, myIp, hosts, onClose, onSave }: Props) {
  const { t } = useT();
  const [ip, setIp] = useState("");
  const [busy, setBusy] = useState(false);
  const ok = /^\s*\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?\s*$/.test(ip);
  const add = async () => {
    setBusy(true);
    if (await onSave([...hosts.filter(h => h !== ip.trim()), ip.trim()])) setIp("");
    setBusy(false);
  };
  return (
    <Modal open={open} onClose={onClose} label={t("addByIp")}>
      <DialogHead title={t("addByIp")} sub={t("addByIpSub")} onClose={onClose} />
      <form className="form" onSubmit={e => { e.preventDefault(); if (ok) add(); }}>
        <label className="field"><span>{t("ipAddress")}</span>
          <input className="input mono" inputMode="decimal" enterKeyHint="done" autoComplete="off" placeholder="192.168.178.20" value={ip} onChange={e => setIp(e.target.value)} />
        </label>
        {myIp && <p className="hint left">{t("yourIp")} <span className="mono">{myIp}</span></p>}
        <button className="btn btn-primary" disabled={!ok || busy}>{busy ? <Loader2 className="spin" /> : <Network />}{t("connect")}</button>
      </form>
      <div className="list">
        <AnimatePresence initial={false} mode="popLayout">
          {hosts.map((h, i) => (
            <motion.div key={h} className="row" {...item(i)} layout>
              <span className="glyph"><Network /></span>
              <span className="grow mono">{h}</span>
              <button className="icon-btn" aria-label={t("removeItem", { name: h })} onClick={() => onSave(hosts.filter(x => x !== h))}><X /></button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Modal>
  );
}
