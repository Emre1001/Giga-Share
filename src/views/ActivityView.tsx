import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, ArrowDownLeft, ArrowUpRight, Ban, Check, FolderOpen, Lock, LockOpen, Trash2, X } from "lucide-react";
import { api, dayKey, formatBytes, formatDay, formatEta, formatSpeed, formatTime, isToday, isYesterday, type Transfer } from "../lib/api";
import { useT } from "../lib/i18n";
import { item, spring, swap } from "../lib/motion";
import { isRunning, transfers, useActive, useHistory } from "../lib/transfers";
import { Sonar } from "../components/Sonar";

const CAP = 30;

export function ActivityView({ onError, isDesktop }: { onError: (e: string) => void; isDesktop: boolean }) {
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
          {active.map(x => <TransferCard key={x.id} t={x} onError={onError} isDesktop={isDesktop} />)}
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
                      <span className={`glyph ${ok ? (h.direction === "send" ? "out" : "in") : "bad"}`}>
                        {ok ? (h.direction === "send" ? <ArrowUpRight /> : <ArrowDownLeft />) : h.status === "failed" ? <AlertCircle /> : <Ban />}
                      </span>
                      <span className="grow">
                        <b className="ellipsis">{h.name}</b>
                        <small>{t(h.direction === "send" ? "toPeer" : "fromPeer", { name: h.peer })} · {ok ? formatBytes(h.total) : t(h.status === "rejected" ? "declined" : h.status === "cancelled" ? "cancelled" : "failed")} · {formatTime(h.at)}</small>
                      </span>
                      {ok && h.path && <button className="icon-btn" title={t(isDesktop ? "showInFolder" : "open")} aria-label={t(isDesktop ? "showInFolder" : "open")} onClick={() => api.reveal(h.path!).catch(e => onError(String(e)))}><FolderOpen /></button>}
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

function Spark({ samples }: { samples: number[] }) {
  if (samples.length < 2) return <svg className="spark" aria-hidden />;
  const max = Math.max(...samples, 1);
  const pts = samples.map((v, i) => `${(i / (samples.length - 1)) * 100},${40 - (v / max) * 36}`).join(" ");
  return (
    <svg className="spark" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden>
      <polygon points={`0,40 ${pts} 100,40`} />
      <polyline points={pts} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function TransferCard({ t: x, onError, isDesktop }: { t: Transfer; onError: (e: string) => void; isDesktop: boolean }) {
  const { t } = useT();
  const running = isRunning(x);
  const pct = x.status === "done" ? 100 : x.total ? Math.min(100, (x.bytes / x.total) * 100) : 0;
  const tone = x.status === "done" ? "done" : running ? x.status : "failed";
  const state =
    x.status === "waiting" ? t(x.direction === "send" ? "waitingAccept" : "connecting")
      : x.status === "reconnecting" ? t("reconnecting")
        : x.status === "active" ? `${formatSpeed(x.speed)} · ${t("left", { time: formatEta(x) })}`
          : x.status === "done" ? t("done")
            : x.status === "rejected" ? t("declinedByReceiver")
              : x.status === "cancelled" ? t("cancelled") : x.error ?? t("failed");
  const icon = x.status === "done" ? <Check /> : !running ? <AlertCircle /> : x.direction === "send" ? <ArrowUpRight /> : <ArrowDownLeft />;
  return (
    <motion.article layout className={`xfer ${tone}`} initial={{ opacity: 0, y: 20, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.18 } }} transition={spring}>
      <div className="xfer-top">
        <span className="glyph">
          <AnimatePresence mode="popLayout" initial={false}><motion.span key={tone === "done" || tone === "failed" ? tone : "run"} {...swap}>{icon}</motion.span></AnimatePresence>
        </span>
        <span className="grow">
          <b className="ellipsis">{x.name}</b>
          <small>{t(x.direction === "send" ? "toPeer" : "fromPeer", { name: x.peer })}{x.count > 1 ? ` · ${t("filesN", { n: x.count })}` : ""}</small>
        </span>
        <span className="pct">{running && x.status !== "waiting" ? <>{Math.floor(pct)}<small>%</small></> : null}</span>
        {running ? (
          <button className="icon-btn" title={t("cancel")} aria-label={t("cancel")} onClick={() => api.cancel(x.id)}><X /></button>
        ) : x.status === "done" && x.path ? (
          <motion.button className="btn btn-primary btn-sm" initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }} transition={spring}
            onClick={() => api.reveal(x.path!).catch(e => onError(String(e)))}><FolderOpen />{t(isDesktop ? "show" : "open")}</motion.button>
        ) : null}
      </div>
      {x.status === "active" && <Spark samples={x.samples} />}
      <div className={`bar ${x.status === "waiting" || x.status === "reconnecting" ? "indet" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(pct)}>
        <i style={{ transform: `scaleX(${pct / 100})` }} />
      </div>
      <div className="xfer-foot">
        <span className="xfer-state" role="status">{state}</span>
        <span className="tags">
          {running && x.total > 0 && <span>{formatBytes(x.bytes)} / {formatBytes(x.total)}</span>}
          {x.route && <span>{t(x.route === "direct" ? "routeDirect" : "routeRelay")}</span>}
          <span className={x.secure === false ? "warn" : ""}>{x.secure === false ? <LockOpen /> : <Lock />}{t(x.secure === false ? "notEncrypted" : "encrypted")}</span>
        </span>
      </div>
    </motion.article>
  );
}
