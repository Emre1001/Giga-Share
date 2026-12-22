import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { X, FolderOpen, Sun, Monitor, Moon, ChevronRight, Check, RefreshCw, ArrowLeft } from "lucide-react";
import type { Settings } from "../lib/api";
import { useT, LANG_NAMES, type LangSetting } from "../lib/i18n";
import type { Theme } from "../lib/theme";
import { useBackClose } from "../lib/back";
import { DialogHead, Modal } from "./Modal";
import { DrawnCheck } from "./Seal";
import { Segmented } from "./Segmented";
import { useNativeStatus } from "../lib/native";
import { easeIn, item, setMotion, softSpring, swap, useCompact, useMotionOn, useSystemReduced } from "../lib/motion";
import { K_AUTO, autoCheckEnabled, type CheckResult } from "../lib/update";

interface Props {
  open: boolean;
  settings: Settings;
  isDesktop: boolean;
  version: string;
  onClose: () => void;
  onSave: (s: Settings) => Promise<boolean>;
  langSetting: LangSetting;
  onLang: (l: LangSetting) => void;
  theme: Theme;
  onTheme: (t: Theme, el: Element) => void;
  onCheckUpdate: () => Promise<CheckResult>;
  onHosts: () => void;
}

/** The whole row switches, not only the small knob. */
function Toggle({ title, sub, on, onChange }: { title: string; sub?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className="setting" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span className="grow"><b>{title}</b>{sub && <small>{sub}</small>}</span>
      <span className="switch" aria-hidden />
    </button>
  );
}

function Group({ title, i, children }: { title: string; i: number; children: ReactNode }) {
  return (
    <motion.section className="group" {...item(i)}>
      <h4>{title}</h4>
      <div className="group-box">{children}</div>
    </motion.section>
  );
}

