"use client";

import { createPortal } from "react-dom";
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ClipboardEvent as ReactClipboardEvent, DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import { ArrowDown, ArrowUp, CornerUpLeft, FileText, Paperclip, Pencil, Plus, RotateCw, SmilePlus, Trash2, X } from "lucide-react";
import { motionTokens } from "../lib/motion-tokens";
import styles from "./chat-thread.module.css";

export interface ChatParticipant {
  id: string;
  name: string;
  /** Portrait URL. Initials show when it is missing. */
  avatar?: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  kind: "image" | "file";
  url?: string;
  /** Bytes. */
  size?: number;
  /** Intrinsic image size, used to reserve space before the image loads. */
  width?: number;
  height?: number;
  alt?: string;
}

export interface ChatReaction {
  emoji: string;
  count: number;
  /** The current user reacted with this emoji. */
  mine?: boolean;
}

export type ChatMessageStatus = "sending" | "sent" | "delivered" | "read" | "failed";

export interface ChatMessage {
  id: string;
  authorId: string;
  text?: string;
  createdAt: Date | string | number;
  attachments?: ChatAttachment[];
  reactions?: ChatReaction[];
  /** Delivery state of the current user's own messages. */
  status?: ChatMessageStatus;
  /** Batavia patch: the text was changed after it was sent. */
  edited?: boolean;
  /** Batavia patch: the message this one answers, shown as a small quote above it. */
  replyTo?: { id: string; author: string; text: string };
}

export interface ChatDraft {
  text: string;
  files: File[];
  /** Batavia patch: the message being answered, if the composer was replying. */
  replyTo?: string;
}

/** Batavia patch: a question asked before a message goes, with ways to send it; the text stays until one is picked. */
export interface SendPrompt { message: string; options: { label: string; send: (draft: ChatDraft) => ChatDraft }[] }

/** Words the composer shows or announces. Each has an English default. */
export interface ChatComposerLabels {
  /** Accessible name of the send button. */
  send?: string;
  /** Accessible name of the attach button. */
  attach?: string;
  /** Accessible name of the list of files waiting to send. */
  attachments?: string;
  /** Accessible name of the button that takes a file back out. */
  removeFile?: (name: string) => string;
}

/** Every word the thread shows or announces. Each has an English default; words with a count or names are functions, so an app can apply its own plural rules. */
export interface ChatThreadLabels extends ChatComposerLabels {
  sending?: string;
  sent?: string;
  delivered?: string;
  read?: string;
  failed?: string;
  retry?: string;
  /** Accessible name of the read receipts under a message. */
  readBy?: (names: string[]) => string;
  /** Day separators for the last two days. Older days are formatted by `locale`. Defaults come from Intl for `locale`. */
  today?: string;
  yesterday?: string;
  /** Screen reader announcement of who is typing. */
  typing?: (names: string[]) => string;
  /** The pill when new messages land out of view. The count inside it rolls. */
  newMessages?: (count: number) => string;
  jumpToLatest?: string;
  /** Name shown for a message whose author is not in `participants`. */
  unknownAuthor?: string;
  addReaction?: string;
  /** Accessible name of the reaction picker and of the reactions under a message. */
  reactions?: string;
  /** Accessible name of an emoji in the picker. */
  reactWith?: (emoji: string) => string;
  /** Accessible name of a reaction under a message. */
  reactionCount?: (emoji: string, count: number, includesYou: boolean) => string;
  /** Batavia patch: editing and deleting your own messages. */
  edit?: string;
  delete?: string;
  edited?: string;
  save?: string;
  cancel?: string;
  editing?: string;
  /** Batavia patch: the button at the end of the quick reactions that opens the full picker. */
  moreEmoji?: string;
}

const COMPOSER_LABELS: Required<ChatComposerLabels> = {
  send: "Send",
  attach: "Attach files",
  attachments: "Attachments",
  removeFile: name => `Remove ${name}`,
};

const firstName = (name: string) => name.split(" ")[0];
const THREAD_LABELS: Omit<Required<ChatThreadLabels>, "today" | "yesterday"> = {
  ...COMPOSER_LABELS,
  sending: "Sending",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Not delivered",
  retry: "Retry",
  readBy: names => `Read by ${names.join(", ")}`,
  typing: names => names.length === 1 ? `${firstName(names[0]!)} is typing` : names.length === 2 ? `${firstName(names[0]!)} and ${firstName(names[1]!)} are typing` : "Several people are typing",
  newMessages: count => `${count} new ${count === 1 ? "message" : "messages"}`,
  jumpToLatest: "Jump to latest",
  unknownAuthor: "Unknown",
  addReaction: "Add reaction",
  reactions: "Reactions",
  reactWith: emoji => `React with ${emoji}`,
  reactionCount: (emoji, count, includesYou) => `${emoji} ${count}${includesYou ? ", including you" : ""}`,
  edit: "Edit message",
  delete: "Delete message",
  edited: "edited",
  save: "Save",
  cancel: "Cancel",
  editing: "Edit your message",
  moreEmoji: "More emoji",
};

/** A key passed as undefined keeps its default too. */
const withDefaults = <T extends object, D extends object>(defaults: D, given?: T): D =>
  ({ ...defaults, ...Object.fromEntries(Object.entries(given ?? {}).filter(([, value]) => value !== undefined)) });

/** "Today" and "Yesterday" in the thread's language, from Intl, with a capital first letter. */
function relativeDay(locale: string, offset: 0 | -1) {
  const word = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(offset, "day");
  return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
}

export interface ChatThreadHandle {
  scrollToBottom: (smooth?: boolean) => void;
  focusComposer: () => void;
}

