import { Check, Loader2, Maximize2, Minimize2, Minus, MoreVertical, Paperclip, Tag, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/arc/rich-text-editor/rich-text-editor";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import { api, type Bootstrap } from "../lib/api";
import { onCompose, type ComposeDraft } from "../lib/compose";
import { changed } from "../lib/live";
import { showToast } from "../lib/toast";
import { holdSend, UNDO_SEND_MS } from "../lib/undo-send";
import { readStored, writeStored } from "../lib/persist";
import styles from "./compose.module.css";
import { SendButton } from "./SendButton";
import { FormatBar } from "./FormatBar";
import { signatureHtml } from "./Signature";
import { RecipientField } from "./RecipientField";

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
/** A file picked for this message: uploading until it has a blobId, or failed with a reason. */
type Picked = { key: string; name: string; size: number; type: string; blobId?: string; error?: string };
const MAX_TOTAL = 25 * 1024 * 1024;
const fileSize = (n: number) => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1024 / 1024).toFixed(1) + " MB";

const parse = (raw: string) => raw.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** One compose window's draft on the server: saves run one after another, and the id moves to each new copy. */
// saving: a save has been sent. Its id only arrives when it finishes, so closing mid-save must still count it as kept.
type DraftSession = { id: string | null; chain: Promise<void>; dirty: boolean; saving: boolean };
const newSession = (id: string | null = null): DraftSession => ({ id, chain: Promise.resolve(), dirty: false, saving: false });
const SAVE_AFTER_MS = 1200;
/** Prefilled plain text (a forward) as editor HTML: blank lines split paragraphs, single newlines stay line breaks. */
const textToHtml = (text: string) => text.split(/\n{2,}/).map(p => "<p>" + escape(p).replace(/\n/g, "<br>") + "</p>").join("");

/** What a window tells the dock: whether it's showing, its size, and the draft it is saving to. */
type WindowState = { open: boolean; size: "docked" | "minimized" | "full"; draftId: string | null };
/** A request from the dock to one window, counted so the same request can be made twice. */
type Command = { n: number; kind: "focus" | "minimize" | "close" };
/** Widths in the dock, gap included (compose.module.css): an open window and one folded to its title bar. */
const DOCKED_W = 572, MINIMIZED_W = 312;

/**
 * Every compose window, as in Gmail: each New email opens another on the right, and when the screen is full the
 * oldest fold to their title bars, then close to Drafts. Reopening a draft that is already open brings its window forward. A closed window stays mounted (hidden) so Undo send and Undo discard can
 * put it back.
 */
export function ComposeDock({ boot, onSent }: { boot: Bootstrap | null; onSent: (to: string[]) => void }) {
  const [wins, setWins] = useState<{ key: string; draft: ComposeDraft; command?: Command }[]>([]);
  const states = useRef(new Map<string, WindowState>());
  const command = (key: string, kind: Command["kind"]) => setWins(ws => ws.map(w => w.key === key ? { ...w, command: { n: (w.command?.n ?? 0) + 1, kind } } : w));
  useEffect(() => onCompose(draft => {
    const showing = [...states.current].filter(([, s]) => s.open);
    const same = draft.draftId ? showing.find(([, s]) => s.draftId === draft.draftId) : undefined;
    if (same) return command(same[0], "focus");
    // Make room for the new window, oldest first: fold open windows to their title bars, then close folded ones
    // (closing saves to Drafts). A full-size window floats above the dock and takes no room in it.
    const room = window.innerWidth - 24;
    const docked = showing.filter(([, s]) => s.size === "docked").map(([k]) => k);
    const folded = showing.filter(([, s]) => s.size === "minimized").map(([k]) => k);
    let need = (docked.length + 1) * DOCKED_W + folded.length * MINIMIZED_W;
    for (const key of docked) { if (need <= room) break; command(key, "minimize"); need -= DOCKED_W - MINIMIZED_W; folded.push(key); }
    for (const [key] of showing) { if (need <= room) break; if (folded.includes(key)) { command(key, "close"); need -= MINIMIZED_W; } }
    setWins(ws => [...ws, { key: crypto.randomUUID(), draft }]);
  }), []);
  return (
    <div className={styles.dock}>
      {wins.map(w => <ComposeWindow key={w.key} boot={boot} onSent={onSent} draft={w.draft} command={w.command} onState={s => { states.current.set(w.key, s); }} />)}
    </div>
  );
}

