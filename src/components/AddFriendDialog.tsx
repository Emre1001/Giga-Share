import { lazy, Suspense, useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { QRCodeSVG } from "qrcode.react";
import { Radar, QrCode, KeyRound, ScanLine, UserPlus, Loader2, ClipboardPaste } from "lucide-react";
import type { Peer } from "../lib/api";
import { easeIn, easeOut, item, spring } from "../lib/motion";
import { DialogHead, Modal } from "./Modal";
import { Avatar } from "./Avatar";
import { OsIcon } from "./OsIcon";
import { Segmented } from "./Segmented";
import { Sonar } from "./Sonar";
import { useT } from "../lib/i18n";

const Scanner = lazy(() => import("./Scanner"));
export type AddTab = "nearby" | "qr" | "code";
const ORDER: AddTab[] = ["nearby", "qr", "code"];

interface Props {
  tab: AddTab | null;
  onTab: (t: AddTab | null) => void;
  code: string;
  nearby: Peer[];
  onAdd: (code: string, name: string) => Promise<boolean>;
}

export function AddFriendDialog({ tab, onTab, code, nearby, onAdd }: Props) {
  const { t } = useT();
  const [input, setInput] = useState("");
  const [name, setName] = useState("");
  const [scan, setScan] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [dir, setDir] = useState(1);
  const close = () => onTab(null);

  useEffect(() => { if (!tab) { setScan(false); setBusy(null); } }, [tab]);

  const go = (next: AddTab) => {
    setDir(ORDER.indexOf(next) >= ORDER.indexOf(tab ?? "nearby") ? 1 : -1);
    setScan(false);
    onTab(next);
  };
  const add = async (c: string, n: string, key = c) => {
    setBusy(key);
    const ok = await onAdd(c, n);
    setBusy(null);
    if (ok) { setInput(""); setName(""); }
  };

  return (
    <Modal open={tab !== null} onClose={close} label={t("addFriend")}>
      <DialogHead title={t("addFriend")} sub={t("addFriendSub")} onClose={close} />
      <Segmented label={t("addFriend")} value={tab ?? "nearby"} onChange={go} options={[
        { value: "nearby", label: t("tabNearby"), icon: <Radar /> },
        { value: "qr", label: t("tabQr"), icon: <QrCode /> },
        { value: "code", label: t("tabCode"), icon: <KeyRound /> },
      ]} />

      <div className="tab-body">
        <AnimatePresence mode="popLayout" initial={false} custom={dir}>
          <motion.div key={`${tab}-${scan}`} custom={dir}
            variants={{ in: (d: number) => ({ opacity: 0, x: d * 32 }), on: { opacity: 1, x: 0 }, out: (d: number) => ({ opacity: 0, x: d * -24, transition: { duration: 0.15, ease: easeIn } }) }}
            initial="in" animate="on" exit="out" transition={{ duration: 0.36, ease: easeOut }}>
            {tab === "nearby" && (nearby.length === 0 ? (
              <div className="empty">
                <Sonar small><Radar /></Sonar>
                <b>{t("noNearby")}</b>
                <p>{t("noNearbyHint")}</p>
              </div>
            ) : (
              <div className="list">
                {nearby.map((p, i) => (
                  <motion.div className="row" key={p.id} {...item(i)}>
                    <Avatar id={p.p2p_id!} name={p.name} />
                    <span className="grow">
                      <b className="ellipsis">{p.name}</b>
                      <small className="with-ic"><OsIcon os={p.os_type} type={p.device_type} size={12} />{p.ip}</small>
                    </span>
                    <button className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => add(p.p2p_id!, p.name, p.id)}>
                      {busy === p.id ? <Loader2 className="spin" /> : <UserPlus />}{t("add")}
                    </button>
                  </motion.div>
                ))}
              </div>
            ))}

            {tab === "qr" && (scan ? (
              <Suspense fallback={<div className="scanner"><Loader2 className="spin" /></div>}>
                <Scanner onCode={c => { setInput(c); go("code"); }} />
              </Suspense>
            ) : (
              <div className="qr-view">
                <motion.div className="qr" initial={{ scale: 0.8, rotate: -4 }} animate={{ scale: 1, rotate: 0 }} transition={spring}>
                  {code ? <QRCodeSVG value={code} size={200} level="M" /> : <Loader2 className="spin" />}
                </motion.div>
                <p>{t("scanHint")}</p>
                <button className="btn btn-line" onClick={() => setScan(true)}><ScanLine />{t("scanTheirs")}</button>
              </div>
            ))}

            {tab === "code" && (
              <form className="form" onSubmit={e => { e.preventDefault(); if (input.trim()) add(input, name); }}>
                <label className="field"><span>{t("friendCode")}</span>
                  <textarea className="input mono" rows={3} placeholder="GIGA-XXXX-XXXX-…" autoCapitalize="characters" autoCorrect="off" spellCheck={false} value={input} onChange={e => setInput(e.target.value)} />
                </label>
                <button type="button" className="btn btn-soft btn-sm self-start" onClick={() => navigator.clipboard.readText().then(setInput).catch(() => {})}><ClipboardPaste />{t("paste")}</button>
                <label className="field"><span>{t("nameOptional")}</span>
                  <input className="input" value={name} maxLength={40} enterKeyHint="send" onChange={e => setName(e.target.value)} />
                </label>
                <button className="btn btn-primary" disabled={!input.trim() || busy !== null}>
                  {busy ? <Loader2 className="spin" /> : <UserPlus />}{t("sendRequest")}
                </button>
              </form>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </Modal>
  );
}