export interface ChatThreadProps {
  participants: ChatParticipant[];
  currentUserId: string;
  /** Controlled messages, oldest first. Leave it out to let the thread keep its own list. */
  messages?: ChatMessage[];
  defaultMessages?: ChatMessage[];
  /** Participant ids currently typing. */
  typing?: string[];
  /** The last message each participant has read, by participant id. Their avatar sits under that message and glides as it moves. */
  readBy?: Record<string, string>;
  /** Called with the composer's text and files. Uncontrolled threads also append the message themselves. */
  onSend?: (draft: ChatDraft) => void | Promise<void>;
  onReact?: (messageId: string, emoji: string) => void;
  onRetry?: (messageId: string) => void;
  /** Batavia patch: people the composer's "@" suggests. */
  mentionable?: ChatParticipant[];
  /** Batavia patch: checked on send; a prompt holds the message until one of its options sends it. */
  confirmSend?: (draft: ChatDraft) => SendPrompt | null;
  /** Batavia patch: offer Reply on messages; the composer then answers that message. */
  replies?: boolean;
  /** Batavia patch: anything to show under a message's bubble, such as a card linking the draft it talks about. */
  renderAfter?: (messageId: string) => ReactNode;
  /** Batavia patch: draws a message's text, for example to highlight @mentions. Plain text when left out. */
  renderText?: (text: string) => ReactNode;
  /** Batavia patch: show "Sent" and other delivery states under your last message. Rooms turn it off, as Slack does: a post lands at once. */
  statuses?: boolean;
  /** Batavia patch: with these, your own messages offer Edit and Delete on hover or focus. Edit happens in place. */
  onEdit?: (messageId: string, text: string) => void | Promise<void>;
  onDelete?: (messageId: string) => void;
  /** Batavia patch: whose messages offer Delete. "all" lets the thread's owner remove anyone's message. Defaults to "mine". */
  deletable?: "mine" | "all";
  /** Emoji offered by the reaction picker. */
  reactions?: string[];
  /** Batavia patch: a full emoji picker, opened from the end of the quick row. Call pick with the chosen emoji. */
  morePicker?: (pick: (emoji: string) => void) => ReactNode;
  placeholder?: string;
  /** Batavia patch: text to start the composer with, and a callback on every text change, so an unsent message can survive a reload. */
  defaultText?: string;
  onTextChange?: (text: string) => void;
  /** Show the composer. Defaults to true. */
  composer?: boolean;
  allowAttachments?: boolean;
  /** File types the attach button offers, as for `<input accept>`. */
  accept?: string;
  /** Messages from one person closer together than this, in ms, share a group. Defaults to five minutes. */
  groupWindow?: number;
  locale?: string;
  /** Accessible name of the message log. */
  label?: string;
  /** Words for localization. Leave out any key to keep its English default. */
  labels?: ChatThreadLabels;
  className?: string;
}

type Row =
  | { type: "day"; key: string; label: string }
  | { type: "message"; key: string; message: ChatMessage; author: ChatParticipant; mine: boolean; first: boolean; last: boolean; index: number };

const { spring, duration, ease, blur } = motionTokens;
const enter = [...ease.enter] as [number, number, number, number];
const standard = [...ease.standard] as [number, number, number, number];
/** Spring tokens restated as stiffness and damping, so a retarget keeps its velocity. */
const physical = (visualDuration: number, bounce: number): Transition => {
  const root = 2 * Math.PI / (visualDuration * 1.2);
  return { type: "spring", stiffness: root * root, damping: 2 * (1 - bounce) * root, mass: 1 };
};
const SETTLE = physical(spring.morph.visualDuration, 0), GROW = physical(spring.smooth.visualDuration, 0), POP = physical(spring.morph.visualDuration, 0), ARRIVE = physical(spring.smooth.visualDuration, 0);
const DEFAULT_REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "🙏"];
/** The full picker's size; it shrinks to fit a small window. */
const FULL_W = 344, FULL_H = 392;
const STICK_DISTANCE = 48, FAR_DISTANCE = 180;

const subscribe = () => () => {};
function useHydrated() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}

const toDate = (value: ChatMessage["createdAt"]) => value instanceof Date ? value : new Date(value);
const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

function dayLabel(date: Date, locale: string, words: { today: string; yesterday: string }) {
  const today = new Date();
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((start(today) - start(date)) / 86_400_000);
  if (days === 0) return words.today;
  if (days === 1) return words.yesterday;
  if (days > 1 && days < 7) return date.toLocaleDateString(locale, { weekday: "long" });
  return date.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/** Puts `node` where `value` appears in a translated sentence, so a rolling count sits wherever the language puts the number. */
function withCount(text: string, value: number, node: ReactNode) {
  const digits = String(value), at = text.indexOf(digits);
  return at < 0 ? text : <>{text.slice(0, at)}{node}{text.slice(at + digits.length)}</>;
}

export function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join("");
}

function Avatar({ person, size }: { person: ChatParticipant; size: number }) {
  return <span className={styles.avatar} style={{ width: size, height: size, fontSize: size * .38 }} aria-hidden="true">
    {person.avatar
      // eslint-disable-next-line @next/next/no-img-element -- registry components stay framework agnostic
      ? <img src={person.avatar} alt="" width={size} height={size} loading="lazy" />
      : initials(person.name)}
  </span>;
}

/** A count that rolls up or down when it changes. */
function Count({ value, reduced }: { value: number; reduced: boolean }) {
  const [last, setLast] = useState({ value, direction: 1 });
  if (last.value !== value) setLast({ value, direction: value > last.value ? 1 : -1 });
  const direction = last.value !== value ? (value > last.value ? 1 : -1) : last.direction;
  return <span className={styles.countRoll}>
    <AnimatePresence initial={false} mode="popLayout" custom={direction}>
      <motion.span key={value} custom={direction}
        variants={{ in: (dir: number) => ({ opacity: 0, y: reduced ? 0 : dir * 8 }), rest: { opacity: 1, y: 0 }, out: (dir: number) => ({ opacity: 0, y: reduced ? 0 : dir * -8 }) }}
        initial="in" animate="rest" exit="out" transition={reduced ? { duration: duration.fast } : spring.snappy}>{value}</motion.span>
    </AnimatePresence>
  </span>;
}

/** Three dots that breathe in sequence. Reduced motion shows them still. */
function TypingDots() {
  return <span className={styles.dots} aria-hidden="true"><i /><i /><i /></span>;
}

