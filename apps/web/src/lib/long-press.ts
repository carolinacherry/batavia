import { useRef } from "react";

/** How long a finger rests before it counts as a long press, and how far it may drift (a scroll cancels it). */
const PRESS_MS = 500;
const DRIFT_PX = 8;

/**
 * A long press on a touch screen, as phone mail apps use to start selecting. Mouse and pen are left alone. The click
 * that follows a long press is swallowed, so the row doesn't also open, and so is the press-and-hold menu.
 */
export function useLongPress(onLongPress: (id: string) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const cancel = () => { clearTimeout(timer.current); start.current = null; };
  return (id: string) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== "touch") return;
      fired.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => { fired.current = true; start.current = null; navigator.vibrate?.(10); onLongPress(id); }, PRESS_MS);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > DRIFT_PX) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (e: React.MouseEvent) => { if (fired.current) e.preventDefault(); },
    /** True once for the click that ends a long press; the caller skips its usual action. */
    consumeClick: () => { const was = fired.current; fired.current = false; return was; },
  });
}
