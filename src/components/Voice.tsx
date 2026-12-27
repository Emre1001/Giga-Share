import { useEffect, useRef, useState, type PointerEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUp, Pause, Play, Trash2 } from "lucide-react";
import type { Media, NewMedia } from "../lib/api";
import { openMic } from "../lib/audio";
import { useT } from "../lib/i18n";
import { toBase64, useMedia } from "../lib/media";
import { spring, swap } from "../lib/motion";

const BARS = 40;
const MAX_MS = 10 * 60_000;
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** Squeezes the loudness samples into the bars of the waveform (0–100). */
function bars(samples: number[]): number[] {
  if (!samples.length) return [];
  const loudest = Math.max(...samples, 1);
  return Array.from({ length: Math.min(BARS, samples.length) }, (_, i) => {
    const n = Math.min(BARS, samples.length);
    const part = samples.slice(Math.floor((i * samples.length) / n), Math.max(Math.floor(((i + 1) * samples.length) / n), Math.floor((i * samples.length) / n) + 1));
    return Math.round((100 * Math.max(...part)) / loudest);
  });
}

interface Recording { stop: (keep: boolean) => Promise<NewMedia | null> }

async function record(onLevel: (l: number) => void): Promise<Recording> {
  const mic = await openMic();
  const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find(t => MediaRecorder.isTypeSupported(t)) ?? "";
  const recorder = new MediaRecorder(mic.stream, type ? { mimeType: type, audioBitsPerSecond: 40_000 } : undefined);
  const chunks: Blob[] = [];
  const samples: number[] = [];
  const started = performance.now();
  recorder.ondataavailable = e => e.data.size && chunks.push(e.data);
  const meter = setInterval(() => { const l = mic.level(); samples.push(l); onLevel(l); }, 90);
  recorder.start(250);
  return {
    stop: keep => new Promise(resolve => {
      clearInterval(meter);
      const ms = Math.round(performance.now() - started);
      recorder.onstop = async () => {
        mic.close();
        if (!keep || ms < 600) return resolve(null);
        const mime = (recorder.mimeType || type || "audio/webm").split(";")[0];
        resolve({ data: await toBase64(new Blob(chunks, { type: mime })), mime, ms, peaks: bars(samples) });
      };
      recorder.stop();
    }),
  };
}

/** Takes the place of the message field while a voice message is recorded. */
export function RecordBar({ onDone, onError }: { onDone: (m: NewMedia | null) => void; onError: () => void }) {
  const { t } = useT();
  const rec = useRef<Promise<Recording> | null>(null);
  const [levels, setLevels] = useState<number[]>([]);
  const [ms, setMs] = useState(0);
  const done = useRef(false);

  const finish = async (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const r = await rec.current?.catch(() => null);
    onDone(r ? await r.stop(keep) : null);
  };
  useEffect(() => {
    done.current = false;
    rec.current = record(l => setLevels(x => [...x.slice(-BARS + 1), l]));
    rec.current.catch(() => { if (!done.current) { done.current = true; onError(); } });
    const started = Date.now();
    const timer = setInterval(() => {
      setMs(Date.now() - started);
      if (Date.now() - started > MAX_MS) finish(true);
    }, 200);
    return () => {
      clearInterval(timer);
      // Leaving the conversation throws the recording away.
      if (!done.current) { done.current = true; rec.current?.then(r => r.stop(false)).catch(() => {}); }
    };
  }, []);

  return (
    <motion.div className="record-bar" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 24 }} transition={spring}>
      <button type="button" className="icon-btn" aria-label={t("discard")} title={t("discard")} onClick={() => finish(false)}><Trash2 /></button>
      <i className="rec-dot" aria-hidden />
      <time>{clock(ms)}</time>
      <span className="rec-wave" aria-label={t("recording")} role="img">
        {levels.map((l, i) => <motion.i key={i + Math.max(0, Math.floor(ms / 90) - BARS)} initial={{ scaleY: 0.1 }} animate={{ scaleY: Math.max(0.12, Math.min(1, l * 2.6)) }} transition={spring} />)}
      </span>
      <motion.button type="button" className="send-btn" aria-label={t("send")} onClick={() => finish(true)} initial={{ scale: 0.6, rotate: -45 }} animate={{ scale: 1, rotate: 0 }} transition={spring} whileTap={{ scale: 0.9 }}><ArrowUp /></motion.button>
    </motion.div>
  );
}

// One recording plays at a time.
let playing: HTMLAudioElement | null = null;

export function VoicePlayer({ media }: { media: Media }) {
  const { t } = useT();
  const url = useMedia(media.hash, media.mime);
  const audio = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const [rate, setRate] = useState(1);
  const total = Math.max(media.ms, 1);
  const peaks = media.peaks.length ? media.peaks : Array<number>(BARS).fill(30);

  useEffect(() => {
    if (!on) return;
    let frame = 0;
    const step = () => { setAt((audio.current?.currentTime ?? 0) * 1000); frame = requestAnimationFrame(step); };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [on]);

  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (!a.paused) return a.pause();
    if (playing && playing !== a) playing.pause();
    playing = a;
    a.playbackRate = rate;
    a.play().catch(() => setOn(false));
  };
  const seek = (e: PointerEvent<HTMLSpanElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    if (audio.current) audio.current.currentTime = (share * total) / 1000;
    setAt(share * total);
  };
  const faster = () => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(next);
    if (audio.current) audio.current.playbackRate = next;
  };

  return (
    <div className="voice">
      {url && <audio ref={audio} src={url} preload="auto" onPlay={() => setOn(true)} onPause={() => setOn(false)} onEnded={() => { setOn(false); setAt(0); }} />}
      <button type="button" className="voice-play" disabled={!url} aria-label={t(on ? "pause" : "play")} onClick={toggle}>
        <AnimatePresence mode="popLayout" initial={false}><motion.span key={String(on)} {...swap}>{on ? <Pause /> : <Play />}</motion.span></AnimatePresence>
      </button>
      <span className="voice-wave" onPointerDown={e => { e.stopPropagation(); seek(e); }} role="slider" aria-label={t("voiceMessage")} aria-valuemin={0} aria-valuemax={Math.round(total / 1000)} aria-valuenow={Math.round(at / 1000)}>
        {peaks.map((h, i) => <i key={i} className={at / total > i / peaks.length ? "played" : ""} style={{ height: `${Math.max(12, h)}%` }} />)}
      </span>
      <span className="voice-side">
        <time>{clock(on || at ? at : total)}</time>
        <button type="button" className="voice-rate" onClick={faster} aria-label={t("speed")}>{rate}×</button>
      </span>
    </div>
  );
}