function useAutoHeight(mirror: RefObject<HTMLElement | null>, maxHeight: number, reduced: boolean) {
  const height = useMotionValue<number | "auto">("auto");
  const measured = useRef(false);
  useLayoutEffect(() => {
    const node = mirror.current;
    if (!node) return;
    const fit = () => {
      const target = Math.min(maxHeight, node.offsetHeight);
      if (!measured.current || reduced) { height.jump(target); measured.current = true; return; }
      animate(height, target, GROW);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [height, maxHeight, mirror, reduced]);
  return height;
}

type Pending = { id: string; file: File; url?: string };

export interface ChatComposerProps {
  onSend: (draft: ChatDraft) => void;
  /** Batavia patch: checked on send; a prompt holds the message until one of its options sends it. */
  confirmSend?: (draft: ChatDraft) => SendPrompt | null;
  placeholder?: string;
  allowAttachments?: boolean;
  accept?: string;
  disabled?: boolean;
  /** Words for localization. Leave out any key to keep its English default. */
  labels?: ChatComposerLabels;
  className?: string;
  /** Batavia patch: text to start the composer with, and a callback on every text change, so an unsent message can survive a reload. */
  defaultText?: string;
  onTextChange?: (text: string) => void;
  /** Batavia patch: people "@" can suggest. Picking one inserts "@Name ". */
  mentionable?: ChatParticipant[];
  /** Batavia patch: the message being answered, shown above the box until sent or cleared. */
  quote?: { id: string; author: string; text: string } | null;
  onClearQuote?: () => void;
}

export interface ChatComposerHandle { focus: () => void }

/** The message box on its own: autosizing text, attachments by button, paste, or drop, and a send button that morphs when there is something to send. */
export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer({ onSend, confirmSend, placeholder = "Message", allowAttachments = true, accept, disabled, labels, className, defaultText, onTextChange, mentionable = [], quote, onClearQuote }, ref) {
  const t = withDefaults(COMPOSER_LABELS, labels);
  const reduced = !!useReducedMotion();
  const [text, setText] = useState(defaultText ?? "");
  const [files, setFiles] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const [sent, setSent] = useState(0);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const height = useAutoHeight(mirrorRef, 6 * 22 + 18, reduced);
  const ready = !disabled && (text.trim().length > 0 || files.length > 0);
  const counter = useRef(0);
  /* @mentions: an "@" at the start of a word, followed by up to two words of a name, opens suggestions for that text. */
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const [mentionAt, setMentionAt] = useState(0);
  const matches = mention ? mentionable.filter(p => p.name.toLowerCase().startsWith(mention.query.toLowerCase()) || p.name.toLowerCase().split(" ").some(w => w.startsWith(mention.query.toLowerCase()))).slice(0, 6) : [];
  const findMention = (value: string, caret: number) => {
    const m = /(^|\s)@([^\s@]{0,24}(?: [^\s@]{0,24})?)$/.exec(value.slice(0, caret));
    setMention(m && mentionable.length ? { start: caret - m[2]!.length - 1, end: caret, query: m[2]! } : null);
    setMentionAt(0);
  };
  const pickMention = (person: ChatParticipant) => {
    if (!mention) return;
    const next = text.slice(0, mention.start) + "@" + person.name + " " + text.slice(mention.end);
    const caret = mention.start + person.name.length + 2;
    setText(next); onTextChange?.(next); setMention(null);
    requestAnimationFrame(() => { const area = areaRef.current; if (area) { area.focus(); area.setSelectionRange(caret, caret); } });
  };

  useImperativeHandle(ref, () => ({ focus: () => areaRef.current?.focus() }), []);

  const filesRef = useRef(files);
  useEffect(() => { filesRef.current = files; }, [files]);
  useEffect(() => () => filesRef.current.forEach(entry => entry.url && URL.revokeObjectURL(entry.url)), []);

  const add = (list: FileList | File[] | null) => {
    if (!allowAttachments || !list) return;
    const next = Array.from(list).slice(0, 10).map(file => ({ id: `file-${++counter.current}`, file, url: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined }));
    if (next.length) setFiles(current => [...current, ...next]);
  };
  const remove = (id: string) => setFiles(current => current.filter(entry => {
    if (entry.id === id && entry.url) URL.revokeObjectURL(entry.url);
    return entry.id !== id;
  }));

  const [held, setHeld] = useState<{ draft: ChatDraft; prompt: SendPrompt } | null>(null);
  const send = () => {
    if (!ready) return;
    const draft: ChatDraft = { text: text.trim(), files: files.map(entry => entry.file), ...(quote ? { replyTo: quote.id } : {}) };
    const prompt = confirmSend?.(draft);
    if (prompt) { setHeld({ draft, prompt }); return; }
    finish(draft);
  };
  const finish = (draft: ChatDraft) => {
    setHeld(null);
    onSend(draft);
    onClearQuote?.();
    files.forEach(entry => entry.url && URL.revokeObjectURL(entry.url));
    setFiles([]);
    setText("");
    onTextChange?.("");
    setSent(count => count + 1);
    areaRef.current?.focus();
  };

  const names = useMemo(() => mentionable.map(p => p.name), [mentionable]);
  const chips = (value: string) => names.length ? highlightMentions(value, names, styles.chip) : value;
  const removeMention = (area: HTMLTextAreaElement) => {
    const caret = area.selectionStart;
    if (caret !== area.selectionEnd) return false;
    const before = text.slice(0, caret);
    const name = [...names].sort((a, b) => b.length - a.length).find(n => before.toLowerCase().endsWith("@" + n.toLowerCase()));
    if (!name) return false;
    const start = caret - name.length - 1;
    const next = text.slice(0, start) + text.slice(caret);
    setText(next); onTextChange?.(next); setMention(null);
    requestAnimationFrame(() => areaRef.current?.setSelectionRange(start, start));
    return true;
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Backspace" && !event.altKey && !event.metaKey && !event.ctrlKey && removeMention(event.currentTarget)) { event.preventDefault(); return; }
    if (matches.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setMentionAt(i => (i + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length); return; }
      if ((event.key === "Enter" || event.key === "Tab") && !event.nativeEvent.isComposing) { event.preventDefault(); pickMention(matches[Math.min(mentionAt, matches.length - 1)]!); return; }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setMention(null); return; }
    }
    if (event.key === "Escape" && held) { event.preventDefault(); event.stopPropagation(); setHeld(null); return; }
    if (event.key === "Escape" && quote) { event.preventDefault(); onClearQuote?.(); return; }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };
  const onPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (!allowAttachments || !event.clipboardData.files.length) return;
    event.preventDefault();
    add(event.clipboardData.files);
  };
  const onDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!allowAttachments) return;
    event.preventDefault();
    setDragging(false);
    add(event.dataTransfer.files);
  };

  const tray = reduced ? { opacity: 0 } : { opacity: 0, scale: .9, filter: `blur(${blur.subtle}px)` };

  return <div className={[styles.composer, className].filter(Boolean).join(" ")} data-dragging={dragging || undefined}
    onDragOver={event => { if (allowAttachments && event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
    onDrop={onDrop}>
    <AnimatePresence initial={false}>
      {files.length > 0 && <motion.div key="tray" className={styles.trayClip}
        initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
        transition={reduced ? { duration: 0 } : { height: GROW, opacity: { duration: duration.fast } }}>
        <ul className={styles.tray} aria-label={t.attachments}>
          <AnimatePresence initial={false} mode="popLayout">
            {files.map(entry => <motion.li key={entry.id} className={styles.pending} layout={!reduced}
              initial={tray} animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }} exit={{ ...tray, transition: { duration: duration.exit, ease: standard } }} transition={POP}>
              {entry.url
                // eslint-disable-next-line @next/next/no-img-element -- local object URL preview
                ? <img className={styles.pendingImage} src={entry.url} alt="" />
                : <span className={styles.pendingFile}><FileText size={16} strokeWidth={1.75} aria-hidden="true" /><span className={styles.pendingName}>{entry.file.name}</span><span className={styles.pendingSize}>{formatBytes(entry.file.size)}</span></span>}
              <button type="button" className={styles.remove} aria-label={t.removeFile(entry.file.name)} onClick={() => remove(entry.id)}><X size={12} strokeWidth={2.25} /></button>
            </motion.li>)}
          </AnimatePresence>
        </ul>
      </motion.div>}
    </AnimatePresence>
    {quote && <div className={styles.replying}>
      <CornerUpLeft size={14} strokeWidth={1.75} aria-hidden="true" />
      <span className={styles.replyingText}><b>Replying to {quote.author}</b> {quote.text}</span>
      <button type="button" className={styles.replyingClose} aria-label="Stop replying" onClick={() => { onClearQuote?.(); areaRef.current?.focus(); }}><X size={14} strokeWidth={2} /></button>
    </div>}
    {matches.length > 0 && <ul className={styles.mentions} role="listbox" aria-label="People to mention">
      {/* Rows that stop matching close over a moment, so the list does not snap shorter as a name is typed. */}
      <AnimatePresence initial={false}>
        {matches.map((person, index) => <motion.li key={person.id} role="option" aria-selected={index === mentionAt} className={styles.mentionOption} data-active={index === mentionAt || undefined}
          initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }} animate={{ opacity: 1, height: 34 }} exit={reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, height: 0 }}
          transition={{ duration: duration.fast, ease: standard }}
          onMouseDown={event => { event.preventDefault(); pickMention(person); }} onMouseEnter={() => setMentionAt(index)}>
          <Avatar person={person} size={22} /><span>{person.name}</span>
        </motion.li>)}
      </AnimatePresence>
    </ul>}
    {held && (
      <div className={styles.sendPrompt} role="alert">
        <span>{held.prompt.message}</span>
        <span className={styles.sendOptions}>
          {held.prompt.options.map((o, i) => <button key={o.label} type="button" className={styles.sendOption} data-primary={i === 0 || undefined} onClick={() => finish(o.send(held.draft))}>{o.label}</button>)}
        </span>
      </div>
    )}
    <div className={styles.inputRow}>
      {allowAttachments && <>
        <button type="button" className={styles.attach} aria-label={t.attach} disabled={disabled} onClick={() => pickerRef.current?.click()}><Paperclip size={18} strokeWidth={1.75} /></button>
        <input ref={pickerRef} type="file" multiple accept={accept} hidden onChange={event => { add(event.target.files); event.target.value = ""; }} />
      </>}
      <div className={styles.box} data-composer>
      <motion.div className={styles.field} style={{ height }}>
        <div ref={mirrorRef} className={styles.mirror} aria-hidden="true">{chips(text)}{"\u200b"}</div>
        <textarea ref={areaRef} className={styles.textarea} value={text} rows={1} placeholder={placeholder} disabled={disabled} aria-label={placeholder}
          onChange={event => { setHeld(null); setText(event.target.value); onTextChange?.(event.target.value); findMention(event.target.value, event.target.selectionStart); }}
          onClick={event => findMention(event.currentTarget.value, event.currentTarget.selectionStart)} onBlur={() => setTimeout(() => setMention(null), 120)}
          onScroll={event => { if (mirrorRef.current) mirrorRef.current.style.transform = "translateY(" + -event.currentTarget.scrollTop + "px)"; }}
          onKeyDown={onKeyDown} onPaste={onPaste} aria-autocomplete={mentionable.length ? "list" : undefined} aria-expanded={mentionable.length ? matches.length > 0 : undefined} />
      </motion.div>
      <button type="button" className={styles.send} data-ready={ready || undefined} aria-label={t.send} aria-disabled={!ready} onClick={send}>
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span key={sent} className={styles.sendIcon}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={reduced ? { opacity: 0 } : { opacity: 0, y: -18, transition: { duration: duration.fast, ease: standard } }}
            transition={reduced ? { duration: duration.fast } : spring.snappy}>
            <ArrowUp size={16} strokeWidth={2.25} />
          </motion.span>
        </AnimatePresence>
      </button>
      </div>
    </div>
  </div>;
});

