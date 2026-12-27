import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, ArrowDownLeft, ArrowUpRight, Ban, ExternalLink, Folder, FolderOpen, Lock, LockOpen, Trash2, X } from "lucide-react";
import { api, dayKey, formatBytes, formatDay, formatEta, formatSpeed, formatTime, isToday, isYesterday, type Transfer } from "../lib/api";
import { Fan, type Branch } from "../components/Fan";
import { useT } from "../lib/i18n";
import { item, leave, spring } from "../lib/motion";
import { isRunning, transfers, useActive, useHistory } from "../lib/transfers";
import { Roll } from "../components/Roll";
import { ArrowMark, SecureStream } from "../components/Seal";
import { Sonar } from "../components/Sonar";

const CAP = 30;

/** Transfers that were started together and go to more than one device become one card. */
function cards(active: Transfer[]) {
  const groups = new Map<string, Transfer[]>();
  for (const t of active) if (t.group) groups.set(t.group, [...(groups.get(t.group) ?? []), t]);
  const seen = new Set<string>();
  return active.flatMap<Transfer | Transfer[]>(t => {
    const g = t.group ? groups.get(t.group)! : null;
    if (!g || g.length < 2) return [t];
    if (seen.has(t.group!)) return [];
    seen.add(t.group!);
    return [[...g].sort((a, b) => a.peer.localeCompare(b.peer) || a.id.localeCompare(b.id))];
  });
}

interface Open { onError: (e: string) => void; isDesktop: boolean; onOpen: (path: string, folder: boolean) => void }

