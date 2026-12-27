import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronDown, Maximize2, Mic, MicOff, MonitorUp, Phone, PhoneOff, Radio, Signal, SwitchCamera, Video, VideoOff, Lock,
} from "lucide-react";
import { register, unregister } from "@tauri-apps/plugin-global-shortcut";
import type { CallInfo } from "../lib/api";
import { audioSettings } from "../lib/audio";
import { useBackClose } from "../lib/back";
import { calls, useCall, type CallState } from "../lib/call";
import { useT, type Key } from "../lib/i18n";
import { spring, softSpring, swap } from "../lib/motion";
import { duration } from "../lib/preview";
import { Avatar } from "./Avatar";

const phone = () => /android|iphone|ipad/i.test(navigator.userAgent);

function useSeconds(since: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!since) return;
    const x = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(x);
  }, [since]);
  return since ? Date.now() - since : 0;
}

function Stream({ stream, muted, mirrored, className }: { stream?: MediaStream; muted?: boolean; mirrored?: boolean; className: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream ?? null;
    const speaker = audioSettings().speaker;
    const sink = el as HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> };
    if (!muted && speaker) sink.setSinkId?.(speaker).catch(() => {});
    el.play().catch(() => {});
  }, [stream]);
  return <video ref={ref} className={`${className} ${mirrored ? "mirrored" : ""}`} autoPlay playsInline muted={muted} />;
}

/** The ring around the own picture follows the voice. */
function Speaking({ children }: { children: React.ReactNode }) {
  const ring = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0, smooth = 0;
    const step = () => {
      smooth += (calls.level() - smooth) * 0.25;
      ring.current?.style.setProperty("--level", String(smooth));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <span className="speaking" ref={ring}>{children}</span>;
}

function statusKey(c: CallState): Key | null {
  if (c.phase === "calling") return "callConnecting";
  if (c.phase === "ringing") return "callRinging";
  if (c.phase === "connecting") return "callConnecting";
  if (c.phase === "ended") return ({ declined: "callDeclined", busy: "callBusy", unreachable: "callUnreachable", failed: "callFailed", nomic: "micDenied", ended: "callEnded" } as const)[c.reason ?? "ended"];
  if (c.unsteady) return "callUnsteady";
  return null;
}

/** Push to talk by key: in the window, and on a computer everywhere while the call runs. */
function usePushToTalk(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const key = audioSettings().pttKey;
    const down = (e: KeyboardEvent) => { if (e.code === key) { e.preventDefault(); calls.setTalking(true); } };
    const up = (e: KeyboardEvent) => { if (e.code === key) calls.setTalking(false); };
    const release = () => calls.setTalking(false);
    addEventListener("keydown", down);
    addEventListener("keyup", up);
    addEventListener("blur", release);
    // Only keys that are safe to take from other programs are registered for the whole system.
    const global = !phone() && /^(F\d{1,2}|ControlRight|AltRight|Pause|ScrollLock|Insert)$/.test(key) && !/^(Control|Alt)/.test(key);
    if (global) register(key, e => calls.setTalking(e.state === "Pressed")).catch(() => {});
    return () => {
      removeEventListener("keydown", down);
      removeEventListener("keyup", up);
      removeEventListener("blur", release);
      if (global) unregister(key).catch(() => {});
    };
  }, [on]);
}

export function CallScreen({ onError, initial }: { onError: (e: unknown) => void; initial?: CallInfo | null }) {
  const c = useCall();
  useEffect(() => calls.init(onError, initial), []);
  usePushToTalk(c.ptt && c.phase === "active");
  const open = c.phase !== "idle";
  return createPortal(
    <AnimatePresence>
      {open && (c.phase === "incoming" ? <Incoming key="in" c={c} /> : c.minimized ? <Pill key="pill" c={c} /> : <Stage key="stage" c={c} />)}
    </AnimatePresence>,
    document.body,
  );
}

function Incoming({ c }: { c: CallState }) {
  const { t } = useT();
  const root = useRef<HTMLDivElement>(null);
  useBackClose(true, undefined, root);
  return (
    <motion.div ref={root} className="call-back" role="alertdialog" aria-label={t(c.video ? "incomingVideo" : "incomingCall")} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div className="ring-card" initial={{ y: 60, scale: 0.9 }} animate={{ y: 0, scale: 1 }} exit={{ y: 40, scale: 0.92 }} transition={spring}>
        <span className="ringing"><i /><i /><Avatar id={c.peer} name={c.name} size={112} /></span>
        <h2>{c.name}</h2>
        <p>{t(c.video ? "incomingVideo" : "incomingCall")}</p>
        <div className="call-answers">
          <button className="call-btn red" onClick={() => calls.end()} aria-label={t("decline")}><PhoneOff /></button>
          {c.video && <button className="call-btn" onClick={() => calls.accept(false)} aria-label={t("audioOnly")} title={t("audioOnly")}><Phone /></button>}
          <motion.button className="call-btn green" autoFocus onClick={() => calls.accept(c.video)} aria-label={t("accept")} animate={{ rotate: [0, -12, 12, -8, 8, 0] }} transition={{ duration: 0.9, repeat: Infinity, repeatDelay: 1.1 }}>
            {c.video ? <Video /> : <Phone />}
          </motion.button>
        </div>
      </motion.div>
    </motion.div>
  );
}