/**
 * A chat or support thread: grouped messages with day separators, reactions, read receipts that glide to the latest read message,
 * a typing indicator, and a composer. The list stays pinned to the newest message and offers a pill when new messages land out of view.
 */
export const ChatThread = forwardRef<ChatThreadHandle, ChatThreadProps>(function ChatThread({
  participants, currentUserId, messages: messagesProp, defaultMessages, typing = [], readBy, onSend, onReact, onRetry, onEdit, onDelete, morePicker, statuses = true, deletable = "mine", mentionable, renderText, renderAfter, replies = false,
  reactions = DEFAULT_REACTIONS, placeholder = "Message", composer = true, allowAttachments = true, accept, defaultText, onTextChange, confirmSend,
  groupWindow = 5 * 60_000, locale = "en-US", label = "Conversation", labels, className,
}, ref) {
  const t = useMemo(() => withDefaults({ ...THREAD_LABELS, today: relativeDay(locale, 0), yesterday: relativeDay(locale, -1) }, labels), [labels, locale]);
  const reduced = !!useReducedMotion();
  const hydrated = useHydrated();
  const uid = useId();
  const [inner, setInner] = useState<ChatMessage[]>(defaultMessages ?? []);
  const messages = messagesProp ?? inner;
  const controlled = messagesProp !== undefined;
  const people = useMemo(() => new Map(participants.map(entry => [entry.id, entry])), [participants]);
  const composerRef = useRef<ChatComposerHandle>(null);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    let lastDay = "";
    messages.forEach((message, index) => {
      const date = toDate(message.createdAt);
      const key = dayKey(date);
      if (key !== lastDay) { out.push({ type: "day", key: `day-${key}`, label: hydrated ? dayLabel(date, locale, t) : "" }); lastDay = key; }
      const joins = (other: ChatMessage | undefined) => !!other && other.authorId === message.authorId && dayKey(toDate(other.createdAt)) === key && Math.abs(toDate(other.createdAt).getTime() - date.getTime()) <= groupWindow;
      out.push({
        type: "message", key: message.id, message, index,
        author: people.get(message.authorId) ?? { id: message.authorId, name: t.unknownAuthor },
        mine: message.authorId === currentUserId,
        first: !joins(messages[index - 1]), last: !joins(messages[index + 1]),
      });
    });
    return out;
  }, [currentUserId, groupWindow, hydrated, locale, messages, people, t]);

  const receipts = useMemo(() => {
    const map = new Map<string, ChatParticipant[]>();
    for (const [personId, messageId] of Object.entries(readBy ?? {})) {
      const who = people.get(personId);
      const read = messages.find(message => message.id === messageId);
      // A reader's avatar under their own message says nothing new, so it stays hidden until they read past it.
      if (!who || personId === currentUserId || !read || read.authorId === personId) continue;
      map.set(messageId, [...(map.get(messageId) ?? []), who]);
    }
    return map;
  }, [currentUserId, messages, people, readBy]);
  const readIndex = useMemo(() => {
    let furthest = -1;
    receipts.forEach((_, messageId) => { furthest = Math.max(furthest, messages.findIndex(message => message.id === messageId)); });
    return furthest;
  }, [messages, receipts]);
  const lastMine = useMemo(() => { for (let index = messages.length - 1; index >= 0; index--) if (messages[index]!.authorId === currentUserId) return index; return -1; }, [currentUserId, messages]);

  const time = useMemo(() => new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }), [locale]);

  /* Pinning. While the reader is at the bottom, every growth of the content keeps the newest message in view:
     the scroll jumps to the end before paint and the content springs up from where it was, so nothing snaps. */
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const y = useMotionValue(0);
  const stick = useRef(true);
  /** Batavia patch: while set, growth keeps the bottom pinned without the slide-up that greets a new message (editing in place). */
  const quiet = useRef(false);
  const lastHeight = useRef(0);
  const reducedRef = useRef(reduced);
  useEffect(() => { reducedRef.current = reduced; }, [reduced]);
  const [atBottom, setAtBottom] = useState(true);
  const [far, setFar] = useState(false);
  const [seen, setSeen] = useState(() => messages.length);

  useLayoutEffect(() => {
    const scroller = scrollRef.current, content = contentRef.current;
    if (!scroller || !content) return;
    lastHeight.current = content.offsetHeight;
    scroller.scrollTop = scroller.scrollHeight;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const height = content.offsetHeight, delta = height - lastHeight.current;
      lastHeight.current = height;
      if (!stick.current) return;
      scroller.scrollTop = scroller.scrollHeight;
      if (delta > 0 && delta < scroller.clientHeight && !reducedRef.current && !quiet.current) {
        y.jump(y.get() + delta);
        animate(y, 0, SETTLE);
      }
    });
    observer.observe(content);
    // Batavia patch: the thread itself also shrinks (the composer grows with a reply bar or a long draft); a reader at the bottom stays there.
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [y]);

  // Your own message always brings the thread back to the bottom.
  const known = useRef(new Set(messages.map(message => message.id)));
  useLayoutEffect(() => {
    const fresh = messages.filter(message => !known.current.has(message.id));
    fresh.forEach(message => known.current.add(message.id));
    if (fresh.some(message => message.authorId === currentUserId)) stick.current = true;
  }, [currentUserId, messages]);

  const onScroll = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    stick.current = distance < STICK_DISTANCE;
    setAtBottom(stick.current);
    setFar(distance > FAR_DISTANCE);
    if (stick.current) setSeen(messages.length);
  };

  const scrollToBottom = useCallback((smooth = true) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    stick.current = true;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth && !reducedRef.current ? "smooth" : "auto" });
  }, []);

  useImperativeHandle(ref, () => ({ scrollToBottom, focusComposer: () => composerRef.current?.focus() }), [scrollToBottom]);

  const unread = atBottom ? 0 : messages.slice(seen).filter(message => message.authorId !== currentUserId).length;
  const pill = !atBottom && (unread > 0 || far);

  /* Reactions and the picker. */
  const [picker, setPicker] = useState<string | null>(null);
  const [editing, setEditingNow] = useState<string | null>(null);
  const [replying, setReplying] = useState<{ id: string; author: string; text: string } | null>(null);
  /** Clicking a quote brings its original into view and marks it for a moment. */
  const jumpTo = (id: string) => {
    const row = scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: "center", behavior: reducedRef.current ? "auto" : "smooth" });
    row.setAttribute("data-flash", "");
    setTimeout(() => row.removeAttribute("data-flash"), 1200);
  };
  // Opening or closing the editor changes the row's height; that is not a new message, so nothing should slide.
  const setEditing = (id: string | null) => {
    quiet.current = true;
    setEditingNow(id);
    requestAnimationFrame(() => requestAnimationFrame(() => { quiet.current = false; }));
  };
  const react = (messageId: string, emoji: string) => {
    setPicker(null);
    onReact?.(messageId, emoji);
    if (controlled) return;
    setInner(current => current.map(message => {
      if (message.id !== messageId) return message;
      const list = [...(message.reactions ?? [])];
      const at = list.findIndex(entry => entry.emoji === emoji);
      const found = list[at];
      if (!found) list.push({ emoji, count: 1, mine: true });
      else if (found.mine) list[at] = { ...found, count: found.count - 1, mine: false };
      else list[at] = { ...found, count: found.count + 1, mine: true };
      return { ...message, reactions: list.filter(entry => entry.count > 0) };
    }));
  };

  const counter = useRef(0);
  const send = (draft: ChatDraft) => {
    stick.current = true;
    const result = onSend?.(draft);
    if (controlled) return result;
    const attachments: ChatAttachment[] = draft.files.map((file, index) => ({
      id: `local-file-${++counter.current}-${index}`, name: file.name, size: file.size,
      kind: file.type.startsWith("image/") ? "image" : "file",
      url: URL.createObjectURL(file),
    }));
    setInner(current => [...current, { id: `local-${Date.now()}-${++counter.current}`, authorId: currentUserId, text: draft.text || undefined, attachments, createdAt: new Date(), status: "sent" }]);
  };

  const typers = typing.map(id => people.get(id)).filter((entry): entry is ChatParticipant => !!entry && entry.id !== currentUserId);
  const typingLabel = typers.length ? t.typing(typers.map(entry => entry.name)) : "";

  const arrive = (mine: boolean) => reduced ? { opacity: 0 } : { opacity: 0, scale: .92, y: 14, x: mine ? 8 : -8, filter: `blur(${blur.subtle}px)` };

  return <div className={[styles.root, className].filter(Boolean).join(" ")}>
    <div className={styles.viewport}>
      <div ref={scrollRef} className={styles.scroller} onScroll={onScroll} data-chat-scroller="">
        <div className={styles.track}>
          <motion.div ref={contentRef} className={styles.content} style={{ y }}>
            <ol className={styles.list} role="log" aria-label={label} aria-live="polite" aria-relevant="additions">
              <AnimatePresence initial={false}>
                {rows.map(row => {
                  if (row.type === "day") return <li key={row.key} className={styles.day}><span suppressHydrationWarning>{row.label}</span></li>;
                  const { message, author, mine, first, last, index } = row;
                  const date = toDate(message.createdAt);
                  const seenBy = receipts.get(message.id) ?? [];
                  const showStatus = statuses && index === lastMine && mine;
                  const status = message.status === "failed" ? "failed" : message.status === "sending" ? "sending" : readIndex >= index ? "read" : message.status ?? "sent";
                  const images = message.attachments?.filter(entry => entry.kind === "image" && entry.url) ?? [];
                  const files = message.attachments?.filter(entry => entry.kind !== "image" || !entry.url) ?? [];
                  return <motion.li key={row.key} className={styles.row} data-message-id={message.id} data-mine={mine || undefined} data-first={first || undefined} data-last={last || undefined} data-failed={message.status === "failed" || undefined}
                    initial={arrive(mine)} animate={{ opacity: 1, scale: 1, y: 0, x: 0, filter: "blur(0px)" }} exit={{ opacity: 0, transition: { duration: duration.exit } }}
                    transition={reduced ? { duration: duration.fast } : { ...ARRIVE, opacity: { duration: duration.standard, ease: enter }, filter: { duration: duration.standard, ease: enter } }}
                    style={{ transformOrigin: mine ? "100% 100%" : "0 100%" }}>
                    {!mine && <div className={styles.gutter} />}
                    <div className={styles.stack}>
                      {/* "edited" rides with the time, outside the bubble, so it never competes with the words. A message inside a
                          group gets its own line just for it. */}
                      {(first || (message.edited && editing !== message.id)) && <p className={styles.meta}>
                        {first && !mine && <span className={styles.author}>{author.name}</span>}
                        {first && <time dateTime={date.toISOString()} suppressHydrationWarning>{hydrated ? time.format(date) : ""}</time>}
                        {first && message.edited && editing !== message.id && <span aria-hidden="true">·</span>}
                        {message.edited && editing !== message.id && <span>{t.edited}</span>}
                      </p>}
                      <div className={styles.line}>
                        {!mine && last && <span className={styles.face}><Avatar person={author} size={28} /></span>}
                        <div className={styles.parts}>
                          {images.length > 0 && <div className={styles.gallery} data-count={Math.min(images.length, 4)}>
                            {images.slice(0, 4).map((image, at) => <a key={image.id} className={styles.image} href={image.url} target="_blank" rel="noreferrer"
                              style={images.length === 1 && image.width && image.height ? { aspectRatio: `${image.width} / ${image.height}` } : undefined}>
                              {/* eslint-disable-next-line @next/next/no-img-element -- registry components stay framework agnostic */}
                              <img src={image.url} alt={image.alt ?? image.name} loading="lazy" />
                              {at === 3 && images.length > 4 && <span className={styles.more}>+{images.length - 4}</span>}
                            </a>)}
                          </div>}
                          {files.map(file => <a key={file.id} className={styles.file} href={file.url} download={file.name} target="_blank" rel="noreferrer">
                            <FileText size={18} strokeWidth={1.75} aria-hidden="true" />
                            <span className={styles.fileText}><span className={styles.fileName}>{file.name}</span>{file.size !== undefined && <span className={styles.fileSize}>{formatBytes(file.size)}</span>}</span>
                          </a>)}
                          {message.replyTo && <button type="button" className={styles.quote} onClick={() => jumpTo(message.replyTo!.id)} aria-label={"Replying to " + message.replyTo.author + ": " + message.replyTo.text}>
                            <CornerUpLeft size={12} strokeWidth={2} aria-hidden="true" /><b>{message.replyTo.author}</b><span>{message.replyTo.text}</span>
                          </button>}
                          {editing === message.id && onEdit
                            ? <EditField text={message.text ?? ""} labels={t} onCancel={() => setEditing(null)} onSave={async text => { if (text !== message.text) await onEdit(message.id, text); setEditing(null); }} />
                            : message.text && <div className={styles.bubble} title={hydrated ? date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) : undefined}>{renderText ? renderText(message.text) : message.text}</div>}
                          {editing !== message.id && renderAfter?.(message.id)}
                          {/* As in Slack: reactions on a row right under the message, from its starting edge. */}
                          <AnimatePresence initial={false}>
                            {!!message.reactions?.length && <motion.div key="reactions" className={styles.reactionClip}
                              initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={reduced ? { duration: 0 } : { height: GROW, opacity: { duration: duration.fast } }}>
                              <ul className={styles.reactions} aria-label={t.reactions}>
                                <AnimatePresence initial={false} mode="popLayout">
                                  {message.reactions.map(reaction => <motion.li key={reaction.emoji} layout={!reduced}
                                    initial={reduced ? { opacity: 0 } : { opacity: 0, scale: .7 }} animate={{ opacity: 1, scale: 1 }} exit={reduced ? { opacity: 0 } : { opacity: 0, scale: .7 }} transition={POP}>
                                    <button type="button" className={styles.reaction} aria-pressed={!!reaction.mine} aria-label={t.reactionCount(reaction.emoji, reaction.count, !!reaction.mine)} onClick={() => react(message.id, reaction.emoji)}>
                                      <span aria-hidden="true">{reaction.emoji}</span><Count value={reaction.count} reduced={reduced} />
                                    </button>
                                  </motion.li>)}
                                </AnimatePresence>
                              </ul>
                            </motion.div>}
                          </AnimatePresence>
                        </div>
                        {editing !== message.id && <>
                          <ReactionPicker open={picker === message.id} mine={mine} reactions={reactions} reduced={reduced} labels={t} more={morePicker} id={`${uid}-picker-${message.id}`}
                            onToggle={() => setPicker(current => current === message.id ? null : message.id)} onClose={() => setPicker(null)} onPick={emoji => react(message.id, emoji)} />
                          {replies && message.text && <button type="button" className={styles.tool} aria-label="Reply" title="Reply" onClick={() => { setPicker(null); setReplying({ id: message.id, author: author.name, text: message.text! }); composerRef.current?.focus(); }}><CornerUpLeft size={15} strokeWidth={1.75} /></button>}
                          {mine && onEdit && message.text && <button type="button" className={styles.tool} aria-label={t.edit} title={t.edit} onClick={() => { setPicker(null); setEditing(message.id); }}><Pencil size={15} strokeWidth={1.75} /></button>}
                          {(mine || deletable === "all") && onDelete && <button type="button" className={styles.tool} aria-label={t.delete} title={t.delete} onClick={() => { setPicker(null); onDelete(message.id); }}><Trash2 size={15} strokeWidth={1.75} /></button>}
                        </>}
                      </div>
                      {(showStatus || seenBy.length > 0) && <div className={styles.receipts}>
                        {showStatus && <span className={styles.status} data-status={status}>
                          {status === "failed" ? <>{t.failed}{onRetry && <button type="button" className={styles.retry} onClick={() => onRetry(message.id)}><RotateCw size={12} strokeWidth={2} aria-hidden="true" />{t.retry}</button>}</>
                            : t[status]}
                        </span>}
                        {seenBy.length > 0 && <span className={styles.readers} aria-label={t.readBy(seenBy.map(entry => entry.name))}>
                          {seenBy.map(entry => <motion.span key={entry.id} layoutId={reduced ? undefined : `${uid}-receipt-${entry.id}`} className={styles.reader} transition={SETTLE}>
                            <Avatar person={entry} size={16} />
                          </motion.span>)}
                        </span>}
                      </div>}
                    </div>
                  </motion.li>;
                })}
                {typers.length > 0 && <motion.li key="typing" className={styles.row} data-first data-last aria-hidden="true"
                  initial={reduced ? { opacity: 0 } : { opacity: 0, scale: .9, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={reduced ? { opacity: 0 } : { opacity: 0, scale: .9, transition: { duration: duration.exit, ease: standard } }}
                  transition={reduced ? { duration: duration.fast } : spring.snappy} style={{ transformOrigin: "0 100%" }}>
                  <div className={styles.gutter} />
                  <div className={styles.stack}><div className={styles.line}><span className={styles.face}><Avatar person={typers[0]!} size={28} /></span><div className={`${styles.bubble} ${styles.typing}`}><TypingDots /></div></div></div>
                </motion.li>}
              </AnimatePresence>
            </ol>
          </motion.div>
        </div>
      </div>
      <span className={styles.srOnly} role="status">{typingLabel}</span>
      <AnimatePresence>
        {pill && <motion.button key="pill" type="button" className={styles.pill} onClick={() => scrollToBottom()} layout={!reduced} style={{ borderRadius: 16 }}
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: .94 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: .94, transition: { duration: duration.exit, ease: standard } }}
          transition={reduced ? { duration: duration.fast } : { ...spring.morph, opacity: { duration: duration.fast } }}>
          {/* Icon and label hold their own size while the pill's width morphs, so the text never stretches. */}
          <motion.span className={styles.pillIcon} layout={reduced ? false : "position"} transition={spring.morph}><ArrowDown size={14} strokeWidth={2} aria-hidden="true" /></motion.span>
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span key={unread > 0 ? "new" : "latest"} layout={reduced ? false : "position"} initial={{ opacity: 0, filter: `blur(${blur.subtle}px)` }} animate={{ opacity: 1, filter: "blur(0px)" }} exit={{ opacity: 0, filter: `blur(${blur.subtle}px)` }} transition={{ duration: duration.fast }}>
              {unread > 0 ? withCount(t.newMessages(unread), unread, <Count value={unread} reduced={reduced} />) : t.jumpToLatest}
            </motion.span>
          </AnimatePresence>
        </motion.button>}
      </AnimatePresence>
    </div>
    {composer && <ChatComposer ref={composerRef} onSend={send} confirmSend={confirmSend} placeholder={placeholder} allowAttachments={allowAttachments} accept={accept} labels={t} defaultText={defaultText} onTextChange={onTextChange} mentionable={mentionable} quote={replying} onClearQuote={() => setReplying(null)} />}
  </div>;
});

