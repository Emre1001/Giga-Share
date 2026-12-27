// Pictures, stickers and recordings live encrypted in the backend; here they become blob URLs, once each.
import { useEffect, useState } from "react";
import { api } from "./api";

const urls = new Map<string, string>();
const loading = new Map<string, Promise<string>>();

export function mediaUrl(hash: string, mime = ""): Promise<string> {
  const have = urls.get(hash);
  if (have) return Promise.resolve(have);
  let p = loading.get(hash);
  if (!p) {
    p = api.media(hash).then(bytes => {
      const url = URL.createObjectURL(new Blob([bytes], mime ? { type: mime } : undefined));
      urls.set(hash, url);
      return url;
    }).finally(() => loading.delete(hash));
    loading.set(hash, p);
  }
  return p;
}

/** The URL of a stored file, `undefined` while it loads or when it is gone. */
export function useMedia(hash?: string | null, mime?: string): string | undefined {
  const [, loaded] = useState(0);
  const url = hash ? urls.get(hash) : undefined;
  useEffect(() => {
    if (!hash || urls.has(hash)) return;
    let gone = false;
    mediaUrl(hash, mime).then(() => !gone && loaded(n => n + 1)).catch(() => {});
    return () => { gone = true; };
  }, [hash, mime]);
  return url;
}

export function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
