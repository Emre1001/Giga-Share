// The television: few, large things, everything reachable with the arrows and OK of the remote.
import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { QRCodeSVG } from "qrcode.react";
import { ArrowLeft, ArrowUpDown, Check, Download, Send, Settings as SettingsIcon, UserPlus } from "lucide-react";
import { baseName, type Friend, type LanStatus, type P2pStatus, type Peer, type Presence } from "../lib/api";
import { useBackClose } from "../lib/back";
import { useT, type Key } from "../lib/i18n";
import { spring, view } from "../lib/motion";
import { focusFirst, useSpatialNav } from "../lib/spatial";
import { useRunningCount } from "../lib/transfers";
import { Avatar } from "./Avatar";
import { FileList } from "./FileBrowser";

interface Props {
  name: string;
  p2p: P2pStatus;
  lan: LanStatus;
  peers: Peer[];
  friends: Friend[];
  presence: Record<string, Presence>;
  /** The transfers list, shared with the normal interface. */
  activity: ReactNode;
  /** A request is on the screen: it takes the focus. */
  asking: string | undefined;
  onSend: (targets: string[], paths: string[]) => void;
  onAddFriend: () => void;
  /** The settings page, the same as everywhere else. */
  settings: ReactNode;
}

type Page = "receive" | "send" | "activity" | "settings";
const PAGES: { id: Page; label: Key; icon: typeof Send }[] = [
  { id: "receive", label: "receive", icon: Download },
  { id: "send", label: "send", icon: Send },
  { id: "activity", label: "activity", icon: ArrowUpDown },
  { id: "settings", label: "settings", icon: SettingsIcon },
];

export function TvApp(p: Props) {
  const { t } = useT();
  const [page, setPage] = useState<Page>("receive");
  const [files, setFiles] = useState<string[]>([]);
  const [choosing, setChoosing] = useState<"files" | "devices">("files");
  const [targets, setTargets] = useState<string[]>([]);
  const running = useRunningCount();
  useSpatialNav(true);
  useBackClose(page !== "receive" && !(page === "send" && choosing === "devices"), () => setPage("receive"));
  useBackClose(page === "send" && choosing === "devices", () => setChoosing("files"));
  useEffect(() => {
    document.documentElement.classList.add("tv");
    return () => document.documentElement.classList.remove("tv");
  }, []);
  // A request or a new step puts the focus where OK does the expected thing.
  useEffect(() => {
    const x = setTimeout(focusFirst, 380);
    return () => clearTimeout(x);
  }, [p.asking, page, choosing]);

  const open = (next: Page) => {
    if (next === "send") {
      window.GigaNative?.requestStorage?.();
      setChoosing("files");
    }
    setPage(next);
  };
  const devices = [
    ...p.peers.map(x => ({ target: `lan:${x.id}`, id: x.p2p_id ?? x.id, name: x.name, sub: t("onSameNetwork") })),
    ...p.friends.filter(f => !p.peers.some(x => x.p2p_id === f.id)).map(f => ({ target: `friend:${f.id}`, id: f.id, name: f.display_name, sub: t(p.presence[f.id]?.online ? "stOnline" : "stOffline") })),
  ];
  const send = () => {
    p.onSend(targets, files);
    setFiles([]);
    setTargets([]);
    setChoosing("files");
    setPage("activity");
  };
  const toggle = (list: string[], x: string) => (list.includes(x) ? list.filter(y => y !== x) : [...list, x]);

  return (
    <div className="tv-app">
      <nav className="tv-nav" aria-label={t("mainNav")}>
        <span className="tv-brand"><img src="/icon.png" alt="" width={44} height={44} /><b>Giga-Share</b></span>
        {PAGES.map(x => (
          <button key={x.id} className={`tv-item ${x.id === "settings" ? "push" : ""}`} aria-current={page === x.id ? "page" : undefined} onClick={() => open(x.id)}>
            {page === x.id && <motion.span className="nav-bg" layoutId="tv-nav" transition={spring} />}
            <x.icon /><span>{t(x.label)}</span>
            {x.id === "activity" && running > 0 && <i className="badge">{running}</i>}
          </button>
        ))}
        <button className="tv-item" onClick={p.onAddFriend}><UserPlus /><span>{t("addFriend")}</span></button>
      </nav>

      <main className="tv-main">
        <AnimatePresence mode="popLayout" initial={false} custom={{ x: 0, y: 1 }}>
          <motion.div key={page + choosing} className="tv-page" custom={{ x: 0, y: 1 }} variants={view} initial="enter" animate="center" exit="exit">
            {page === "receive" && (
              <div className="tv-receive">
                <div>
                  <span className="tv-pulse" aria-hidden><i /><i /><Download /></span>
                  <h1>{t("readyToReceive")}</h1>
                  <p>{t("tvFindMe", { name: p.name })}</p>
                  {p.lan.ips[0] && <p className="mono">{t("yourIp")} {p.lan.ips[0]}</p>}
                </div>
                {p.p2p.friend_code && (
                  <figure className="tv-code">
                    <span><QRCodeSVG value={p.p2p.friend_code} size={220} level="M" /></span>
                    <figcaption>{t("tvScan")}</figcaption>
                  </figure>
                )}
              </div>
            )}
            {page === "send" && choosing === "files" && (
              <>
                <h1>{t("whatToSend")}</h1>
                <FileList start={null} chosen={files} onChoose={f => setFiles(l => toggle(l, f))} />
                <div className="btn-row end">
                  <button className="btn btn-primary" disabled={!files.length} onClick={() => setChoosing("devices")}><Send />{t("chooseDevices", { n: files.length })}</button>
                </div>
              </>
            )}
            {page === "send" && choosing === "devices" && (
              <>
                <h1>{t("whoGetsIt")}</h1>
                <p className="hint">{files.map(f => baseName(f)).join(", ")}</p>
                <div className="tv-devices">
                  {devices.map((d, i) => {
                    const on = targets.includes(d.target);
                    return (
                      <motion.button key={d.target} data-first={i === 0 ? true : undefined} className={`tv-device ${on ? "selected" : ""}`} aria-pressed={on} onClick={() => setTargets(l => toggle(l, d.target))}
                        initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring, delay: i * 0.04 }}>
                        <Avatar id={d.id} name={d.name} size={84} />
                        <b className="ellipsis">{d.name}</b>
                        <small>{d.sub}</small>
                        {on && <span className="tile-check"><Check /></span>}
                      </motion.button>
                    );
                  })}
                  {!devices.length && <p className="hint">{t("lookingAroundSub")}</p>}
                </div>
                <div className="btn-row end">
                  <button className="btn btn-line" onClick={() => setChoosing("files")}><ArrowLeft />{t("back")}</button>
                  <button className="btn btn-primary" disabled={!targets.length} onClick={send}><Send />{t("send")}</button>
                </div>
              </>
            )}
            {page === "activity" && p.activity}
            {page === "settings" && p.settings}
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  );
}
