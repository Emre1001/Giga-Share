import type { CSSProperties } from "react";
import { hueOf, initials } from "../lib/api";

export function Avatar({ id, name, online, size = 44 }: { id: string; name: string; online?: boolean | null; size?: number }) {
  return (
    <span className="avatar" style={{ "--hue": hueOf(id), width: size, height: size, fontSize: size * 0.36 } as CSSProperties} aria-hidden>
      {initials(name)}
      {online !== undefined && <i className={`presence ${online === null ? "unk" : online ? "on" : "off"}`} />}
    </span>
  );
}
