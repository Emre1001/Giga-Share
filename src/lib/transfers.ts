import { useSyncExternalStore } from "react";
import type { Route, StartedTransfer, Status, Transfer } from "./api";
import { store } from "./store";

// Progress arrives several times a second. Kept outside of React state, so only the parts that
// show transfers render again and not the whole app.
const KEY = "gs-history";
const MAX_HISTORY = 100;

export const isRunning = (t: Transfer) => t.status === "waiting" || t.status === "active" || t.status === "reconnecting";

const map = new Map<string, Transfer>();
/** Transfer id → the tile it was sent to ("lan:…" / "friend:…"). */
const targets = new Map<string, string>();
let active: Transfer[] = [];
let history: Transfer[] = store.get<Transfer[]>(KEY, []);
const subs = new Set<() => void>();
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
const changed = () => {
  active = [...map.values()].sort((a, b) => b.at - a.at);
  subs.forEach(f => f());
};
const saveHistory = (h: Transfer[]) => { history = h.slice(0, MAX_HISTORY); store.set(KEY, history); };

export const transfers = {
  start(p: StartedTransfer) {
    const old = map.get(p.id);
    // A transfer that failed earlier continues under its old id.
    if (history.some(h => h.id === p.id)) saveHistory(history.filter(h => h.id !== p.id));
    map.set(p.id, {
      id: p.id, direction: p.direction, peer: p.peer, via: p.via, secure: p.secure, name: p.file_name, count: p.file_count, folder: p.folder,
      total: p.total, bytes: old?.bytes ?? 0, speed: 0, group: p.group,
      status: p.direction === "send" ? "waiting" : "active", at: old?.at ?? Date.now(),
    });
    changed();
  },
  progress(p: { id: string; bytes: number; total: number; speed: number; route: Route; index: number; file: string; sources?: number }) {
    const t = map.get(p.id);
    if (!t) return;
    map.set(p.id, {
      ...t, status: "active", bytes: p.bytes, total: p.total, speed: p.speed, route: p.route ?? t.route, index: p.index, file: p.file, sources: p.sources,
    });
    changed();
  },
  reconnecting(id: string) {
    const t = map.get(id);
    if (!t) return;
    map.set(id, { ...t, status: "reconnecting", speed: 0 });
    changed();
  },
  finish(p: { id: string; status: Status; error: string | null; path: string | null }): Transfer | undefined {
    const t = map.get(p.id);
    if (!t) return;
    const done: Transfer = { ...t, status: p.status, error: p.error ?? undefined, path: p.path ?? undefined, at: Date.now() };
    map.set(p.id, done);
    saveHistory([done, ...history.filter(h => h.id !== p.id)]);
    changed();
    const drop = () => {
      if (map.get(p.id) !== done) return;
      // Cards of a send to several stay until the last of them is through.
      if (done.group && [...map.values()].some(x => x.group === done.group && isRunning(x))) return void setTimeout(drop, 2000);
      map.delete(p.id);
      targets.delete(p.id);
      changed();
    };
    setTimeout(drop, p.status === "done" ? 6000 : 10000);
    return done;
  },
  has: (id: string) => map.has(id),
  aim(id: string, target: string) { targets.set(id, target); changed(); },
  forget(id: string) { saveHistory(history.filter(h => h.id !== id)); changed(); },
  clearHistory() { saveHistory([]); changed(); },
};

export const useActive = () => useSyncExternalStore(subscribe, () => active);
export const useHistory = () => useSyncExternalStore(subscribe, () => history);
/** Renders only when the number changes, not with every progress event. */
export const useRunningCount = () => useSyncExternalStore(subscribe, () => active.filter(isRunning).length);
/** Progress in whole percent of the newest transfer to this tile; null when there is none, 101 when it is done. */
export const useTargetProgress = (target: string) =>
  useSyncExternalStore(subscribe, () => {
    const t = active.find(x => targets.get(x.id) === target);
    if (!t) return null;
    if (t.status === "done") return 101;
    return isRunning(t) ? (t.total ? Math.floor((t.bytes / t.total) * 100) : 0) : null;
  });
