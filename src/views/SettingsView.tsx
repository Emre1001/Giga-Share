import { useEffect, useState, type ReactNode } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Sun, Monitor, Moon, ChevronRight, Check, RefreshCw, Star, SlidersHorizontal, Download, Phone, ShieldCheck, Network, Info } from "lucide-react";
import type { Friend, Settings } from "../lib/api";
import { useT, LANG_NAMES, type Key, type LangSetting } from "../lib/i18n";
import type { Theme } from "../lib/theme";
import { DialogHead, Modal } from "../components/Modal";
import { DrawnCheck } from "../components/Seal";
import { Group, Toggle } from "../components/SettingParts";
import { CallSettings } from "../components/CallSettings";
import { FolderChooser } from "../components/FileBrowser";
import { Segmented } from "../components/Segmented";
import { useNativeStatus, folderPath, pickAndroidFolder } from "../lib/native";
import { item, setMotion, spring, swap, useMotionOn, useSystemReduced } from "../lib/motion";
import { K_AUTO, autoCheckEnabled, type CheckResult } from "../lib/update";

interface Props {
  settings: Settings;
  isDesktop: boolean;
  version: string;
  onSave: (s: Settings) => Promise<boolean>;
  langSetting: LangSetting;
  onLang: (l: LangSetting) => void;
  theme: Theme;
  onTheme: (t: Theme, el: Element) => void;
  onCheckUpdate: () => Promise<CheckResult>;
  onHosts: () => void;
  friends: Friend[];
  onCloseFriend: (f: Friend, close: boolean) => void;
  /** The television interface. */
  tv: boolean;
  onTv: (on: boolean) => void;
}

const TABS = [
  { id: "general", label: "tabGeneral", icon: SlidersHorizontal },
  { id: "receiving", label: "receiving", icon: Download },
  { id: "calls", label: "tabCalls", icon: Phone },
  { id: "privacy", label: "tabPrivacy", icon: ShieldCheck },
  { id: "network", label: "network", icon: Network },
  { id: "about", label: "tabAbout", icon: Info },
] as const satisfies readonly { id: string; label: Key; icon: unknown }[];
type Tab = (typeof TABS)[number]["id"];

// Coming back to the settings shows the tab last used.
let lastTab: Tab = "general";

