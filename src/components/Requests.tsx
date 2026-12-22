import { motion } from "framer-motion";
import { Download, FileText, Lock, LockOpen, UserPlus } from "lucide-react";
import { formatBytes, type FriendRequest, type IncomingRequest } from "../lib/api";
import { useT } from "../lib/i18n";
import { item } from "../lib/motion";
import { Avatar } from "./Avatar";
import { DialogHead, Modal } from "./Modal";
import { Sonar } from "./Sonar";

export function TransferRequest({ req, more, onAnswer }: { req?: IncomingRequest; more: number; onAnswer: (r: IncomingRequest, accept: boolean, befriend?: boolean) => void }) {
  const { t } = useT();
  return (
    <Modal open={!!req} label={t("incoming")}>
      {req && (
        <motion.div key={req.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
          <DialogHead lead={<Sonar small><Download /></Sonar>} title={req.peer} sub={t("wantsToSend", { n: req.file_count, size: formatBytes(req.total_size) })} />
          <div className="tags">
            <span className={req.secure ? "ok" : "warn"}>{req.secure ? <Lock /> : <LockOpen />}{t(req.secure ? "encrypted" : "notEncrypted")}</span>
            {!req.known && <span className="warn">{t("notFriend")}</span>}
            {more > 0 && <span>{t("moreRequests", { n: more })}</span>}
          </div>
          <ul className="files">
            {req.files.map((f, i) => <motion.li key={f + i} {...item(i + 1)}><FileText /><span className="ellipsis">{f}</span></motion.li>)}
            {req.file_count > req.files.length && <motion.li {...item(req.files.length + 1)}>{t("moreN", { n: req.file_count - req.files.length })}</motion.li>}
          </ul>
          <div className="btn-row end">
            <button className="btn btn-line" onClick={() => onAnswer(req, false)}>{t("decline")}</button>
            {!req.known && req.peer_id && <button className="btn btn-line" onClick={() => onAnswer(req, true, true)}><UserPlus />{t("acceptAdd")}</button>}
            <button className="btn btn-primary" onClick={() => onAnswer(req, true)}><Download />{t("accept")}</button>
          </div>
        </motion.div>
      )}
    </Modal>
  );
}

export function FriendRequestDialog({ req, onAnswer }: { req?: FriendRequest; onAnswer: (r: FriendRequest, accept: boolean) => void }) {
  const { t } = useT();
  return (
    <Modal open={!!req} label={t("friendRequest")}>
      {req && (
        <>
          <DialogHead title={req.name} sub={t("friendRequestText")}
            lead={<motion.span initial={{ scale: 0.3, rotate: -25 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 260, damping: 12, delay: 0.1 }}><Avatar id={req.from} name={req.name} size={60} /></motion.span>} />
          <div className="btn-row end">
            <button className="btn btn-line" onClick={() => onAnswer(req, false)}>{t("decline")}</button>
            <button className="btn btn-primary" onClick={() => onAnswer(req, true)}><UserPlus />{t("accept")}</button>
          </div>
        </>
      )}
    </Modal>
  );
}
