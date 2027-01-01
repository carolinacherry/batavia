import { useEffect, useId, useState, type Ref } from "react";
import { api } from "../lib/api";
import styles from "./compose.module.css";

interface Person { name?: string; email: string }

/** The address being typed: whatever follows the last comma, semicolon or space. */
const lastToken = (value: string) => /[^,;\s]*$/.exec(value)?.[0] ?? "";

/**
 * To, Cc or Bcc: a plain address field that suggests people as you type, as Gmail does. Arrow keys move, Enter or Tab picks,
 * Esc closes the list without closing the compose window.
 */
export function RecipientField({ id, value, onChange, inputRef, autoFocus }: { id: string; value: string; onChange: (value: string) => void; inputRef?: Ref<HTMLInputElement>; autoFocus?: boolean }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const token = lastToken(value);

  useEffect(() => {
    if (!open || !token) { setPeople([]); return; }
    let stale = false;
    const timer = window.setTimeout(() => {
      api.get<Person[]>("/people?q=" + encodeURIComponent(token)).then(list => { if (!stale) { setPeople(list); setActive(0); } }).catch(() => {});
    }, 80);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [token, open]);

  const shown = open && people.length > 0;
  const pick = (p: Person) => { onChange(value.slice(0, value.length - token.length) + p.email + ", "); setPeople([]); };

  return (
    <div className={styles.recipient}>
      <input id={id} ref={inputRef} className={styles.field} value={value} autoFocus={autoFocus} autoComplete="off" spellCheck={false}
        role="combobox" aria-expanded={shown} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={shown ? listId + "-" + active : undefined}
        onChange={e => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={e => {
          if (!shown) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setActive(i => (i + (e.key === "ArrowDown" ? 1 : people.length - 1)) % people.length); }
          else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(people[active]!); }
          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
        }} />
      {shown && (
        <ul id={listId} role="listbox" aria-label="Suggestions" className={styles.suggestions}>
          {people.map((p, i) => (
            // mousedown, not click: the field keeps focus, so the list doesn't close before the pick lands.
            <li key={p.email} id={listId + "-" + i} role="option" aria-selected={i === active} className={styles.suggestion}
              onMouseDown={e => { e.preventDefault(); pick(p); }} onMouseEnter={() => setActive(i)}>
              <span className={styles.suggestionName}>{p.name ?? p.email}</span>
              {p.name && <span className={styles.suggestionEmail}>{p.email}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
