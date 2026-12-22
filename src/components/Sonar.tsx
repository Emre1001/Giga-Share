import type { ReactNode } from "react";

/** Search animation around an icon. Only transform and opacity move, so it runs without repainting,
 *  and it stops while the window is hidden (`.app.asleep`). */
export function Sonar({ children, active = true, small }: { children: ReactNode; active?: boolean; small?: boolean }) {
  return (
    <span className={`sonar ${active ? "on" : ""} ${small ? "small" : ""}`} aria-hidden>
      <i /><i /><i />
      <span className="sonar-core">{children}</span>
    </span>
  );
}
