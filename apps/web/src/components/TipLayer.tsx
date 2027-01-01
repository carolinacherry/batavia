import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { TIPS, type TipSide, type TipsController } from "../lib/tips";
import styles from "./tips.module.css";

const GAP = 14;
/** How far from the tip's edge its arrow sits when there is room: level with the first line of the title. */
const ARROW_AT = 28;
/** How long the target must hold still before the tip appears: menus and panels animate in. */
const SETTLE_MS = 90;
/** How long a tip waits for its target after the app moves to a new screen. */
const FIND_MS = 2500;

type Placed = { top: number; left: number; side: TipSide; arrow: number; halo: DOMRect };

function place(target: DOMRect, side: TipSide, w: number, h: number): Placed {
  const vw = window.innerWidth, vh = window.innerHeight, pad = 12;
  // Flip to the other side when the preferred one has no room.
  const room: Record<TipSide, boolean> = { right: target.right + GAP + w < vw - pad, left: target.left - GAP - w > pad, bottom: target.bottom + GAP + h < vh - pad, top: target.top - GAP - h > pad };
  const flip: Record<TipSide, TipSide> = { right: "left", left: "right", top: "bottom", bottom: "top" };
  const s = room[side] ? side : room[flip[side]] ? flip[side] : side;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  if (s === "right" || s === "left") {
    const mid = target.top + target.height / 2;
    const top = clamp(mid - ARROW_AT, pad, vh - h - pad);
    return { side: s, top, left: s === "right" ? target.right + GAP : target.left - GAP - w, arrow: clamp(mid - top, 16, h - 16), halo: target };
  }
  const mid = target.left + Math.min(target.width / 2, 48);
  const left = clamp(mid - ARROW_AT - 8, pad, vw - w - pad);
  // With no room on either side the card still stays whole on screen, over the control if it must.
  return { side: s, left, top: clamp(s === "bottom" ? target.bottom + GAP : target.top - GAP - h, pad, vh - h - pad), arrow: clamp(mid - left, 16, w - 16), halo: target };
}

/** The one tip on screen: a card beside the control it explains, with an arrow, like TipKit's popover tips. */
export function TipLayer({ tips, mobile }: { tips: TipsController; mobile: boolean }) {
  const tip = tips.tip;
  const card = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const [covered, setCovered] = useState(false);

  // Wait for the target, then follow it every frame: scrolling, resizing and animating layouts all move it.
  useLayoutEffect(() => {
    setPlaced(null);
    setCovered(false);
    if (!tip) return;
    let started = performance.now();
    let frame = 0, seen = false;
    let scrolledTo: Element | null = null;
    let last = "", stillSince = 0;
    const tick = () => {
      const found = tip.find();
      // An open dialog takes every click outside itself, so a tip for a control behind it could not be closed. The tip
      // waits until the dialog is gone.
      const dialog = document.querySelector('[role="dialog"][data-state="open"]');
      if (dialog && !(found && dialog.contains(found.el))) { started = performance.now(); setCovered(true); setPlaced(null); frame = requestAnimationFrame(tick); return; }
      setCovered(false);
      const r = found?.el.getBoundingClientRect();
      if (found && r && r.width > 0 && r.height > 0) {
        const key = [r.top, r.left, r.width, r.height].map(Math.round).join();
        const now = performance.now();
        // A control low on a long page (the hold button under a draft) is brought to the middle first, so the card has room beside it.
        // Once per control: a tip can start on a stand-in and move to the real one when its screen opens.
        if (!seen && scrolledTo !== found.el) {
          scrolledTo = found.el;
          const need = (card.current?.offsetHeight ?? 220) + GAP + 12;
          const above = found.side === "top" ? need : 0, below = found.side === "bottom" ? need : 0;
          if (r.top < above || r.bottom > window.innerHeight - below) found.el.scrollIntoView({ block: "center", behavior: "smooth" });
        }
        if (key !== last) { last = key; stillSince = now; }
        if (!seen && now - stillSince < SETTLE_MS) { frame = requestAnimationFrame(tick); return; }
        if (!seen) { seen = true; tips.shown(tip.id); }
        const box = card.current;
        setPlaced(prev => {
          const next = place(r, found.side, box?.offsetWidth ?? 316, box?.offsetHeight ?? 160);
          return prev && prev.top === next.top && prev.left === next.left && prev.arrow === next.arrow && prev.side === next.side ? prev : next;
        });
      } else if (!seen && performance.now() - started > FIND_MS) { tips.missing(); return; }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restart only when the tip changes
  }, [tip, tips.index]);

  // The card takes focus, not its button, so no focus ring flashes on Next; Enter moves on and Esc closes from anywhere.
  useEffect(() => { if (placed) card.current?.focus({ preventScroll: true }); }, [placed !== null, tip]);

  if (!tip || covered) return null;
  const Icon = tip.icon;
  const last = tips.index === TIPS.length - 1;
  const style = mobile ? undefined : placed ? { top: placed.top, left: placed.left, ["--arrow" as string]: placed.arrow + "px" } : { visibility: "hidden" as const, top: 0, left: 0 };
  return createPortal(
    <>
      {placed && tip.halo !== false && <div className={styles.halo} aria-hidden="true" style={{ top: placed.halo.top, left: placed.halo.left, width: placed.halo.width, height: placed.halo.height }} />}
      <div ref={card} key={tip.id} className={styles.tip} data-placement={mobile ? undefined : placed?.side} data-sheet={mobile || undefined} style={style}
        role="dialog" aria-modal="false" aria-labelledby="tip-title" aria-describedby="tip-body" tabIndex={-1}
        onKeyDown={e => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); tips.next(); } }}>
        <Icon size={18} strokeWidth={1.75} className={styles.icon} aria-hidden="true" />
        <div>
          <h2 id="tip-title" className={styles.title}>{tip.title}</h2>
          <p id="tip-body" className={styles.body}>{tip.body}</p>
        </div>
        <button type="button" className={styles.close} aria-label="Close tips" onClick={tips.close}><X size={14} strokeWidth={2} aria-hidden="true" /></button>
        <div className={styles.actions}>
          {tips.tour && <span className={styles.count}>{tips.index + 1} of {tips.total}</span>}
          {tips.tour && tips.index > 0 && <button type="button" className={styles.back} onClick={tips.back}>Back</button>}
          <button type="button" className={styles.next} data-primary onClick={tips.next}>{!tips.tour ? "Got it" : last ? "Done" : "Next"}</button>
        </div>
      </div>
    </>,
    document.body,
  );
}