export function ActivityView({ onError, isDesktop, onOpen }: Open) {
  const { t } = useT();
  const active = useActive();
  const all = useHistory();
  const [limit, setLimit] = useState(CAP);
  // Just finished transfers are still shown as a card above.
  const past = all.filter(h => !active.some(a => a.id === h.id));
  const shown = past.slice(0, limit);
  return (
    <div className="page">
      <div className="block-head page-head">
        <h1>{t("activity")}</h1>
        <span className="grow" />
        <button className="btn btn-soft btn-sm" onClick={() => api.openDownloads().catch(e => onError(String(e)))}><FolderOpen />{t("downloads")}</button>
      </div>

      <section className="block" aria-label={t("transfers")}>
        <AnimatePresence mode="popLayout" initial={false}>
          {cards(active).map(x => Array.isArray(x)
            ? <GroupCard key={x[0].group} list={x} />
            : <TransferCard key={x.id} t={x} onError={onError} isDesktop={isDesktop} onOpen={onOpen} />)}
          {active.length === 0 && past.length === 0 && (
            <motion.div key="none" className="empty" {...item(0)}>
              <Sonar small><ArrowUpRight /></Sonar>
              <b>{t("nothingYet")}</b>
              <p>{t("nothingYetSub")}</p>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {past.length > 0 && (
        <section className="block" aria-labelledby="h-hist">
          <div className="block-head">
            <h2 id="h-hist">{t("history")}</h2>
            <span className="grow" />
            <button className="btn btn-quiet btn-sm" onClick={transfers.clearHistory}><Trash2 />{t("clear")}</button>
          </div>
          <div className="list">
            <AnimatePresence mode="popLayout">
              {shown.map((h, i) => {
                const newDay = i === 0 || dayKey(shown[i - 1].at) !== dayKey(h.at);
                const ok = h.status === "done";
                return (
                  <motion.div key={h.id} {...item(i)} layout="position">
                    {newDay && <div className="day-head">{isToday(h.at) ? t("today") : isYesterday(h.at) ? t("yesterday") : formatDay(h.at)}</div>}
                    <div className="row">
                      {ok && h.path && <button className="row-open" aria-label={`${t("open")}: ${h.name}`} onClick={() => onOpen(h.path!, !!h.folder)} />}
                      <span className={`glyph ${ok ? (h.direction === "send" ? "out" : "in") : "bad"}`}>
                        {ok ? (h.direction === "send" ? <ArrowUpRight /> : <ArrowDownLeft />) : h.status === "failed" ? <AlertCircle /> : <Ban />}
                      </span>
                      <span className="grow">
                        <b className="named">{h.folder && <Folder />}<span className="ellipsis">{h.name}</span></b>
                        <small>{t(h.direction === "send" ? "toPeer" : "fromPeer", { name: h.peer })} · {h.count > 1 || h.folder ? `${t(h.count ? "filesN" : "emptyFolder", { n: h.count })} · ` : ""}{ok ? formatBytes(h.total) : t(h.status === "rejected" ? "declined" : h.status === "cancelled" ? "cancelled" : "failed")} · {formatTime(h.at)}</small>
                      </span>
                      {ok && h.path && isDesktop && <button className="icon-btn" title={t("showInFolder")} aria-label={t("showInFolder")} onClick={() => api.reveal(h.path!).catch(e => onError(String(e)))}><FolderOpen /></button>}
                      {ok && h.path && !isDesktop && <button className="icon-btn accent" title={t("open")} aria-label={t("open")} onClick={() => onOpen(h.path!, !!h.folder)}><ExternalLink /></button>}
                      <button className="icon-btn" title={t("removeEntry")} aria-label={t("removeItem", { name: h.name })} onClick={() => transfers.forget(h.id)}><X /></button>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
          {past.length > limit && <button className="btn btn-line" onClick={() => setLimit(n => n + 70)}>{t("showMore")}</button>}
        </section>
      )}
    </div>
  );
}

function GroupCard({ list }: { list: Transfer[] }) {
  const { t } = useT();
  const running = list.filter(isRunning);
  const done = list.filter(x => x.status === "done").length;
  const total = list.reduce((n, x) => n + x.total, 0);
  const bytes = list.reduce((n, x) => n + (x.status === "done" ? x.total : x.bytes), 0);
  const speed = running.reduce((n, x) => n + x.speed, 0);
  const pct = total ? Math.min(100, (bytes / total) * 100) : 0;
  const same = list.every(x => x.name === list[0].name);
  const all = done === list.length;
  const tone = all ? "done" : running.length ? (speed > 0 ? "active" : "waiting") : "failed";
  const eta = speed > 0 ? formatEta({ ...list[0], total, bytes, speed }) : "–";
  const branches: Branch[] = list.map(x => ({
    key: x.id, name: x.peer, sub: same ? undefined : x.name,
    pct: x.status === "done" ? 100 : x.total ? (x.bytes / x.total) * 100 : 0,
    state: x.status === "done" ? "done" : x.status === "active" ? "run" : isRunning(x) ? "wait" : "failed",
  }));
  return (
    <motion.article layout className={`xfer ${tone}`} initial={{ opacity: 0, y: 20, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.18 } }} transition={spring}>
      <div className="xfer-top">
        <span className="glyph"><ArrowMark direction="send" state={all ? "done" : running.length ? "run" : "failed"} /></span>
        <span className="grow">
          <b className="named">{same && list[0].folder && <Folder />}<span className="ellipsis">{same ? list[0].name : t("differentFiles")}</span></b>
          <small>{t("toDevices", { n: list.length })}</small>
        </span>
        <span className="pct">{running.length && speed > 0 ? <><Roll value={Math.floor(pct)} /><small>%</small></> : null}</span>
        {running.length > 0 && <button className="icon-btn" title={t("cancelAll")} aria-label={t("cancelAll")} onClick={() => running.forEach(x => api.cancel(x.id))}><X /></button>}
      </div>
      <Fan branches={branches} moving={speed > 0} state={all ? "done" : speed > 0 ? "closed" : "open"} />
      <div className={`bar ${running.length && speed <= 0 ? "indet" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(pct)}>
        <i style={{ transform: `scaleX(${pct / 100})` }} />
      </div>
      <div className="xfer-foot">
        <span className="xfer-state" role="status">
          {all ? t("done") : !running.length ? t("doneOf", { a: done, b: list.length }) : speed > 0 ? `${formatSpeed(speed)} · ${t("left", { time: eta })}` : t("waitingAccept")}
        </span>
        <span className="tags">
          {running.length > 0 && <span>{t("doneOf", { a: done, b: list.length })}</span>}
          <span>{formatBytes(total)}</span>
          <span><Lock />{t("encrypted")}</span>
        </span>
      </div>
    </motion.article>
  );
}

function TransferCard({ t: x, onError, isDesktop, onOpen }: Open & { t: Transfer }) {
  const { t } = useT();
  const running = isRunning(x);
  // Inside a folder its own name says nothing new.
  const file = x.folder ? x.file?.slice(x.file.indexOf("/") + 1) : x.file;
  const pct = x.status === "done" ? 100 : x.total ? Math.min(100, (x.bytes / x.total) * 100) : 0;
  const tone = x.status === "done" ? "done" : running ? x.status : "failed";
  const state =
    x.status === "waiting" ? t(x.direction === "send" ? "waitingAccept" : "connecting")
      : x.status === "reconnecting" ? t("reconnecting")
        : x.status === "active" ? `${formatSpeed(x.speed)} · ${t("left", { time: formatEta(x) })}`
          : x.status === "done" ? t("done")
            : x.status === "rejected" ? t("declinedByReceiver")
              : x.status === "cancelled" ? t("cancelled") : x.error ?? t("failed");
  return (
    <motion.article layout className={`xfer ${tone}`} initial={{ opacity: 0, y: 20, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.18 } }} transition={spring}>
      <div className="xfer-top">
        <span className="glyph">
          <ArrowMark direction={x.direction} state={tone === "done" || tone === "failed" ? tone : "run"} />
        </span>
        <span className="grow">
          <b className="named">{x.folder && <Folder />}<span className="ellipsis">{x.name}</span></b>
          <small>{t(x.direction === "send" ? "toPeer" : "fromPeer", { name: x.peer })}{x.count > 1 || (x.folder && x.count) ? ` · ${t("filesN", { n: x.count })}` : ""}</small>
        </span>
        <span className="pct">{running && x.status !== "waiting" ? <><Roll value={Math.floor(pct)} /><small>%</small></> : null}</span>
        {running ? (
          <button className="icon-btn" title={t("cancel")} aria-label={t("cancel")} onClick={() => api.cancel(x.id)}><X /></button>
        ) : x.status === "done" && x.path ? (
          <motion.span className="xfer-done-btns" initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }} transition={spring}>
            {isDesktop && <button className="icon-btn" title={t("showInFolder")} aria-label={t("showInFolder")} onClick={() => api.reveal(x.path!).catch(e => onError(String(e)))}><FolderOpen /></button>}
            <button className="btn btn-primary btn-sm" onClick={() => onOpen(x.path!, !!x.folder)}><ExternalLink />{t("open")}</button>
          </motion.span>
        ) : null}
      </div>
      {(running || x.status === "done") && ((x.sources ?? 0) > 1 ? (
        // Several devices are sending us parts: their lines come together at the lock.
        <Fan merge moving={x.status === "active"} state={x.status === "done" ? "done" : "closed"}
          branches={Array.from({ length: x.sources! }, (_, i) => ({ key: `${x.id}-${i}`, name: "", pct, state: x.status === "done" ? "done" as const : "run" as const }))} />
      ) : (
        <div className="lane">
          <SecureStream direction={x.direction} secure={x.secure !== false} moving={x.status === "active"}
            state={x.status === "done" ? "done" : x.status === "active" ? "closed" : "open"} />
        </div>
      ))}
      {(x.status === "active" || x.status === "reconnecting") && x.count > 1 && !!x.index && (
        <p className="xfer-file"><b>{t("fileOf", { i: x.index, n: x.count })}</b><span className="ellipsis" title={file}>{file}</span></p>
      )}
      <div className={`bar ${x.status === "waiting" || x.status === "reconnecting" ? "indet" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(pct)}>
        <i style={{ transform: `scaleX(${pct / 100})` }} />
      </div>
      <div className="xfer-foot">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span key={x.status} className="xfer-state" role="status" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8, transition: leave }} transition={spring}>{state}</motion.span>
        </AnimatePresence>
        <span className="tags">
          {running && x.total > 0 && <span>{formatBytes(x.bytes)} / {formatBytes(x.total)}</span>}
          {(x.sources ?? 0) > 1 && <span>{t("fromSources", { n: x.sources! })}</span>}
          {x.route && <span>{t(x.route === "direct" ? "routeDirect" : "routeRelay")}</span>}
          <span className={x.secure === false ? "warn" : ""}>{x.secure === false ? <LockOpen /> : <Lock />}{t(x.secure === false ? "notEncrypted" : "encrypted")}</span>
        </span>
      </div>
    </motion.article>
  );
}
