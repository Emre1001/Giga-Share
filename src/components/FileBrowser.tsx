import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ArrowUp, Check, ChevronRight, File, FileArchive, FileImage, FileMusic, FileText, FileVideo, Folder, Send } from "lucide-react";
import { api, formatBytes, type FileEntry, type Listing } from "../lib/api";
import { useT } from "../lib/i18n";
import { item } from "../lib/motion";
import { DialogHead, Modal } from "./Modal";

const KINDS = [
  [/\.(jpe?g|png|gif|webp|heic|bmp|svg)$/i, FileImage],
  [/\.(mp4|mkv|webm|mov|avi)$/i, FileVideo],
  [/\.(mp3|m4a|flac|wav|ogg|opus)$/i, FileMusic],
  [/\.(zip|rar|7z|tar|gz)$/i, FileArchive],
  [/\.(txt|md|pdf|docx?|xlsx?|pptx?)$/i, FileText],
] as const;
const iconOf = (e: FileEntry) => (e.dir ? Folder : KINDS.find(([re]) => re.test(e.name))?.[1] ?? File);

/** The entries of one folder; with `chosen`, files and folders are ticked instead of opened. */
export function FileList({ start, chosen, onChoose, onOpen, onDir }: {
  start: string | null;
  chosen?: string[];
  onChoose?: (path: string) => void;
  onOpen?: (path: string) => void;
  /** The folder now shown. */
  onDir?: (path: string) => void;
}) {
  const { t } = useT();
  const [dir, setDir] = useState(start);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  useEffect(() => setDir(start), [start]);
  useEffect(() => {
    let gone = false;
    setError("");
    api.listDir(dir).then(l => { if (!gone) { setListing(l); onDir?.(l.path); } }, e => !gone && setError(String(e)));
    return () => { gone = true; };
  }, [dir]);

  return (
    <div className="files">
      {listing?.parent && (
        <button type="button" className="file-row up" onClick={() => setDir(listing.parent)}>
          <span className="file-ic"><ArrowUp /></span><span className="grow"><b>{t("upOne")}</b></span>
        </button>
      )}
      {error && <p className="hint">{error}</p>}
      {listing?.entries.length === 0 && <p className="hint">{t("emptyFolder")}</p>}
      {listing?.entries.map((e, i) => {
        const Icon = iconOf(e);
        const on = chosen?.includes(e.path);
        return (
          <motion.div key={e.path} className={`file-line ${on ? "on" : ""}`} {...item(Math.min(i, 12))}>
            {chosen && (
              <button type="button" className="file-tick" role="checkbox" aria-checked={on} aria-label={e.name} onClick={() => onChoose?.(e.path)}>{on && <Check />}</button>
            )}
            <button type="button" className="file-row" onClick={() => (e.dir ? setDir(e.path) : chosen ? onChoose?.(e.path) : onOpen?.(e.path))}>
              <span className={`file-ic ${e.dir ? "dir" : ""}`}><Icon /></span>
              <span className="grow"><b className="ellipsis">{e.name}</b>{!e.dir && <small>{formatBytes(e.size)}</small>}</span>
              {e.dir && <ChevronRight />}
            </button>
          </motion.div>
        );
      })}
    </div>
  );
}

/** A folder inside the app, for systems that cannot show one themselves. */
export function FileBrowser({ path, onClose, onOpen, onSend }: { path: string | null; onClose: () => void; onOpen: (path: string) => void; onSend?: (paths: string[]) => void }) {
  const { t } = useT();
  const [chosen, setChosen] = useState<string[]>([]);
  useEffect(() => setChosen([]), [path]);
  const name = path?.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return (
    <Modal open={path !== null} onClose={onClose} label={name}>
      <DialogHead title={name} onClose={onClose} />
      <FileList start={path} onOpen={onOpen} chosen={onSend ? chosen : undefined} onChoose={p => setChosen(c => (c.includes(p) ? c.filter(x => x !== p) : [...c, p]))} />
      {onSend && chosen.length > 0 && (
        <div className="btn-row end"><button type="button" className="btn btn-primary" onClick={() => onSend(chosen)}><Send />{t("send")}</button></div>
      )}
    </Modal>
  );
}

/** Choosing a folder with a remote control: a TV has no system dialog for it. */
export function FolderChooser({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (path: string) => void }) {
  const { t } = useT();
  const [dir, setDir] = useState("");
  return (
    <Modal open={open} onClose={onClose} label={t("chooseFolder")}>
      <DialogHead title={t("chooseFolder")} sub={dir} onClose={onClose} />
      <FileList start={null} onDir={setDir} />
      <div className="btn-row end"><button type="button" className="btn btn-primary" data-first disabled={!dir} onClick={() => onPick(dir)}><Check />{t("useFolder")}</button></div>
    </Modal>
  );
}
