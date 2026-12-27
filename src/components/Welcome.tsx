// First start: language, your name (and picture), and the few switches that matter.
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Camera, Check } from "lucide-react";
import type { Settings } from "../lib/api";
import { LANG_NAMES, useT } from "../lib/i18n";
import { spring } from "../lib/motion";
import { useNativeStatus } from "../lib/native";
import { Avatar } from "./Avatar";
import { Modal } from "./Modal";
import { PicturePicker } from "./PicturePicker";
import { Toggle } from "./SettingParts";

interface Props {
  settings: Settings;
  isDesktop: boolean;
  tv: boolean;
  onLang: (l: keyof typeof LANG_NAMES) => void;
  onPicture: (data: string | null) => void;
  onDone: (s: Settings) => Promise<boolean>;
}

const STEPS = 3;

export function Welcome({ settings, isDesktop, tv, onLang, onPicture, onDone }: Props) {
  const { t, lang } = useT();
  const native = useNativeStatus();
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [name, setName] = useState(settings.device_name);
  const [picking, setPicking] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [background, setBackground] = useState(settings.minimize_to_tray);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (isDesktop) import("@tauri-apps/plugin-autostart").then(m => m.isEnabled()).then(setAutostart).catch(() => {});
  }, [isDesktop]);

  const go = (to: number) => { setDir(to > step ? 1 : -1); setStep(to); };
  const toggleAutostart = async (on: boolean) => {
    const m = await import("@tauri-apps/plugin-autostart");
    await (on ? m.enable() : m.disable()).catch(() => {});
    setAutostart(await m.isEnabled().catch(() => on));
  };
  const finish = async () => {
    setBusy(true);
    const ok = await onDone({ ...settings, device_name: name.trim(), minimize_to_tray: background, setup_done: true });
    if (!ok) setBusy(false);
  };
  const next = () => (step < STEPS - 1 ? go(step + 1) : finish());
  const ready = step !== 1 || !!name.trim();

  return (
    <>
      <Modal open label={t("welcomeTitle")}>
        <form className="welcome" onSubmit={e => { e.preventDefault(); if (ready && !busy) next(); }}>
          <div className="welcome-stage">
            <AnimatePresence mode="popLayout" initial={false} custom={dir}>
              <motion.div key={step} className="welcome-step" custom={dir} initial={{ opacity: 0, x: dir * 60 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: dir * -60 }} transition={spring}>
                {step === 0 && (
                  <>
                    <motion.img src="/icon.png" alt="" width={84} height={84} initial={{ scale: 0.4, rotate: -20 }} animate={{ scale: 1, rotate: 0 }} transition={spring} />
                    <h2>{t("welcomeTitle")}</h2>
                    <p>{t("welcomeSub")}</p>
                    <div className="welcome-langs" role="radiogroup" aria-label={t("language")}>
                      {(Object.keys(LANG_NAMES) as (keyof typeof LANG_NAMES)[]).map(l => (
                        <button type="button" key={l} role="radio" aria-checked={lang === l} onClick={() => onLang(l)}>{LANG_NAMES[l]}</button>
                      ))}
                    </div>
                  </>
                )}
                {step === 1 && (
                  <>
                    <h2>{t("yourName")}</h2>
                    <p>{t("yourNameSub")}</p>
                    <button type="button" className="welcome-picture" onClick={() => setPicking(true)} aria-label={t("yourPicture")}>
                      <Avatar id="me" name={name || "?"} picture={settings.avatar ?? null} size={104} />
                      <i><Camera /></i>
                    </button>
                    <input className="input welcome-name" autoFocus maxLength={40} enterKeyHint="next" aria-label={t("yourName")} value={name} onChange={e => setName(e.target.value)} />
                  </>
                )}
                {step === 2 && (
                  <>
                    <h2>{t("almostThere")}</h2>
                    <p>{t("almostThereSub")}</p>
                    <div className="group-box welcome-box">
                      {isDesktop && <Toggle title={t("autostart")} on={autostart} onChange={toggleAutostart} />}
                      <Toggle title={t(isDesktop ? "welcomeTray" : "background")} sub={t(isDesktop ? "welcomeTraySub" : "backgroundSub")} on={background} onChange={setBackground} />
                      {native && ([
                        ["localNetwork", "permLan", "permLanSub", () => window.GigaNative?.requestLocalNetwork?.()],
                        ["notifications", "permNotify", "permNotifySub", () => window.GigaNative?.requestNotifications?.()],
                        ["battery", "permBattery", "permBatterySub", () => window.GigaNative?.requestBattery?.()],
                        ...(tv ? [["storage", "permStorage", "permStorageSub", () => window.GigaNative?.requestStorage?.()] as const] : []),
                      ] as const).map(([k, title, sub, ask]) => (
                        <div className="setting" key={k}>
                          <span className="grow"><b>{t(title)}</b><small>{t(sub)}</small></span>
                          {native[k]
                            ? <motion.span className="welcome-ok" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={spring}><Check /></motion.span>
                            : <button type="button" className="btn btn-sm btn-line" onClick={ask}>{t("allow")}</button>}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
          <div className="welcome-foot">
            {step > 0 ? <button type="button" className="icon-btn" onClick={() => go(step - 1)} aria-label={t("back")}><ArrowLeft /></button> : <span />}
            <span className="welcome-dots" aria-label={`${step + 1} / ${STEPS}`}>
              {Array.from({ length: STEPS }, (_, i) => <motion.i key={i} animate={{ width: i === step ? 22 : 8, opacity: i === step ? 1 : 0.35 }} transition={spring} />)}
            </span>
            <button className="btn btn-primary" data-first disabled={!ready || busy}>{step < STEPS - 1 ? <>{t("next")}<ArrowRight /></> : <>{t("letsGo")}<Check /></>}</button>
          </div>
        </form>
      </Modal>
      <PicturePicker open={picking} title={t("yourPicture")} sub={t("yourPictureSub")} removable={!!settings.avatar}
        onClose={() => setPicking(false)} onSave={data => { onPicture(data); setPicking(false); }} />
    </>
  );
}
