import { useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Download, FileText, Folder, Lock, LockOpen, UserPlus } from "lucide-react";
import { formatBytes, type PathInfo, type FriendRequest, type IncomingRequest } from "../lib/api";
import { useT } from "../lib/i18n";
import { item, swap } from "../lib/motion";
import { Avatar } from "./Avatar";
import { DialogHead, Modal } from "./Modal";
import { DrawnCheck } from "./Seal";
import { Sonar } from "./Sonar";

/** The accept button turns into a green check before the dialog leaves. */
function Accept({ ok, icon, onClick }: { ok: boolean; icon: ReactNode; onClick: () => void }) {
  const { t } = useT();
  return (
    <button className={`btn btn-primary ${ok ? "ok" : ""}`} onClick={onClick}>
      <AnimatePresence mode="popLayout" initial={false}><motion.span key={String(ok)} className="ic-swap" {...swap}>{ok ? <DrawnCheck /> : icon}</motion.span></AnimatePresence>
      {t("accept")}
    </button>
  );
}

function Item({ x, i }: { x: PathInfo; i: number }) {
  const { t } = useT();
  return (
    <motion.li className={x.folder ? "dir" : ""} {...item(i)}>
      {x.folder ? <Folder /> : <FileText />}
      <span className="grow"><span className="ellipsis">{x.name}</span>{x.folder && <small>{x.files ? `${t("filesN", { n: x.files })} · ${formatBytes(x.size)}` : t("emptyFolder")}</small>}</span>
    </motion.li>
  );
}

export function TransferRequest({ req, more, onAnswer }: { req?: IncomingRequest; more: number; onAnswer: (r: IncomingRequest, accept: boolean, befriend?: boolean) => void }) {
  const { t } = useT();
  const [taken, setTaken] = useState("");
  const ok = !!req && taken === req.id;
  const answer = (accept: boolean, befriend?: boolean) => {
    if (!req || ok) return;
    if (accept) setTaken(req.id);
    onAnswer(req, accept, befriend);
  };
  const folder = req?.item_count === 1 && req.items[0].folder;
  const hidden = !req ? 0 : folder ? req.file_count - req.inside.length : req.item_count - req.items.length;
  return (
    <Modal open={!!req} label={t("incoming")}>
      {req && (
        <motion.div key={req.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
          <DialogHead lead={<Sonar small done={ok}><AnimatePresence mode="popLayout" initial={false}><motion.span key={String(ok)} {...swap}>{ok ? <DrawnCheck size={24} /> : <Download />}</motion.span></AnimatePresence></Sonar>} title={req.peer} sub={folder ? t("wantsToSendFolder") : t("wantsToSend", { n: req.file_count, size: formatBytes(req.total_size) })} />
          <div className="tags">
            <span className={req.secure ? "ok" : "warn"}>{req.secure ? <Lock /> : <LockOpen />}{t(req.secure ? "encrypted" : "notEncrypted")}</span>
            {!req.known && <span className="warn">{t("notFriend")}</span>}
            {more > 0 && <span>{t("moreRequests", { n: more })}</span>}
          </div>
          <ul className="files">
            {req.items.map((x, i) => <Item key={x.name + i} x={x} i={i + 1} />)}
            {req.inside.map((f, i) => <motion.li key={f + i} className="in" {...item(i + 2)}><FileText /><span className="ellipsis">{f}</span></motion.li>)}
            {hidden > 0 && <motion.li className={folder ? "in" : ""} {...item(req.items.length + req.inside.length + 1)}>{t("moreN", { n: hidden })}</motion.li>}
          </ul>
          <div className="btn-row end">
            <button className="btn btn-line" disabled={ok} onClick={() => answer(false)}>{t("decline")}</button>
            {!req.known && req.peer_id && <button className="btn btn-line" disabled={ok} onClick={() => answer(true, true)}><UserPlus />{t("acceptAdd")}</button>}
            <Accept ok={ok} icon={<Download />} onClick={() => answer(true)} />
          </div>
        </motion.div>
      )}
    </Modal>
  );
}

export function FriendRequestDialog({ req, onAnswer }: { req?: FriendRequest; onAnswer: (r: FriendRequest, accept: boolean) => void }) {
  const { t } = useT();
  const [taken, setTaken] = useState("");
  const ok = !!req && taken === req.id;
  return (
    <Modal open={!!req} label={t("friendRequest")}>
      {req && (
        <>
          <DialogHead title={req.name} sub={t("friendRequestText")}
            lead={<motion.span initial={{ scale: 0.3, rotate: -25 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 260, damping: 12, delay: 0.1 }}><Avatar id={req.from} name={req.name} size={60} /></motion.span>} />
          <div className="btn-row end">
            <button className="btn btn-line" disabled={ok} onClick={() => onAnswer(req, false)}>{t("decline")}</button>
            <Accept ok={ok} icon={<UserPlus />} onClick={() => { if (!ok) { setTaken(req.id); onAnswer(req, true); } }} />
          </div>
        </>
      )}
    </Modal>
  );
}