/** Batavia patch: the message's own text in a field in place of the bubble. Enter saves, Shift+Enter adds a line, Escape cancels. */
function EditField({ text, labels, onSave, onCancel }: { text: string; labels: Pick<Required<ChatThreadLabels>, "save" | "cancel" | "editing">; onSave: (text: string) => void | Promise<void>; onCancel: () => void }) {
  const [value, setValue] = useState(text);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = Math.min(field.scrollHeight, 240) + "px";
  }, [value]);
  useEffect(() => { const field = ref.current; if (field) { field.focus({ preventScroll: true }); field.setSelectionRange(field.value.length, field.value.length); } }, []);
  const save = async () => {
    const next = value.trim();
    if (!next || busy) return;
    setBusy(true);
    try { await onSave(next); } finally { setBusy(false); }
  };
  return <div className={styles.editor}>
    <textarea ref={ref} className={styles.editField} value={value} rows={1} aria-label={labels.editing} onChange={event => setValue(event.target.value)}
      onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); }
      }} />
    <div className={styles.editActions}>
      <button type="button" className={styles.editCancel} onClick={onCancel}>{labels.cancel}</button>
      <button type="button" className={styles.editSave} disabled={!value.trim() || busy} onClick={() => void save()}>{labels.save}</button>
    </div>
  </div>;
}

