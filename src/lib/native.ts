import { useEffect, useState } from "react";

/** Android permissions the app depends on, from MainActivity. */
export interface NativeStatus { localNetwork: boolean; notifications: boolean; battery: boolean }

const read = (): NativeStatus | null => {
  try { return JSON.parse(window.GigaNative?.status?.() ?? "null"); } catch { return null; }
};

/** null outside Android. Follows changes made in the system settings. */
export function useNativeStatus() {
  const [s, set] = useState(read);
  useEffect(() => {
    const f = () => set(read());
    window.addEventListener("gs-permissions", f);
    return () => window.removeEventListener("gs-permissions", f);
  }, []);
  return s;
}

/** The system's folder picker on Android. Nothing chosen gives an empty list. */
export const pickAndroidFolder = () => new Promise<string[]>(done => {
  window.__gsFolder?.("");
  window.__gsFolder = uri => { window.__gsFolder = undefined; done(uri ? [uri] : []); };
  window.GigaNative!.pickFolder!();
});