export function SettingsSheet({ open, settings, isDesktop, version, onClose, onSave, langSetting, onLang, theme, onTheme, onCheckUpdate, onHosts }: Props) {
  const { t } = useT();
  const compact = useCompact();
  const native = useNativeStatus();
  const motionOn = useMotionOn(), systemReduced = useSystemReduced();
  const backdrop = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null);
  useBackClose(open, onClose, backdrop, panel);
  const [draft, setDraft] = useState(settings);
  const [autostart, setAutostart] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [autoUpdate, setAutoUpdate] = useState(autoCheckEnabled);
  const [updState, setUpdState] = useState<"idle" | "checking" | CheckResult>("idle");

  const checkNow = async () => {
    setUpdState("checking");
    setUpdState(await onCheckUpdate());
  };
  const toggleAutoUpdate = (v: boolean) => {
    setAutoUpdate(v);
    try { localStorage.setItem(K_AUTO, v ? "1" : "0"); } catch { /* storage unavailable */ }
  };

  useEffect(() => { if (open) setDraft(settings); }, [open, settings]);
  useEffect(() => {
    if (!open || !isDesktop) return;
    import("@tauri-apps/plugin-autostart").then(m => m.isEnabled()).then(setAutostart).catch(() => {});
  }, [open, isDesktop]);

  // Toggles save immediately; text fields save on blur.
  const save = (patch: Partial<Settings>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onSave(next).then(ok => { if (!ok) setDraft(settings); });
  };

  const toggleAutostart = async (v: boolean) => {
    const m = await import("@tauri-apps/plugin-autostart");
    await (v ? m.enable() : m.disable()).catch(() => {});
    setAutostart(await m.isEnabled().catch(() => v));
  };

  const pickFolder = async () => {
    const dir = await openDialog({ directory: true, defaultPath: draft.download_path });
    if (typeof dir === "string") save({ download_path: dir });
  };

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft({ ...draft, [k]: v });
  const commit = (k: keyof Settings) => () => { if (draft[k] !== settings[k]) save({}); };
  useEffect(() => {
    if (!open || langOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, langOpen, onClose]);

  return (
    <>
    <AnimatePresence>
      {open && (
        <>
          <motion.div ref={backdrop} className="overlay sheet-backdrop" onClick={onClose}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <motion.aside ref={panel} className="sheet" role="dialog" aria-modal aria-label={t("settings")}
            initial={{ x: "104%" }} animate={{ x: 0 }} exit={{ x: "104%", transition: { duration: 0.22, ease: easeIn } }} transition={softSpring}>
            <div className="sheet-head">
              <button className="icon-btn" aria-label={t(compact ? "back" : "close")} onClick={onClose}>{compact ? <ArrowLeft /> : <X />}</button>
              <h3>{t("settings")}</h3>
            </div>
            <div className="sheet-body">
              <Group title={t("appearance")} i={0}>
                <div className="setting stack-set">
                  <b>{t("theme")}</b>
                  <Segmented label={t("theme")} value={theme} onChange={onTheme} options={[
                    { value: "light", label: t("themeLight"), icon: <Sun /> },
                    { value: "system", label: t("themeSystem"), icon: <Monitor /> },
                    { value: "dark", label: t("themeDark"), icon: <Moon /> },
                  ]} />
                </div>
                <Toggle title={t("animations")} sub={t(systemReduced ? "animationsSystem" : "animationsSub")} on={motionOn} onChange={setMotion} />
                <button className="setting" onClick={() => setLangOpen(true)} aria-haspopup="dialog" data-open-lang>
                  <span className="grow"><b>{t("language")}</b></span>
                  <span className="value">{langSetting === "system" ? t("languageSystem") : LANG_NAMES[langSetting]}</span>
                  <ChevronRight />
                </button>
              </Group>

              <Group title={t("thisDevice")} i={1}>
                <label className="setting stack-set">
                  <span><b>{t("deviceName")}</b><small>{t("deviceNameSub")}</small></span>
                  <input className="input" value={draft.device_name} maxLength={40} enterKeyHint="done"
                    onChange={e => set("device_name", e.target.value)} onBlur={commit("device_name")} />
                </label>
                <div className="setting stack-set">
                  <b id="set-dl">{t("downloadFolder")}</b>
                  <div className="input-row">
                    <input className="input mono" aria-labelledby="set-dl" value={draft.download_path}
                      onChange={e => set("download_path", e.target.value)} onBlur={commit("download_path")} />
                    {isDesktop && <button className="icon-btn" title={t("chooseFolder")} aria-label={t("chooseFolder")} onClick={pickFolder}><FolderOpen /></button>}
                  </div>
                </div>
              </Group>

              {native && (
                <Group title={t("permissions")} i={2}>
                  {([
                    ["localNetwork", "permLan", "permLanSub", () => window.GigaNative?.requestLocalNetwork?.()],
                    ["notifications", "permNotify", "permNotifySub", () => window.GigaNative?.requestNotifications?.()],
                    ["battery", "permBattery", "permBatterySub", () => window.GigaNative?.requestBattery?.()],
                  ] as const).map(([k, title, sub, ask]) => (
                    <div className="setting" key={k}>
                      <span className="grow"><b>{t(title)}</b><small>{t(sub)}</small></span>
                      <AnimatePresence mode="popLayout" initial={false}>
                        {native[k]
                          ? <motion.span key="ok" className="granted" {...swap}><span role="img" aria-label={t("allowed")}><DrawnCheck /></span></motion.span>
                          : <motion.button key="ask" className="btn btn-primary btn-sm" onClick={ask} exit={{ opacity: 0, scale: 0.8 }}>{t("allow")}</motion.button>}
                      </AnimatePresence>
                    </div>
                  ))}
                </Group>
              )}

              <Group title={t("receiving")} i={2}>
                <Toggle title={t("autoAcceptLan")} sub={t("autoAcceptLanSub")} on={draft.auto_accept_lan} onChange={v => save({ auto_accept_lan: v })} />
                <Toggle title={t("autoAcceptOnline")} sub={t("autoAcceptOnlineSub")} on={draft.auto_accept_online} onChange={v => save({ auto_accept_online: v })} />
                {!isDesktop && <Toggle title={t("background")} sub={t("backgroundSub")} on={draft.minimize_to_tray} onChange={v => save({ minimize_to_tray: v })} />}
              </Group>

              <Group title={t("security")} i={3}>
                <Toggle title={t("friendsOnly")} sub={t("friendsOnlySub")} on={draft.friends_only} onChange={v => save({ friends_only: v })} />
                <Toggle title={t("encryptedOnly")} sub={t("encryptedOnlySub")} on={draft.lan_encrypted_only} onChange={v => save({ lan_encrypted_only: v })} />
              </Group>

              <Group title={t("network")} i={4}>
                <button className="setting" onClick={onHosts} aria-haspopup="dialog">
                  <span className="grow"><b>{t("addByIp")}</b><small>{t("addByIpShort")}</small></span>
                  {settings.lan_hosts.length > 0 && <span className="value">{settings.lan_hosts.length}</span>}
                  <ChevronRight />
                </button>
                <label className="setting">
                  <span className="grow"><b>{t("tcpPort")}</b><small>{t("tcpPortSub")}</small></span>
                  <input className="input num mono" type="number" inputMode="numeric" min={1024} max={65535} value={draft.port}
                    onChange={e => set("port", Number(e.target.value))} onBlur={commit("port")} />
                </label>
                {(["speed_limit_lan_mbps", "speed_limit_online_mbps"] as const).map(k => (
                  <label className="setting" key={k}>
                    <span className="grow"><b>{t(k.includes("lan") ? "limitLan" : "limitOnline")}</b><small>{t("limitSub")}</small></span>
                    <input className="input num mono" type="number" inputMode="decimal" min={0} step={1} value={draft[k]}
                      onChange={e => set(k, Number(e.target.value))} onBlur={commit(k)} />
                  </label>
                ))}
              </Group>

              {isDesktop && (
                <Group title={t("system")} i={5}>
                  <Toggle title={t("autostart")} sub={t("autostartSub")} on={autostart} onChange={toggleAutostart} />
                  <Toggle title={t("tray")} sub={t("traySub")} on={draft.minimize_to_tray} onChange={v => save({ minimize_to_tray: v })} />
                  <Toggle title={t("contextMenu")} sub={t("contextMenuSub")} on={draft.context_menu} onChange={v => save({ context_menu: v })} />
                </Group>
              )}

              <Group title={t("updates")} i={6}>
                <div className="setting wrap">
                  <span className="grow">
                    <b>Giga-Share {version}</b>
                    <small role="status">
                      {updState === "checking" ? t("updateChecking")
                        : updState === "none" ? t("updateUpToDate")
                        : updState === "error" ? t("updateCheckFailed") : "GPL-3.0"}
                    </small>
                  </span>
                  <button className="btn btn-line btn-sm" disabled={updState === "checking"} onClick={checkNow}>
                    <RefreshCw className={updState === "checking" ? "spin" : ""} />{t("updateCheck")}
                  </button>
                </div>
                <Toggle title={t("updateAuto")} sub={t("updateAutoSub")} on={autoUpdate} onChange={toggleAutoUpdate} />
              </Group>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>

    <Modal open={open && langOpen} onClose={() => setLangOpen(false)} label={t("chooseLanguage")}>
      <DialogHead title={t("chooseLanguage")} onClose={() => setLangOpen(false)} />
      <div className="lang-list" role="radiogroup" aria-label={t("language")}>
        {(["system", "de", "en", "tr"] as const).map((l, i) => (
          <motion.button key={l} role="radio" aria-checked={langSetting === l} {...item(i)} onClick={() => { onLang(l); setLangOpen(false); }}>
            <span>{l === "system" ? t("languageSystem") : LANG_NAMES[l]}</span>
            {langSetting === l && <Check aria-hidden />}
          </motion.button>
        ))}
      </div>
    </Modal>
    </>
  );
}
