import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Mic, Square } from "lucide-react";
import { audioSettings, openMic, saveAudioSettings, type AudioSettings, type Mic as Microphone, type Noise } from "../lib/audio";
import { useT } from "../lib/i18n";
import { swap } from "../lib/motion";
import { Group, Toggle } from "./SettingParts";
import { Segmented } from "./Segmented";

const computer = () => !/android|iphone|ipad/i.test(navigator.userAgent);

/** Speak and watch the bar: what others will hear, with the filters as set. */
function MicTest({ settings }: { settings: AudioSettings }) {
  const { t } = useT();
  const [on, setOn] = useState(false);
  const [hear, setHear] = useState(false);
  const bar = useRef<HTMLSpanElement>(null);
  const out = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (!on) return;
    let mic: Microphone | null = null, frame = 0, gone = false, smooth = 0;
    openMic(settings).then(m => {
      if (gone) return m.close();
      mic = m;
      if (out.current) out.current.srcObject = m.stream;
      const step = () => {
        smooth += (m.level() - smooth) * 0.3;
        if (bar.current) bar.current.style.transform = `scaleX(${Math.min(1, smooth * 2.4)})`;
        frame = requestAnimationFrame(step);
      };
      step();
    }).catch(() => setOn(false));
    return () => { gone = true; cancelAnimationFrame(frame); mic?.close(); };
  }, [on, settings.noise, settings.echo, settings.gain, settings.enhance, settings.volume, settings.mic]);
  return (
    <div className="setting mic-test">
      <button type="button" className={`icon-btn ${on ? "accent" : ""}`} aria-pressed={on} aria-label={t("micTest")} title={t("micTest")} onClick={() => setOn(x => !x)}>
        <AnimatePresence mode="popLayout" initial={false}><motion.span key={String(on)} className="ic-swap" {...swap}>{on ? <Square /> : <Mic />}</motion.span></AnimatePresence>
      </button>
      <span className="grow">
        <b>{t("micTest")}</b>
        <span className="meter"><span ref={bar} /></span>
      </span>
      {on && <button type="button" className={`btn btn-sm ${hear ? "btn-primary" : "btn-line"}`} aria-pressed={hear} onClick={() => setHear(h => !h)}>{t("hearMyself")}</button>}
      {on && <audio ref={out} autoPlay muted={!hear} />}
    </div>
  );
}

export function CallSettings({ i }: { i: number }) {
  const { t } = useT();
  const [s, set] = useState(audioSettings);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [capturing, setCapturing] = useState(false);
  const save = (change: Partial<AudioSettings>) => set(saveAudioSettings(change));
  useEffect(() => {
    const read = () => navigator.mediaDevices?.enumerateDevices().then(setDevices).catch(() => {});
    read();
    navigator.mediaDevices?.addEventListener("devicechange", read);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", read);
  }, []);
  // The next key pressed becomes the talk key.
  useEffect(() => {
    if (!capturing) return;
    const key = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code !== "Escape") save({ pttKey: e.code });
      setCapturing(false);
    };
    addEventListener("keydown", key, true);
    return () => removeEventListener("keydown", key, true);
  }, [capturing]);

  const choice = (kind: MediaDeviceKind, value: string, field: "mic" | "speaker" | "camera", label: string) => {
    // Without permission the system hides names; then there is nothing to choose.
    const list = devices.filter(d => d.kind === kind && d.deviceId && d.label);
    if (list.length < 2) return null;
    return (
      <label className="setting">
        <span className="grow"><b>{label}</b></span>
        <select className="input select" value={value} onChange={e => save({ [field]: e.target.value })}>
          <option value="">{t("systemDefault")}</option>
          {list.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
        </select>
      </label>
    );
  };

  return (
    <Group title={t("callsAndSound")} i={i}>
      <div className="setting column">
        <span className="grow"><b>{t("noiseFilter")}</b><small>{t(({ off: "noiseOffSub", standard: "noiseStandardSub", strong: "noiseStrongSub", voice: "noiseVoiceSub" } as const)[s.noise])}</small></span>
        <Segmented<Noise> label={t("noiseFilter")} value={s.noise} onChange={noise => save({ noise })}
          options={[{ value: "off", label: t("noiseOff") }, { value: "standard", label: t("noiseStandard") }, { value: "strong", label: t("noiseStrong") }, { value: "voice", label: t("noiseVoice") }]} />
      </div>
      <Toggle title={t("enhanceVoice")} sub={t("enhanceVoiceSub")} on={s.enhance} onChange={enhance => save({ enhance })} />
      <Toggle title={t("echoCancel")} sub={t("echoCancelSub")} on={s.echo} onChange={echo => save({ echo })} />
      <Toggle title={t("autoGain")} sub={t("autoGainSub")} on={s.gain} onChange={gain => save({ gain })} />
      <label className="setting">
        <span className="grow"><b>{t("micVolume")}</b><small>{Math.round(s.volume * 100)} %</small></span>
        <input type="range" className="range" min={0.5} max={2} step={0.05} value={s.volume} onChange={e => save({ volume: Number(e.target.value) })} />
      </label>
      <Toggle title={t("pushToTalk")} sub={t(computer() ? "pushToTalkSub" : "pushToTalkPhoneSub")} on={s.ptt} onChange={ptt => save({ ptt })} />
      <AnimatePresence initial={false}>
        {s.ptt && computer() && (
          <motion.div className="setting" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
            <span className="grow"><b>{t("talkKey")}</b><small>{t("talkKeySub")}</small></span>
            <button type="button" className={`btn btn-sm ${capturing ? "btn-primary" : "btn-line"}`} onClick={() => setCapturing(true)}>{capturing ? t("pressKey") : s.pttKey}</button>
          </motion.div>
        )}
      </AnimatePresence>
      <Toggle title={t("ringtone")} on={s.ringtone} onChange={ringtone => save({ ringtone })} />
      {choice("audioinput", s.mic, "mic", t("microphone"))}
      {choice("audiooutput", s.speaker, "speaker", t("speaker"))}
      {choice("videoinput", s.camera, "camera", t("camera"))}
      <MicTest settings={s} />
    </Group>
  );
}