function Stage({ c }: { c: CallState }) {
  const { t } = useT();
  const root = useRef<HTMLDivElement>(null);
  useBackClose(true, () => calls.minimize(true), root);
  const ms = useSeconds(c.since);
  const theirs = c.remoteCamera && !!c.remote?.getVideoTracks().length;
  const status = statusKey(c);
  const running = c.phase === "active" || c.phase === "connecting";
  return (
    <motion.div ref={root} className={`call ${theirs ? "with-video" : ""}`} role="dialog" aria-label={c.name}
      initial={{ opacity: 0, scale: 1.06 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.94 }} transition={softSpring}>
      {/* The sound comes from here even when no picture does. */}
      <Stream stream={c.remote} className={theirs ? "call-video" : "call-sound"} />
      <header className="call-head">
        <button className="icon-btn" onClick={() => calls.minimize(true)} aria-label={t("minimize")} title={t("minimize")}><ChevronDown /></button>
        <span className="call-secure"><Lock />{t("chatEncrypted")}</span>
      </header>

      <div className="call-who">
        {!theirs && (
          <motion.span initial={{ scale: 0.5, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={spring}>
            <Speaking><Avatar id={c.peer} name={c.name} size={132} /></Speaking>
          </motion.span>
        )}
        <h2>{c.name}</h2>
        <p aria-live="polite">
          {status ? t(status) : duration(ms)}
          {c.unsteady && <Signal className="weak" />}
        </p>
        <AnimatePresence>
          {c.remoteMuted && <motion.span className="call-chip" {...swap}><MicOff />{t("theyMuted")}</motion.span>}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {c.local && (
          <motion.div className="call-self" drag dragMomentum={false} dragConstraints={root} {...swap}>
            <Stream stream={c.local} muted mirrored={!c.sharing} className="call-own" />
          </motion.div>
        )}
      </AnimatePresence>

      {c.ptt && running && (
        <button className={`ptt ${c.talking ? "on" : ""}`} aria-pressed={c.talking}
          onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); calls.setTalking(true); }}
          onPointerUp={() => calls.setTalking(false)} onPointerCancel={() => calls.setTalking(false)} onContextMenu={e => e.preventDefault()}>
          <Radio /><span>{t(c.talking ? "talking" : "holdToTalk")}</span>
          {!phone() && <kbd>{audioSettings().pttKey}</kbd>}
        </button>
      )}

      {c.phase !== "ended" && (
        <motion.div className="call-bar" initial={{ y: 80 }} animate={{ y: 0 }} transition={spring}>
          <Control on={c.muted} label={t(c.muted ? "unmute" : "mute")} onClick={calls.toggleMute}>{c.muted ? <MicOff /> : <Mic />}</Control>
          <Control on={c.camera} label={t(c.camera ? "cameraOff" : "cameraOn")} onClick={calls.toggleCamera}>{c.camera ? <Video /> : <VideoOff />}</Control>
          {c.camera && phone() && <Control label={t("flipCamera")} onClick={calls.flipCamera}><SwitchCamera /></Control>}
          {!phone() && !!navigator.mediaDevices?.getDisplayMedia && <Control on={c.sharing} label={t("shareScreen")} onClick={calls.toggleShare}><MonitorUp /></Control>}
          <button className="call-btn red" onClick={() => calls.end()} aria-label={t("hangUp")} title={t("hangUp")}><PhoneOff /></button>
        </motion.div>
      )}
    </motion.div>
  );
}

function Control({ on, label, onClick, children }: { on?: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button className={`call-btn ${on ? "on" : ""}`} aria-pressed={on} aria-label={label} title={label} onClick={onClick}>
      <AnimatePresence mode="popLayout" initial={false}><motion.span key={label} className="ic-swap" {...swap}>{children}</motion.span></AnimatePresence>
    </button>
  );
}

function Pill({ c }: { c: CallState }) {
  const { t } = useT();
  const ms = useSeconds(c.since);
  const status = statusKey(c);
  return (
    <motion.div className="call-pill" initial={{ y: -70, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -70, opacity: 0 }} transition={spring}>
      {c.remote && <Stream stream={c.remote} className="call-sound" />}
      <button className="call-pill-main" onClick={() => calls.minimize(false)} aria-label={t("backToCall")}>
        <Speaking><Avatar id={c.peer} name={c.name} size={30} /></Speaking>
        <b className="ellipsis">{c.name}</b>
        <time>{status ? t(status) : duration(ms)}</time>
        <Maximize2 />
      </button>
      <button className="call-btn red small" onClick={() => calls.end()} aria-label={t("hangUp")}><PhoneOff /></button>
    </motion.div>
  );
}
