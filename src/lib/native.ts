import { useEffect, useState } from "react";

/** Android permissions the app depends on, from MainActivity. */
export interface NativeStatus { localNetwork: boolean; notifications: boolean; battery: boolean; storage?: boolean }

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

/** The real path of a folder picked with the system's picker; null for folders of cloud apps and the like. */
export function folderPath(uri: string): string | null {
  const id = uri.split("#")[0].split("/tree/")[1];
  if (!id) return null;
  const doc = decodeURIComponent(id);
  if (doc.startsWith("raw:")) return doc.slice(4);
  if (doc === "downloads") return "/storage/emulated/0/Download";
  const [volume, rest = ""] = [doc.slice(0, doc.indexOf(":")), doc.slice(doc.indexOf(":") + 1)];
  if (!uri.startsWith("content://com.android.externalstorage.") || doc.indexOf(":") < 0 || rest.split("/").includes("..")) return null;
  const root = volume === "primary" ? "/storage/emulated/0" : volume === "home" ? "/storage/emulated/0/Documents" : `/storage/${volume}`;
  return rest ? `${root}/${rest}` : root;
}
