/** Progress ring around a tile icon. */
export function Ring({ percent }: { percent: number }) {
  return (
    <svg className={`ring ${percent > 100 ? "done" : ""}`} viewBox="0 0 64 64" aria-hidden>
      <circle cx="32" cy="32" r="29" className="ring-track" />
      <circle cx="32" cy="32" r="29" pathLength={100} className="ring-bar" style={{ strokeDashoffset: 100 - Math.max(3, Math.min(100, percent)) }} />
    </svg>
  );
}
