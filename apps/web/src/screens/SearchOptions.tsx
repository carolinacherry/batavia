import { useState } from "react";
import { PopoverAnchor } from "@radix-ui/react-popover";
import { SlidersHorizontal } from "lucide-react";
import { formatSearch, parseSearch, type MailSearch } from "@batavia/core/search-query";
import { Button } from "@/components/arc/button/button";
import { DatePicker } from "@/components/arc/date-picker/date-picker";
import { Input } from "@/components/arc/input/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import { Select } from "@/components/arc/select/select";
import { Switch } from "@/components/arc/switch/switch";
import styles from "./search-options.module.css";

type Unit = "MB" | "KB" | "B";
const UNIT: Record<Unit, number> = { MB: 1024 ** 2, KB: 1024, B: 1 };
type Form = { from: string; to: string; subject: string; words: string; not: string; sizeIs: "larger" | "smaller"; size: string; unit: Unit; after?: Date; before?: Date; where: "folder" | "anywhere"; files: boolean };

/** The panel's fields for the search text as it stands, so opening it on a typed search shows that search. */
function toForm(s: MailSearch): Form {
  const bytes = s.minSize ?? s.maxSize;
  const unit: Unit = bytes === undefined || bytes % UNIT.MB === 0 ? "MB" : bytes % UNIT.KB === 0 ? "KB" : "B";
  return {
    from: s.from ?? "", to: s.to ?? "", subject: s.subject ?? "", words: s.text ?? "", not: (s.not ?? []).join(" "),
    sizeIs: s.maxSize !== undefined && s.minSize === undefined ? "smaller" : "larger", size: bytes === undefined ? "" : String(bytes / UNIT[unit]), unit,
    after: s.after ? new Date(s.after) : undefined, before: s.before ? new Date(s.before) : undefined,
    where: s.anywhere ? "anywhere" : "folder", files: !!s.hasAttachment,
  };
}

function toSearch(f: Form): MailSearch {
  const size = Number(f.size), bytes = f.size.trim() && Number.isFinite(size) && size >= 0 ? Math.round(size * UNIT[f.unit]) : undefined;
  const not = f.not.split(/\s+/).filter(Boolean);
  return {
    ...(f.from.trim() && { from: f.from.trim() }), ...(f.to.trim() && { to: f.to.trim() }), ...(f.subject.trim() && { subject: f.subject.trim() }),
    ...(f.words.trim() && { text: f.words.trim() }), ...(not.length && { not }),
    ...(bytes !== undefined && (f.sizeIs === "larger" ? { minSize: bytes } : { maxSize: bytes })),
    ...(f.after && { after: f.after.toISOString() }), ...(f.before && { before: f.before.toISOString() }),
    ...(f.files && { hasAttachment: true }), ...(f.where === "anywhere" && { anywhere: true }),
  };
}

/**
 * Mail search across the top of the mail screen, as wide as the screen allows and not held to the list column. The options
 * panel opens under the whole bar and writes the same operators someone can type (from:, subject:, has:attachment…).
 */
export function MailSearchBar({ query, onQueryChange, folder, children }: { query: string; onQueryChange: (query: string) => void; folder: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form>(() => toForm({}));
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm(f => ({ ...f, [key]: value }));
  const text = (key: "from" | "to" | "subject" | "words" | "not" | "size") => ({ value: form[key], onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(key, e.target.value) });

  return (
    <div className={styles.bar}>
      <Popover open={open} onOpenChange={next => { if (next) setForm(toForm(parseSearch(query))); setOpen(next); }}>
        <PopoverAnchor asChild>
          <div className={styles.row}>
            {children}
            <PopoverTrigger asChild>
              <Button variant="ghost" size="sm" aria-label="Search options" data-active={open || undefined} className={styles.trigger}><SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" /></Button>
            </PopoverTrigger>
          </div>
        </PopoverAnchor>
        <PopoverContent align="start" sideOffset={4} className={styles.panel} aria-label="Search options">
          <form className={styles.form} onSubmit={e => { e.preventDefault(); onQueryChange(formatSearch(toSearch(form))); setOpen(false); }}>
            <Input label="From" {...text("from")} autoFocus />
            <Input label="To" {...text("to")} />
            <Input label="Subject" {...text("subject")} />
            <Input label="Has the words" {...text("words")} />
            <Input label="Doesn't have" {...text("not")} />
            <div role="group" aria-label="Size">
              <span className={styles.label}>Size</span>
              <div className={styles.size}>
                <Select label="Size is" value={form.sizeIs} onValueChange={v => set("sizeIs", v as Form["sizeIs"])} options={[{ value: "larger", label: "Greater than" }, { value: "smaller", label: "Less than" }]} />
                <Input label="Amount" inputMode="decimal" {...text("size")} />
                <Select label="Unit" value={form.unit} onValueChange={v => set("unit", v as Unit)} options={[{ value: "MB", label: "MB" }, { value: "KB", label: "KB" }, { value: "B", label: "Bytes" }]} />
              </div>
            </div>
            <div role="group" aria-label="Date">
              <span className={styles.label}>Date</span>
              <div className={styles.dates}>
                <DatePicker label="After" placeholder="After" value={form.after} onChange={d => set("after", d)} showToday />
                <DatePicker label="Before" placeholder="Before" value={form.before} onChange={d => set("before", d)} showToday />
              </div>
            </div>
            <Select label="Search" value={form.where} onValueChange={v => set("where", v as Form["where"])} options={[{ value: "folder", label: folder }, { value: "anywhere", label: "All mail" }]} />
            <div className={styles.actions}>
              <span className={styles.files}><Switch label="Has attachment" checked={form.files} onCheckedChange={v => set("files", v)} /></span>
              <Button type="button" variant="ghost" onClick={() => setForm(toForm({}))}>Clear</Button>
              <Button type="submit">Search</Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
    </div>
  );
}
