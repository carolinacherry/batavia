import { useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Input } from "@/components/arc/input/input";
import { Switch } from "@/components/arc/switch/switch";
import { describeActions, describeCriteria, hasActions, hasCriteria, type MailFilter } from "@batavia/core/filters";
import { api, type Mailbox } from "../lib/api";
import { changed, useData } from "../lib/live";
import { showToast } from "../lib/toast";
import styles from "./filters.module.css";

type Draft = Omit<MailFilter, "id"> & { id?: string };

/** Labels by full path ("Clients/Acme"), for the label menu and the list. */
function labelPaths(mailboxes: Mailbox[]) {
  const byId = new Map(mailboxes.map(m => [m.id, m]));
  const path = (m: Mailbox): string => m.parentId && byId.get(m.parentId) ? path(byId.get(m.parentId)!) + "/" + m.name : m.name;
  return mailboxes.filter(m => !m.role).map(m => ({ id: m.id, path: path(m) })).sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Gmail's filters: mail matching a sender, a recipient, words or a size is labelled, archived, starred, marked read or
 * deleted as it arrives. They run on the mail server, so they work while Batavia is closed. `start` opens straight
 * on a new filter, as "Filter messages like this" does.
 */
export function FiltersDialog({ open, onOpenChange, mailboxes, start }: { open: boolean; onOpenChange: (open: boolean) => void; mailboxes: Mailbox[]; start?: Draft }) {
  const list = useData<{ filters: MailFilter[] }>("/filters");
  const [draft, setDraft] = useState<Draft | null>(start ?? null);
  const labels = labelPaths(mailboxes);
  const labelName = (id: string) => labels.find(l => l.id === id)?.path ?? "a deleted label";

  const remove = async (f: MailFilter) => {
    await api.post("/filters/" + f.id + "/delete", {});
    list.reload(); changed();
    showToast({ title: "Filter deleted", description: describeCriteria(f) });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={draft ? (draft.id ? "Edit filter" : "New filter") : "Filters"} className={styles.dialog}>
        {draft
          ? <FilterForm draft={draft} labels={labels} onCancel={() => start && !draft.id ? onOpenChange(false) : setDraft(null)}
              onSaved={() => { list.reload(); changed(); if (start && !draft.id) onOpenChange(false); else setDraft(null); }} />
          : (
            <div className={styles.listWrap}>
              {list.data?.filters.length ? (
                <ul className={styles.list}>
                  {list.data.filters.map(f => (
                    <li key={f.id} className={styles.row}>
                      <button type="button" className={styles.rowMain} onClick={() => setDraft(f)}>
                        <span className={styles.criteria}>{describeCriteria(f)}</span>
                        <span className={styles.actions}>{describeActions(f, labelName)}</span>
                      </button>
                      <button type="button" className={styles.iconButton} aria-label={"Edit filter " + describeCriteria(f)} onClick={() => setDraft(f)}><Pencil size={15} strokeWidth={1.75} /></button>
                      <button type="button" className={styles.iconButton} aria-label={"Delete filter " + describeCriteria(f)} onClick={() => void remove(f)}><Trash2 size={15} strokeWidth={1.75} /></button>
                    </li>
                  ))}
                </ul>
              ) : list.data ? <p className={styles.empty}>No filters yet. Try one for newsletters or receipts.</p> : <p className={styles.empty}>Loading…</p>}
              <div className={styles.footer}>
                <Button type="button" variant="secondary" onClick={() => setDraft({})}><Plus size={15} strokeWidth={1.75} aria-hidden="true" />New filter</Button>
              </div>
            </div>
          )}
      </DialogContent>
    </Dialog>
  );
}

function FilterForm({ draft, labels, onCancel, onSaved }: { draft: Draft; labels: { id: string; path: string }[]; onCancel: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Draft>(draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<Draft>) => setF(x => ({ ...x, ...patch }));
  // Conversations already here that it would catch, counted as the criteria change (a moment after typing stops).
  const [matches, setMatches] = useState(0);
  const [applyExisting, setApplyExisting] = useState(false);
  // Size as Gmail asks for it: larger or smaller than a number of MB or KB; stored as bytes.
  const [sizeOp, setSizeOp] = useState<"over" | "under">(f.sizeUnder ? "under" : "over");
  const [sizeUnit, setSizeUnit] = useState<"MB" | "KB">((f.sizeOver ?? f.sizeUnder ?? 1_000_000) >= 1_000_000 ? "MB" : "KB");
  const [sizeText, setSizeText] = useState(() => { const b = f.sizeOver ?? f.sizeUnder; return b ? String(+(b / ((b >= 1_000_000) ? 1_000_000 : 1000)).toFixed(1)) : ""; });
  useEffect(() => {
    const n = Number(sizeText), bytes = sizeText.trim() && n > 0 ? Math.round(n * (sizeUnit === "MB" ? 1_000_000 : 1000)) : undefined;
    set(sizeOp === "over" ? { sizeOver: bytes, sizeUnder: undefined } : { sizeUnder: bytes, sizeOver: undefined });
  }, [sizeOp, sizeUnit, sizeText]);
  const criteria = { from: f.from?.trim(), to: f.to?.trim(), subject: f.subject?.trim(), hasWords: f.hasWords?.trim(), doesntHave: f.doesntHave?.trim(), sizeOver: f.sizeOver, sizeUnder: f.sizeUnder };
  const criteriaKey = JSON.stringify(criteria);
  useEffect(() => {
    if (!hasCriteria(f)) { setMatches(0); return; }
    let live = true;
    const timer = window.setTimeout(() => {
      const q = new URLSearchParams(Object.entries(criteria).flatMap(([k, v]) => v ? [[k, String(v)]] : []));
      api.get<{ threads: number }>("/filters/matches?" + q).then(r => { if (live) setMatches(r.threads); }, () => { if (live) setMatches(0); });
    }, 350);
    return () => { live = false; window.clearTimeout(timer); };
  }, [criteriaKey]);

  const save = async () => {
    if (!hasCriteria(f)) { setError("Add at least one thing to match: a sender, a recipient, words or a size."); return; }
    if (!hasActions(f)) { setError("Choose at least one thing to do."); return; }
    setBusy(true); setError(null);
    try {
      const saved = await api.post<{ applied?: number }>("/filters", { ...f, ...Object.fromEntries(Object.entries(criteria).map(([k, v]) => [k, v || undefined])), applyExisting: applyExisting && matches > 0 });
      const n = saved.applied ?? 0;
      showToast({ title: f.id ? "Filter saved" : "Filter created", description: n ? "Applied to " + n + " conversation" + (n === 1 ? "" : "s") + ", and to new mail from now on." : "It applies to new mail from now on." });
      onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };

  return (
    <form className={styles.form} onSubmit={e => { e.preventDefault(); void save(); }}>
      <div className={styles.fields}>
        <div className={styles.pair}>
          <Input label="From" value={f.from ?? ""} placeholder="name@example.com" maxLength={200} onChange={e => set({ from: e.target.value })} autoFocus={!f.from} />
          <Input label="To" value={f.to ?? ""} placeholder="team@example.com" maxLength={200} onChange={e => set({ to: e.target.value })} />
        </div>
        <Input label="Subject contains" value={f.subject ?? ""} placeholder="invoice" maxLength={200} onChange={e => set({ subject: e.target.value })} />
        <div className={styles.pair}>
          <Input label="Has the words" value={f.hasWords ?? ""} placeholder="unsubscribe" maxLength={200} onChange={e => set({ hasWords: e.target.value })} />
          <Input label="Doesn’t have" value={f.doesntHave ?? ""} placeholder="receipt" maxLength={200} onChange={e => set({ doesntHave: e.target.value })} />
        </div>
        <div className={styles.sizeRow} role="group" aria-label="Size">
          <span className={styles.sizeLabel}>Size</span>
          <DropdownMenu label={sizeOp === "over" ? "Larger than" : "Smaller than"} items={[{ label: "Larger than", onSelect: () => setSizeOp("over") }, { label: "Smaller than", onSelect: () => setSizeOp("under") }]} />
          <span className={styles.sizeBox}><Input label="Size amount" inputMode="decimal" value={sizeText} placeholder="Any" maxLength={6} onChange={e => setSizeText(e.target.value.replace(/[^\d.]/g, ""))} /></span>
          <DropdownMenu label={sizeUnit} items={[{ label: "MB", onSelect: () => setSizeUnit("MB") }, { label: "KB", onSelect: () => setSizeUnit("KB") }]} />
        </div>
      </div>
      <p className={styles.section}>When it arrives</p>
      <div className={styles.switches}>
        <Switch label="Skip the Inbox" checked={!!f.skipInbox && !f.trash} disabled={!!f.trash} onCheckedChange={v => set({ skipInbox: v })} />
        <Switch label="Mark as read" checked={!!f.markRead} onCheckedChange={v => set({ markRead: v })} />
        <Switch label="Star it" checked={!!f.star} onCheckedChange={v => set({ star: v })} />
        <div className={styles.labelRow}>
          <Switch label="Apply a label" checked={!!f.label && !f.trash} disabled={!!f.trash || !labels.length} onCheckedChange={v => set({ label: v ? labels[0]?.id : undefined })} />
          {f.label && !f.trash && (
            <DropdownMenu align="end" label={labels.find(l => l.id === f.label)?.path ?? "Choose a label"} items={labels.map(l => ({ label: l.path, onSelect: () => set({ label: l.id }) }))} />
          )}
        </div>
        <Switch label="Delete it" checked={!!f.trash} onCheckedChange={v => set({ trash: v })} />
      </div>
      {matches > 0 && (
        <div className={styles.existing}>
          <Switch label={"Also apply to " + matches + " matching conversation" + (matches === 1 ? "" : "s")} checked={applyExisting} onCheckedChange={setApplyExisting} />
        </div>
      )}
      {!labels.length && <p className={styles.hint}>Create a label in the sidebar to file mail into it.</p>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.footer}>
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={busy}>{f.id ? "Save" : "Create filter"}</Button>
      </div>
    </form>
  );
}