export function SettingsView({ settings, isDesktop, version, onSave, langSetting, onLang, theme, onTheme, onCheckUpdate, onHosts, friends, onCloseFriend, tv, onTv }: Props) {
  const { t } = useT();
  const native = useNativeStatus();
  const motionOn = useMotionOn(), systemReduced = useSystemReduced();
  const [tab, setTab] = useState<Tab>(lastTab);
  const [dir, setDir] = useState(1);
  const [draft, setDraft] = useState(settings);
  const [autostart, setAutostart] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [autoUpdate, setAutoUpdate] = useState(autoCheckEnabled);
  const [updState, setUpdState] = useState<"idle" | "checking" | CheckResult>("idle");

  const openTab = (next: Tab, el: HTMLElement) => {
    const at = (id: Tab) => TABS.findIndex(x => x.id === id);
    setDir(at(next) >= at(tab) ? 1 : -1);
    setTab(next);
    lastTab = next;
    el.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
  };

  const checkNow = async () => {
    setUpdState("checking");
    setUpdState(await onCheckUpdate());
  };
  const toggleAutoUpdate = (v: boolean) => {
    setAutoUpdate(v);
    try { localStorage.setItem(K_AUTO, v ? "1" : "0"); } catch { /* storage unavailable */ }
  };

  useEffect(() => setDraft(settings), [settings]);
  useEffect(() => {
    if (isDesktop) import("@tauri-apps/plugin-autostart").then(m => m.isEnabled()).then(setAutostart).catch(() => {});
  }, [isDesktop]);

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

  // A folder outside Download/Documents needs "all files" access on Android: ask, then save it.
  const [blocked, setBlocked] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [foreign, setForeign] = useState(false);
  const useFolder = (path: string) => {
    setForeign(false);
    setBlocked(null);
    const next = { ...draft, download_path: path };
    setDraft(next);
    onSave(next).then(ok => {
      if (ok) return;
      setDraft(settings);
      if (native && !native.storage) setBlocked(path);
    });
  };
  useEffect(() => { if (blocked && native?.storage) useFolder(blocked); }, [native?.storage]);
  const pickFolder = async () => {
    if (isDesktop) {
      const dir = await openDialog({ directory: true, defaultPath: draft.download_path });
      if (typeof dir === "string") save({ download_path: dir });
      return;
    }
    if (tv) {
      window.GigaNative?.requestStorage?.();
      setBrowsing(true);
      return;
    }
    const [uri] = await pickAndroidFolder();
    if (!uri) return;
    const path = folderPath(uri);
    if (path) useFolder(path);
    else setForeign(true);
  };

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft({ ...draft, [k]: v });
  const commit = (k: keyof Settings) => () => { if (draft[k] !== settings[k]) save({}); };

  const pages: Record<Tab, () => ReactNode> = {
    general: () => (
      <>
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
          <Toggle title={t("tvMode")} sub={t("tvModeSub")} on={tv} onChange={onTv} />
        </Group>

        {isDesktop && (
          <Group title={t("system")} i={2}>
            <Toggle title={t("autostart")} sub={t("autostartSub")} on={autostart} onChange={toggleAutostart} />
            <Toggle title={t("tray")} sub={t("traySub")} on={draft.minimize_to_tray} onChange={v => save({ minimize_to_tray: v })} />
            <Toggle title={t("contextMenu")} sub={t("contextMenuSub")} on={draft.context_menu} onChange={v => save({ context_menu: v })} />
          </Group>
        )}

        {isDesktop && (
          <Group title={t("notifications")} i={3}>
            <Toggle title={t("openOnRequest")} sub={t("openOnRequestSub")} on={draft.open_on_request} onChange={v => save({ open_on_request: v })} />
            <Toggle title={t("openOnMessage")} sub={t("openOnMessageSub")} on={draft.open_on_message} onChange={v => save({ open_on_message: v })} />
          </Group>
        )}

        {native && (
          <Group title={t("permissions")} i={3}>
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
      </>
    ),
    receiving: () => (
      <>
        <Group title={t("downloadFolder")} i={0}>
          <div className="setting stack-set">
            <div className="input-row">
              <input className="input mono" aria-label={t("downloadFolder")} value={draft.download_path}
                onChange={e => set("download_path", e.target.value)} onBlur={commit("download_path")} />
              {(isDesktop || tv || window.GigaNative?.pickFolder) && <button className="icon-btn" title={t("chooseFolder")} aria-label={t("chooseFolder")} onClick={pickFolder}><FolderOpen /></button>}
            </div>
            {foreign && <small className="warn-text">{t("folderNotLocal")}</small>}
            {blocked && (
              <div className="folder-blocked">
                <small>{t("folderNeedsAccess")}</small>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => window.GigaNative?.requestStorage?.()}>{t("allow")}</button>
              </div>
            )}
          </div>
        </Group>

        <Group title={t("receiving")} i={1}>
          <Toggle title={t("autoAcceptLan")} sub={t("autoAcceptLanSub")} on={draft.auto_accept_lan} onChange={v => save({ auto_accept_lan: v })} />
          <Toggle title={t("autoAcceptOnline")} sub={t("autoAcceptOnlineSub")} on={draft.auto_accept_online} onChange={v => save({ auto_accept_online: v })} />
          {!isDesktop && <Toggle title={t("background")} sub={t("backgroundSub")} on={draft.minimize_to_tray} onChange={v => save({ minimize_to_tray: v })} />}
          <Toggle title={t("swarmHelp")} sub={t("swarmHelpSub")} on={draft.swarm_help} onChange={v => save({ swarm_help: v })} />
        </Group>

        <Group title={t("closeFriends")} i={2}>
          <Toggle title={t("closeAuto")} sub={t("closeAutoSub")} on={draft.auto_accept_close} onChange={v => save({ auto_accept_close: v })} />
          {friends.filter(f => f.link === "ok").map(f => (
            <div className="setting" key={f.id}>
              <span className="grow"><b className="ellipsis">{f.display_name}</b></span>
              <button className={`icon-btn close-toggle ${f.close ? "on" : ""}`} aria-pressed={!!f.close} aria-label={`${t("closeFriend")}: ${f.display_name}`} title={t("closeFriend")} onClick={() => onCloseFriend(f, !f.close)}>
                <AnimatePresence mode="popLayout" initial={false}><motion.span key={String(!!f.close)} className="ic-swap" {...swap}><Star /></motion.span></AnimatePresence>
              </button>
            </div>
          ))}
          {!friends.some(f => f.link === "ok") && <div className="setting"><span className="grow"><small>{t("closeNone")}</small></span></div>}
        </Group>
      </>
    ),
    calls: () => <CallSettings i={0} />,
    privacy: () => (
      <Group title={t("security")} i={0}>
        <Toggle title={t("readReceipts")} sub={t("readReceiptsSub")} on={draft.read_receipts} onChange={v => save({ read_receipts: v })} />
        <Toggle title={t("friendsOnly")} sub={t("friendsOnlySub")} on={draft.friends_only} onChange={v => save({ friends_only: v })} />
        <Toggle title={t("allowOld")} sub={t("allowOldSub")} on={draft.lan_allow_old} onChange={v => save({ lan_allow_old: v })} />
      </Group>
    ),
    network: () => (
      <Group title={t("network")} i={0}>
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
    ),
    about: () => (
      <Group title={t("updates")} i={0}>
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
    ),
  };

  return (
    <div className="page settings-page">
      <h1>{t("settings")}</h1>
      <div className="tabs" role="tablist" aria-label={t("settings")}>
        {TABS.map(x => (
          <button key={x.id} id={`tab-${x.id}`} role="tab" aria-selected={tab === x.id} aria-controls="settings-panel" onClick={e => openTab(x.id, e.currentTarget)}>
            {tab === x.id && <motion.span className="tabs-bg" layoutId="settings-tab" transition={spring} />}
            <x.icon /><span>{t(x.label)}</span>
          </button>
        ))}
      </div>
      <div className="tab-stage">
        <AnimatePresence mode="popLayout" initial={false} custom={dir}>
          <motion.div key={tab} id="settings-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="tab-panel"
            initial={{ opacity: 0, x: dir * 48 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: dir * -48, transition: { duration: 0.14 } }} transition={spring}>
            {pages[tab]()}
          </motion.div>
        </AnimatePresence>
      </div>

      <FolderChooser open={browsing} onClose={() => setBrowsing(false)} onPick={p => { setBrowsing(false); useFolder(p); }} />
      <Modal open={langOpen} onClose={() => setLangOpen(false)} label={t("chooseLanguage")}>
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
    </div>
  );
}
