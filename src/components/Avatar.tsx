import { useSyncExternalStore, type CSSProperties } from "react";
import { hueOf, initials } from "../lib/api";
import { useMedia } from "../lib/media";
import { OsIcon } from "./OsIcon";

// Whose picture is which: filled by the app from the friends list and the own settings.
let pictures: Record<string, string> = {};
const listeners = new Set<() => void>();
const subscribe = (on: () => void) => { listeners.add(on); return () => { listeners.delete(on); }; };

/** What someone's device runs and what it is. */
export interface Device { os: string; kind: string }
let devices: Record<string, Device> = {};

export function setDevices(next: Record<string, Device>) {
  devices = next;
  listeners.forEach(f => f());
}

export function setPictures(next: Record<string, string>) {
  pictures = next;
  listeners.forEach(f => f());
}

interface Props {
  id: string;
  name: string;
  online?: boolean | null;
  size?: number;
  /** Show this picture instead of the one known for `id`. */
  picture?: string | null;
}

export function Avatar({ id, name, online, size = 44, picture }: Props) {
  const known = useSyncExternalStore(subscribe, () => pictures[id]);
  const url = useMedia(picture === undefined ? known : picture);
  const device = useSyncExternalStore(subscribe, () => devices[id]);
  // Too small a picture leaves no room for a readable symbol.
  const badge = device && size >= 34 ? Math.round(Math.max(16, size * 0.42)) : 0;
  return (
    <span className={`avatar ${badge ? "has-os" : ""}`} style={{ "--hue": hueOf(id), width: size, height: size, fontSize: size * 0.36 } as CSSProperties} aria-hidden>
      {initials(name)}
      {url && <img src={url} alt="" draggable={false} />}
      {badge > 0 && <b className="os-badge" style={{ width: badge, height: badge }}><OsIcon os={device.os} type={device.kind} size={Math.round(badge * 0.62)} /></b>}
      {online !== undefined && <i className={`presence ${online === null ? "unk" : online ? "on" : "off"}`} />}
    </span>
  );
}