function ReactionPicker({ open, mine, reactions, reduced, labels, id, more, onToggle, onClose, onPick }: { open: boolean; mine: boolean; reactions: string[]; reduced: boolean; labels: Pick<Required<ChatThreadLabels>, "addReaction" | "reactions" | "reactWith" | "moreEmoji">; id: string; more?: (pick: (emoji: string) => void) => ReactNode; onToggle: () => void; onClose: () => void; onPick: (emoji: string) => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const fullRef = useRef<HTMLDivElement>(null);
  /** Where the full picker sits: fixed to the window and kept inside it, since the thread is often shorter than the picker. */
  const [full, setFull] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => { if (!open) setFull(null); }, [open]);
  const openFull = () => {
    const at = triggerRef.current?.getBoundingClientRect();
    if (!at) return;
    const w = Math.min(FULL_W, window.innerWidth - 16), h = Math.min(FULL_H, window.innerHeight - 16);
    const left = Math.min(Math.max(8, mine ? at.right - w : at.left), window.innerWidth - w - 8);
    const top = at.top - h - 8 >= 8 ? at.top - h - 8 : Math.min(at.bottom + 8, window.innerHeight - h - 8);
    setFull({ top, left });
  };
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [active, setActive] = useState(0);
  const [below, setBelow] = useState(false);
  /** The picker opens above the bubble unless that would run past the top of the thread. */
  const toggle = () => {
    const wrap = wrapRef.current, scroller = wrap?.closest("[data-chat-scroller]");
    if (!open && wrap && scroller) setBelow(wrap.getBoundingClientRect().top - scroller.getBoundingClientRect().top < 56);
    onToggle();
  };

  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!open) return;
    const down = (event: PointerEvent) => { const target = event.target as Node; if (!wrapRef.current?.contains(target) && !fullRef.current?.contains(target)) closeRef.current(); };
    document.addEventListener("pointerdown", down);
    const frame = requestAnimationFrame(() => wrapRef.current?.querySelector<HTMLElement>("[data-emoji-index='0']")?.focus({ preventScroll: true }));
    return () => { document.removeEventListener("pointerdown", down); cancelAnimationFrame(frame); };
  }, [open]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); triggerRef.current?.focus(); return; }
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (active + step + reactions.length) % reactions.length;
    setActive(next);
    wrapRef.current?.querySelector<HTMLElement>(`[data-emoji-index='${next}']`)?.focus();
  };

  return <div ref={wrapRef} className={styles.pickerWrap} data-open={open || undefined} data-below={below || undefined}>
    <button ref={triggerRef} type="button" className={styles.reactButton} aria-label={labels.addReaction} aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
      <SmilePlus size={16} strokeWidth={1.75} />
    </button>
    <AnimatePresence>
      {open && <motion.div id={id} role="group" aria-label={labels.reactions} className={styles.picker} data-mine={mine || undefined} onKeyDown={onKeyDown}
        initial={reduced ? { opacity: 0 } : { opacity: 0, scale: .9, y: below ? -6 : 6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={reduced ? { opacity: 0 } : { opacity: 0, scale: .9, y: below ? -4 : 4, transition: { duration: duration.exit, ease: standard } }}
        transition={reduced ? { duration: duration.fast } : POP}>
        {reactions.map((emoji, index) => <motion.button key={emoji} type="button" className={styles.emoji} aria-label={labels.reactWith(emoji)} data-emoji-index={index} tabIndex={index === active ? 0 : -1}
          initial={reduced ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ ...POP, delay: reduced ? 0 : index * motionTokens.stagger.item }}
          onFocus={() => setActive(index)} onClick={() => onPick(emoji)}>{emoji}</motion.button>)}
        {more && <button type="button" className={styles.emoji} aria-label={labels.moreEmoji} title={labels.moreEmoji} aria-expanded={!!full} onClick={openFull}><Plus size={17} strokeWidth={1.75} /></button>}
      </motion.div>}
    </AnimatePresence>
    {open && full && more && createPortal(
      <div ref={fullRef} className={styles.full} style={{ top: full.top, left: full.left }} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); triggerRef.current?.focus(); } }}>
        {more(onPick)}
      </div>, document.body)}
  </div>;
}

/** Batavia patch: draws "@Name" for the given names as a mention, the rest as plain text. Longer names first, so "@Claude Code" wins over "@Claude". */
export function highlightMentions(text: string, names: string[], className: string = styles.mention!): ReactNode {
  const sorted = [...names].sort((a, b) => b.length - a.length).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!sorted.length) return text;
  const parts = text.split(new RegExp("(@(?:" + sorted.join("|") + "))(?![\\p{L}\\p{N}_])", "giu"));
  return parts.map((part, i) => i % 2 ? <span key={i} className={className}>{part}</span> : part);
}

export default ChatThread;
