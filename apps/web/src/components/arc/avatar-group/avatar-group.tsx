"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion, type Variants } from "motion/react";
import { motionTokens } from "../lib/motion-tokens";
import { Avatar } from "../avatar/avatar";
import styles from "./avatar-group.module.css";

export interface AvatarGroupMember { name: string; src?: string; status?: "online" | "offline"; }
export interface AvatarGroupProps { members: AvatarGroupMember[]; max?: number; size?: "sm" | "md" | "lg"; label?: string; }

/** The overflow count rolls the way it moved: more people rise in from below, fewer drop in from above. */
const rise: Variants = { hidden: (direction: number) => ({ opacity: 0, y: `${.4 * direction}em`, filter: `blur(${motionTokens.blur.subtle}px)` }), shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] } }, gone: (direction: number) => ({ opacity: 0, y: `${-.4 * direction}em`, filter: `blur(${motionTokens.blur.subtle}px)`, transition: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] } }) };
// Same keys as `rise` so the settled style is identical whichever branch renders on the server.
const fade: Variants = { hidden: { opacity: 0, y: 0, filter: "blur(0px)" }, shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.instant } }, gone: { opacity: 0, y: 0, filter: "blur(0px)", transition: { duration: motionTokens.duration.instant } } };
/** The name floats in a portal on the body, so a clipped or scrolling parent can never cut it off; it flips below the avatar when there is no room above and stays inside the viewport. */
function MemberName({ anchor, name }: { anchor: HTMLElement; name: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const t = ref.current?.getBoundingClientRect();
      const w = t?.width ?? 0, h = t?.height ?? 0, pad = 8;
      const above = a.top - h - 8 >= pad;
      const top = above ? a.top - h - 8 : a.bottom + 8;
      const left = Math.min(Math.max(pad, a.left + a.width / 2 - w / 2), Math.max(pad, window.innerWidth - w - pad));
      setPos({ top, left });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [anchor, name]);
  return createPortal(<span ref={ref} className={[styles.tip, styles.tipPortal].join(" ")} aria-hidden="true" style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }} data-floating-tip="">{name}</span>, document.body);
}

/** Tracks which member the pointer is over, only on devices that hover. */
function useHovered() {
  const [hovered, setHovered] = useState<{ el: HTMLElement; name: string } | null>(null);
  const hoverable = () => typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches;
  const enter = (name: string) => (event: { currentTarget: HTMLElement }) => { const el = event.currentTarget.querySelector<HTMLElement>("." + styles.lift); if (el && hoverable()) setHovered({ el, name }); };
  const leave = () => setHovered(null);
  useEffect(() => { if (!hovered) return; const hide = () => setHovered(null); window.addEventListener("blur", hide); return () => window.removeEventListener("blur", hide); }, [hovered]);
  return { hovered, enter, leave };
}

// A person joining or leaving opens or closes their slot, so the rest of the stack slides instead of jumping.
const slot = { initial: { width: 0, opacity: 0, scale: .9 }, animate: { width: "auto", opacity: 1, scale: 1 }, exit: { width: 0, opacity: 0, scale: .9 } };

export function AvatarGroup({ members, max = 4, size = "md", label = "Team members" }: AvatarGroupProps) {
  const reduceMotion = !!useReducedMotion();
  const { hovered, enter, leave } = useHovered();
  const visible = members.slice(0, Math.max(0, max));
  const overflow = Math.max(0, members.length - visible.length);
  const transition = reduceMotion ? { duration: 0 } : motionTokens.spring.morph;
  const [count, setCount] = useState({ overflow, direction: 1 });
  if (count.overflow !== overflow) setCount({ overflow, direction: overflow < count.overflow ? -1 : 1 });
  return <div className={[styles.group, styles[size]].join(" ")} role="group" aria-label={label}>
    <AnimatePresence initial={false}>
      {visible.map((member) => <motion.span key={member.name} className={styles.slot} onPointerEnter={enter(member.name)} onPointerLeave={leave} {...slot} transition={transition}><span className={styles.lift}><Avatar className={styles.avatar} name={member.name} src={member.src} status={member.status} size={size} /></span></motion.span>)}
      {overflow > 0 ? <motion.span key="overflow" className={styles.slot} {...slot} transition={transition}><span className={[styles.lift, styles.overflow, styles[size]].join(" ")} role="img" aria-label={`${overflow} more ${label.toLowerCase()}`}><AnimatePresence mode="popLayout" initial={false} custom={count.direction}><motion.span key={overflow} className={styles.count} custom={count.direction} variants={reduceMotion ? fade : rise} initial="hidden" animate="shown" exit="gone" aria-hidden="true">+{overflow}</motion.span></AnimatePresence></span></motion.span> : null}
    </AnimatePresence>
    {hovered ? <MemberName anchor={hovered.el} name={hovered.name} /> : null}
  </div>;
}

export default AvatarGroup;
