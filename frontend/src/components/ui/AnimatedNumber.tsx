import { useEffect, useRef, useState } from "react";

export function AnimatedNumber({ value }: { value: number | null | undefined }) {
  const target = typeof value === "number" && Number.isFinite(value) ? value : null;
  const [display, setDisplay] = useState<number>(target ?? 0);
  const currentRef = useRef<number>(target ?? 0);

  useEffect(() => {
    if (target === null) return;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduced || currentRef.current === target) {
      currentRef.current = target;
      setDisplay(target);
      return;
    }

    const start = currentRef.current;
    const diff = target - start;
    const duration = 360;
    const startedAt = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const t = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = Math.round(start + diff * eased);
      currentRef.current = next;
      setDisplay(next);
      if (t < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        currentRef.current = target;
        setDisplay(target);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  if (target === null) {
    return <span className="kpi-value">—</span>;
  }
  return <span className="kpi-value">{display.toLocaleString()}</span>;
}
