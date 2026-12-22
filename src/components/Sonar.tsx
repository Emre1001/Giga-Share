import type { ReactNode } from "react";

/** Search animation around an icon. Only transform and opacity move, so it runs without repainting,
 *  and it stops while the window is hidden (`.app.asleep`). */
export function Sonar({ children, active = true, small, done }: { children: ReactNode; active?: boolean; small?: boolean; done?: boolean }) {
  return (
    <span className={`sonar ${active ? "on" : ""} ${small ? "small" : ""} ${done ? "done" : ""}`} aria-hidden>
      <i /><i /><i />
      <span className="sonar-core">{children}</span>
    </span>
  );
}