/**
 * One compose window, docked bottom right. It never blocks the app: you can read, search and switch threads while
 * writing. Minimize collapses it to its title bar; full size gives it most of the screen. Cmd+Enter sends.
 */
function ComposeWindow({ boot, onSent, draft, command, onState }: { boot: Bootstrap | null; onSent: (to: string[]) => void; draft: ComposeDraft; command?: Command; onState: (s: WindowState) => void }) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState<"docked" | "minimized" | "full">("docked");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState<string | null>(null);
  const [bcc, setBcc] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [files, setFiles] = useState<Picked[]>([]);
  const [plain, setPlain] = useState(false);
  const [labelId, setLabelId] = useState<string | null>(null);
  const [fullByDefault, setFullByDefault] = useState(() => readStored("local", "compose.full", false, v => typeof v === "boolean"));
  const [initial, setInitial] = useState("");
  const [session, setSession] = useState(0);
  // The compose listener is registered once; read the latest bootstrap (signature) through a ref.
  const bootRef = useRef(boot);
  bootRef.current = boot;
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const editor = useRef<RichTextEditorHandle>(null);
  // One key per message, kept across retries, so a send that timed out but went through is never sent again.
  const sendKey = useRef(crypto.randomUUID());
  // Saved to Drafts on the mail server a moment after each change, so a closed tab or a reload loses nothing.
  const sess = useRef<DraftSession>(newSession());
  const saveTimer = useRef<number | undefined>(undefined);
  const [saveState, setSaveState] = useState<"saving" | "saved" | "failed" | "unreachable" | null>(null);
  const [edits, setEdits] = useState(0);
  const touch = () => { sess.current.dirty = true; setEdits(n => n + 1); };

  const reset = () => { window.clearTimeout(saveTimer.current); sess.current = newSession(); setSaveState(null); setEdits(0); sendKey.current = crypto.randomUUID(); setFiles([]); setPlain(false); setLabelId(null); setTo(""); setCc(null); setBcc(null); setSubject(""); editor.current?.clear(); setError(null); };
  useEffect(() => {
    reset();
    if (draft.draftId) sess.current = newSession(draft.draftId);
    setTo(draft.to ?? ""); setSubject(draft.subject ?? "");
    if (draft.cc) setCc(draft.cc);
    if (draft.bcc) setBcc(draft.bcc);
    if (draft.attachments?.length) setFiles(draft.attachments.map(a => ({ key: crypto.randomUUID(), name: a.name, size: a.size, type: a.type, blobId: a.blobId })));
    setOpen(true); setSize(readStored("local", "compose.full", false, v => typeof v === "boolean") ? "full" : "docked");
    // The signature goes under the empty first line, above a forwarded message, as in Gmail. The editor remounts with
    // this as its starting content (setting it after mount races the editor's own setup and is wiped). A reopened
    // draft already has its signature.
    setInitial(draft.html ?? signatureHtml(bootRef.current?.signature) + (draft.body ? textToHtml(draft.body) : ""));
    setSession(n => n + 1);
    requestAnimationFrame(() => (draft.to ? editor.current : toRef.current)?.focus());
  }, []);
  useEffect(() => {
    if (command?.kind === "minimize") setSize(s => s === "docked" ? "minimized" : s);
    if (command?.kind === "focus") { setSize(s => s === "minimized" ? "docked" : s); requestAnimationFrame(() => editor.current?.focus()); }
    if (command?.kind === "close") close();
  }, [command?.n]);
  useEffect(() => onState({ open, size, draftId: sess.current.id }));

  const home = boot?.owner.email.split("@")[1]?.toLowerCase();
  const labels = (boot?.mailboxes ?? []).filter(m => m.id.startsWith("label-"));
  const all = [...parse(to), ...parse(cc ?? ""), ...parse(bcc ?? "")];
  const outside = boot && !boot.outbound ? all.filter(r => EMAIL.test(r) && r.split("@")[1]?.toLowerCase() !== home) : [];
  type Snapshot = { to: string; cc: string | null; bcc: string | null; subject: string; files: Picked[]; plain: boolean; labelId: string | null; html: string; text: string };
  const snapshot = (): Snapshot => ({ to, cc, bcc, subject, files, plain, labelId, html: editor.current?.getHTML() ?? "", text: editor.current?.getText() ?? "" });
  /** Queues a save of what the window holds; each save replaces the copy before it. */
  const persist = (s: DraftSession, snap: Snapshot) => {
    s.dirty = false;
    s.saving = true;
    s.chain = s.chain.then(async () => {
      try {
        const saved = await api.post<{ id: string }>("/drafts", { replaceId: s.id ?? undefined, to: parse(snap.to), cc: parse(snap.cc ?? ""), bcc: parse(snap.bcc ?? ""), subject: snap.subject,
          html: snap.plain ? textToHtml(snap.text) : snap.html, attachments: snap.files.filter(f => f.blobId).map(f => ({ blobId: f.blobId!, name: f.name, type: f.type || "application/octet-stream" })) });
        s.id = saved.id;
        if (s === sess.current) setSaveState("saved");
        changed();
      // fetch throws a TypeError when nothing answered: the Mac is asleep or the connection dropped.
      } catch (e) { s.dirty = true; if (s === sess.current) setSaveState(e instanceof TypeError ? "unreachable" : "failed"); }
    });
    return s.chain;
  };
  useEffect(() => {
    if (!open || !edits) return;
    setSaveState("saving");
    const s = sess.current;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { if (s === sess.current && s.dirty) void persist(s, snapshot()); }, SAVE_AFTER_MS);
  }, [edits]);
  // Closing keeps the draft (saving the last changes first), as in Gmail.
  const close = () => {
    window.clearTimeout(saveTimer.current);
    const s = sess.current;
    if (s.dirty) void persist(s, snapshot());
    const kept = s.dirty || s.saving || !!s.id;
    setOpen(false); reset();
    if (kept) showToast({ title: "Saved to Drafts" });
  };
  // The trash button: the draft goes, with Undo to bring it back as it was.
  const discard = () => {
    window.clearTimeout(saveTimer.current);
    const s = sess.current, snap = snapshot(), had = s.dirty || !!s.id;
    setOpen(false); reset();
    if (!had) return;
    void s.chain.then(() => s.id ? api.post("/drafts/" + s.id + "/delete") : undefined).then(() => changed(), () => {});
    showToast({ title: "Draft discarded", action: { label: "Undo", onClick: () => {
      setTo(snap.to); setCc(snap.cc); setBcc(snap.bcc); setSubject(snap.subject); setFiles(snap.files); setPlain(snap.plain); setLabelId(snap.labelId);
      setInitial(snap.html); setSession(n => n + 1); setOpen(true);
      sess.current = newSession(); touch();
    } } });
  };

  // Files upload as soon as they are picked, so Send only has to wait for the last one.
  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const file of Array.from(list)) {
      const key = crypto.randomUUID();
      total += file.size;
      if (total > MAX_TOTAL) { setFiles(fs => [...fs, { key, name: file.name, size: file.size, type: file.type, error: "Over 25 MB in total" }]); continue; }
      setFiles(fs => [...fs, { key, name: file.name, size: file.size, type: file.type }]);
      touch();
      fetch("/api/ui/uploads", { method: "POST", headers: { "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name) }, body: file })
        .then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? "Upload failed"); return j as { blobId: string; type: string }; })
        .then(j => { setFiles(fs => fs.map(f => f.key === key ? { ...f, blobId: j.blobId, type: j.type } : f)); touch(); })
        .catch(e => setFiles(fs => fs.map(f => f.key === key ? { ...f, error: e instanceof Error ? e.message : "Upload failed" } : f)));
    }
  };
  const uploading = files.some(f => !f.blobId && !f.error);

  const send = async () => {
    const bad = all.filter(r => !EMAIL.test(r));
    if (!parse(to).length) return setError("Add who it goes to.");
    if (bad.length) return setError("Check " + bad.join(", ") + ".");
    const body = editor.current?.getText().trim() ?? "";
    if (uploading) return setError("Wait for the files to finish uploading.");
    if (files.some(f => f.error)) return setError("Remove the files that did not upload.");
    const list = (raw: string | null) => parse(raw ?? "").map(email => ({ email }));
    const html = editor.current?.getHTML() ?? "";
    const kept = { to, cc, bcc, subject, files, plain, labelId, html, key: sendKey.current, size, session: sess.current };
    const payload = { to: list(to), cc: list(cc), bcc: list(bcc), subject: subject.trim() || "(no subject)", body, html: plain ? undefined : html, idempotencyKey: kept.key,
      attachments: files.map(f => ({ blobId: f.blobId!, name: f.name, type: f.type || "application/octet-stream" })) };
    // Puts the message back in the window as it was, for Undo or after a failed send.
    const reopen = (why?: string) => {
      setTo(kept.to); setCc(kept.cc); setBcc(kept.bcc); setSubject(kept.subject); setFiles(kept.files); setPlain(kept.plain); setLabelId(kept.labelId);
      sendKey.current = kept.key; setInitial(kept.html); setSession(n => n + 1); setError(why ?? null); setSize(kept.size); setOpen(true);
      sess.current = kept.session;
    };
    const deliver = async () => {
      try {
        // The last save finishes first, so the server deletes the draft this was written in, not an older copy.
        await kept.session.chain;
        const sent = await api.post<{ threadId: string }>("/send", { ...payload, draftId: kept.session.id ?? undefined });
        if (kept.labelId) await api.post("/threads/" + sent.threadId + "/labels", { add: [kept.labelId] });
        changed(); onSent(parse(kept.to));
      } catch (e) { reopen(e instanceof Error ? e.message : String(e)); }
    };
    window.clearTimeout(saveTimer.current); kept.session.dirty = false;
    setOpen(false); reset();
    const cancel = holdSend(() => void deliver());
    showToast({ title: "Sending", description: "To " + parse(kept.to).join(", "), duration: UNDO_SEND_MS, action: { label: "Undo", onClick: () => { cancel(); reopen(); } } });
  };

  if (!open) return null;
  const title = subject.trim() || "New email";
  const toggleMin = () => setSize(s => s === "minimized" ? "docked" : "minimized");
  return (
    <section className={styles.window} role="dialog" aria-modal="false" aria-label={title} data-size={size} data-dragging={dragging || undefined}
      onDragOver={e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); } }}>
      <header className={styles.bar}>
        <button type="button" className={styles.barTitle} onClick={toggleMin}>{title}</button>
        <Tooltip content={size === "minimized" ? "Expand" : "Minimize"}>
          <button type="button" className={styles.barButton} aria-label={size === "minimized" ? "Expand" : "Minimize"} onClick={toggleMin}><Minus size={16} strokeWidth={1.75} /></button>
        </Tooltip>
        <Tooltip content={size === "full" ? "Exit full size" : "Full size"}>
          <button type="button" className={styles.barButton} aria-label={size === "full" ? "Exit full size" : "Full size"} onClick={() => setSize(s => s === "full" ? "docked" : "full")}>
            {size === "full" ? <Minimize2 size={14} strokeWidth={1.75} /> : <Maximize2 size={14} strokeWidth={1.75} />}
          </button>
        </Tooltip>
        <Tooltip content="Close">
          <button type="button" className={styles.barButton} aria-label="Close" onClick={close}><X size={16} strokeWidth={1.75} /></button>
        </Tooltip>
      </header>
      {size !== "minimized" && (
        <form className={styles.form} onSubmit={e => { e.preventDefault(); void send(); }}
          onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); void send(); } }}>
          <div className={styles.row}>
            <label className={styles.rowLabel} htmlFor="compose-to">To</label>
            <RecipientField id="compose-to" inputRef={toRef} value={to} onChange={v => { setTo(v); touch(); }} />
            <span className={styles.rowLinks}>
              {cc === null && <button type="button" className={styles.link} onClick={() => setCc("")}>Cc</button>}
              {bcc === null && <button type="button" className={styles.link} onClick={() => setBcc("")}>Bcc</button>}
            </span>
          </div>
          {cc !== null && (
            <div className={styles.row}>
              <label className={styles.rowLabel} htmlFor="compose-cc">Cc</label>
              <RecipientField id="compose-cc" value={cc} onChange={v => { setCc(v); touch(); }} autoFocus />
            </div>
          )}
          {bcc !== null && (
            <div className={styles.row}>
              <label className={styles.rowLabel} htmlFor="compose-bcc">Bcc</label>
              <RecipientField id="compose-bcc" value={bcc} onChange={v => { setBcc(v); touch(); }} autoFocus />
            </div>
          )}
          <div className={styles.row}>
            <input className={styles.field} value={subject} onChange={e => { setSubject(e.target.value); touch(); }} placeholder="Subject" aria-label="Subject" maxLength={200} />
          </div>
          {/* Select text for bold, italic, strikethrough, code and links; type "- ", "1. " or "> " for lists and quotes. */}
          {/* Typing and pasting bubble an input event; opening the window doesn't, so it saves nothing. */}
          <div className={styles.bodyWrap} onInput={touch}>
          <RichTextEditor selectionToolbar={false} key={session} defaultValue={initial || undefined} ref={editor} className={styles.body} placeholder="" blockHint="" aria-label="Message" />
          </div>
          {(outside.length > 0 || error) && (
            <p className={outside.length ? styles.note : styles.error} role={error ? "alert" : undefined}>
              {error ?? "Sending outside " + home + " is not set up yet, so " + outside.join(", ") + " would not receive this."}
            </p>
          )}
          {files.length > 0 && (
            <ul className={styles.files} aria-label="Attached files">
              {files.map(f => (
                <li key={f.key} className={styles.file} data-error={f.error ? true : undefined} title={f.error}>
                  {!f.blobId && !f.error ? <Loader2 size={14} strokeWidth={1.75} className={styles.spin} aria-label="Uploading" /> : <Paperclip size={14} strokeWidth={1.75} aria-hidden="true" />}
                  <span className={styles.fileName}>{f.name}</span>
                  <span className={styles.fileSize}>{f.error ?? fileSize(f.size)}</span>
                  <button type="button" className={styles.fileRemove} aria-label={"Remove " + f.name} onClick={() => { setFiles(fs => fs.filter(x => x.key !== f.key)); touch(); }}><X size={14} strokeWidth={1.75} /></button>
                </li>
              ))}
            </ul>
          )}
          {!plain && <FormatBar editor={editor} />}
          <footer className={styles.actions}>
            <SendButton type="submit" busy={uploading} disabled={outside.length > 0} />
            <Tooltip content="Attach files">
              <button type="button" className={styles.barButton} aria-label="Attach files" onClick={() => fileInput.current?.click()}><Paperclip size={16} strokeWidth={1.75} /></button>
            </Tooltip>
            <DropdownMenu align="start" iconOnly label="More options" icon={<MoreVertical size={16} strokeWidth={1.75} />} items={[
              { label: "Default to full size", icon: fullByDefault ? <Check size={16} strokeWidth={1.75} /> : <span />, onSelect: () => { const next = !fullByDefault; setFullByDefault(next); writeStored("local", "compose.full", next); if (next) setSize("full"); } },
              { label: "Plain text mode", icon: plain ? <Check size={16} strokeWidth={1.75} /> : <span />, onSelect: () => setPlain(p => !p) },
              ...labels.map((l, i) => ({ label: "Label: " + l.name, separatorBefore: i === 0, icon: labelId === l.id ? <Check size={16} strokeWidth={1.75} /> : <Tag size={16} strokeWidth={1.75} />, onSelect: () => setLabelId(id => id === l.id ? null : l.id) })),
            ]} />
            {labelId && <span className={styles.chosenLabel}>{labels.find(l => l.id === labelId)?.name}</span>}
            <input ref={fileInput} type="file" multiple hidden onChange={e => { addFiles(e.target.files); e.target.value = ""; }} />
            <span className={styles.from}>
              {saveState && <span className={styles.saved} data-state={saveState} aria-live="polite">{saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : saveState === "unreachable" ? "Not saved, can’t reach your Mac" : "Couldn’t save"}</span>}
              From {boot?.owner.email}
            </span>
            <Tooltip content="Discard draft">
              <button type="button" className={styles.barButton} aria-label="Discard draft" onClick={discard}><Trash2 size={16} strokeWidth={1.75} /></button>
            </Tooltip>
          </footer>
        </form>
      )}
    </section>
  );
}
