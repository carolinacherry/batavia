import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ALargeSmall, Baseline, Bold, Italic, Link, List, ListOrdered, RemoveFormatting, Strikethrough, TextQuote, Underline } from "lucide-react";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { PopoverAnchor } from "@radix-ui/react-popover";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import { FORMAT_CHOICES, normalizeUrl, type RichTextEditorHandle } from "@/components/arc/rich-text-editor/rich-text-editor";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import styles from "./format-bar.module.css";

const FONT_LABEL = { sans: "Sans Serif", serif: "Serif", mono: "Fixed Width", wide: "Wide", narrow: "Narrow", comic: "Comic Sans", garamond: "Garamond", georgia: "Georgia", tahoma: "Tahoma", trebuchet: "Trebuchet", verdana: "Verdana" } as const;
/** Each font name in the menu is shown in its own face, as in Gmail. */
const FONT_STACK: Record<string, string> = { sans: "Arial, Helvetica, sans-serif", serif: "'Times New Roman', Times, serif", mono: "'Courier New', Courier, monospace", wide: "'Arial Black', 'Arial Bold', sans-serif", narrow: "'Arial Narrow', sans-serif-condensed, sans-serif", comic: "'Comic Sans MS', 'Comic Sans', cursive", garamond: "Garamond, 'EB Garamond', serif", georgia: "Georgia, serif", tahoma: "Tahoma, Verdana, sans-serif", trebuchet: "'Trebuchet MS', sans-serif", verdana: "Verdana, Geneva, sans-serif" };
const SIZE_LABEL = { small: "Small", normal: "Normal", large: "Large", huge: "Huge" } as const;
const COLOR_LABEL = { default: "Default", gray: "Gray", red: "Red", orange: "Orange", green: "Green", blue: "Blue" } as const;
type Kind = keyof typeof FORMAT_CHOICES;

/**
 * A Gmail-style formatting bar for the kit editor: font, size, colour, bold, italic, underline, strikethrough, link,
 * lists, quote and clear. Font, size and colour wrap the selection in a span with a named choice (data-font, data-size,
 * data-color), which the editor keeps and the server maps to fixed styles when sending.
 */
export function FormatBar({ editor }: { editor: RefObject<RichTextEditorHandle | null> }) {
  const saved = useRef<Range | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  // The link being edited (clicked in the text), so the field shows Remove and updates it in place.
  const [editing, setEditing] = useState<HTMLAnchorElement | null>(null);
  // Where the link field opens: under the link or the selected text, as in Gmail, not at the bar button.
  const [spot, setSpot] = useState<DOMRect | null>(null);
  const placeAtSelection = () => {
    const r = saved.current?.getBoundingClientRect();
    setSpot(r && (r.width || r.height) ? r : null);
  };
  const [url, setUrl] = useState("");
  const root = () => editor.current?.element ?? null;

  // Menus and the link field take focus, so remember the selection first and put it back before acting.
  const remember = () => {
    const sel = getSelection();
    const r = sel?.rangeCount ? sel.getRangeAt(0) : null;
    if (r && root()?.contains(r.commonAncestorContainer)) saved.current = r.cloneRange();
  };
  const restore = () => {
    const el = root();
    if (!el) return false;
    el.focus();
    if (saved.current) { const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(saved.current); }
    return true;
  };
  const changed = () => root()?.dispatchEvent(new InputEvent("input", { bubbles: true }));
  const exec = (command: string, value?: string) => { if (!restore()) return; document.execCommand("styleWithCSS", false, "false"); document.execCommand(command, false, value); changed(); };

  // Wraps the selection in one span carrying the choice; inner spans drop the same attribute so the newest wins.
  const apply = (kind: Kind, value: string) => {
    if (!restore()) return;
    const sel = getSelection();
    const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || range.collapsed) return;
    const span = document.createElement("span");
    const isDefault = (kind === "size" && value === "normal") || (kind === "color" && value === "default") || (kind === "font" && value === "sans");
    if (!isDefault) span.setAttribute("data-" + kind, value);
    span.appendChild(range.extractContents());
    span.querySelectorAll("[data-" + kind + "]").forEach(inner => inner.removeAttribute("data-" + kind));
    range.insertNode(span);
    if (!span.attributes.length) span.replaceWith(...Array.from(span.childNodes));
    else { const next = document.createRange(); next.selectNodeContents(span); sel!.removeAllRanges(); sel!.addRange(next); }
    changed();
  };

  // As in Gmail: if the selected text, or the word at the cursor, is already an address, the field opens with it.
  const looksLikeAddress = (t: string) => /^(https?:\/\/\S+|[\w.+-]+@[\w-]+\.[\w.-]+|(www\.)?[\w-]+(\.[\w-]+)+(\/\S*)?)$/i.test(t);
  const prefill = () => {
    const sel = getSelection();
    let text = sel?.toString().trim() ?? "";
    if (!text && sel?.rangeCount && sel.anchorNode?.nodeType === Node.TEXT_NODE) {
      const data = sel.anchorNode.textContent ?? "", at = sel.anchorOffset;
      const start = data.slice(0, at).search(/\S+$/), end = at + (data.slice(at).match(/^\S*/)?.[0].length ?? 0);
      if (start >= 0 || end > at) {
        const r = document.createRange(); r.setStart(sel.anchorNode, start >= 0 ? start : at); r.setEnd(sel.anchorNode, end);
        text = r.toString().trim();
        // Select the word so the link wraps it rather than inserting the address again.
        if (looksLikeAddress(text)) { sel.removeAllRanges(); sel.addRange(r); saved.current = r.cloneRange(); }
      }
    }
    setUrl(looksLikeAddress(text) ? text : "");
  };

  const addLink = () => {
    const href = normalizeUrl(url);
    setLinkOpen(false);
    setUrl("");
    if (!href || !/^(https?:|mailto:)/i.test(href) || !restore()) return;
    const sel = getSelection();
    if (sel?.isCollapsed) document.execCommand("insertHTML", false, "<a href=\"" + href.replace(/"/g, "&quot;") + "\">" + href.replace(/^mailto:/i, "").replace(/[<>&]/g, "") + "</a>");
    else document.execCommand("createLink", false, href);
    changed();
  };

  const tool = (label: string, icon: ReactNode, onClick: () => void) => (
    <Tooltip content={label}>
      <button type="button" className={styles.tool} aria-label={label} onMouseDown={e => { e.preventDefault(); remember(); }} onClick={onClick}>{icon}</button>
    </Tooltip>
  );
  const ico = (I: typeof Bold) => <I size={16} strokeWidth={1.75} aria-hidden="true" />;
  const menu = (kind: Kind, labels: Record<string, string>) => FORMAT_CHOICES[kind].map(v => ({
    label: labels[v]!, onSelect: () => apply(kind, v),
    icon: kind === "color" ? <span className={styles.swatch} data-color={v} /> : kind === "font" ? <span className={styles.fontSample} style={{ fontFamily: FONT_STACK[v] }}>Aa</span> : undefined,
  }));

  // As in Gmail, clicking a link in the text opens its address for editing.
  useEffect(() => {
    const el = editor.current?.element;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.("a");
      if (!a || !el.contains(a)) return;
      e.preventDefault();
      const r = document.createRange(); r.selectNodeContents(a);
      const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r);
      saved.current = r.cloneRange();
      setEditing(a); setUrl(a.getAttribute("href")?.replace(/^mailto:/i, "") ?? ""); setSpot(a.getBoundingClientRect()); setLinkOpen(true);
    };
    el.addEventListener("click", onClick);
    return () => el.removeEventListener("click", onClick);
  });
  const removeLink = () => { setLinkOpen(false); setEditing(null); setUrl(""); exec("unlink"); };

  return (
    <div className={styles.bar} role="toolbar" aria-label="Text formatting" onMouseDownCapture={remember}>
      <div className={styles.menu}><DropdownMenu align="start" label="Font" items={menu("font", FONT_LABEL)} /></div>
      <div className={styles.menu}><DropdownMenu align="start" iconOnly label="Size" icon={ico(ALargeSmall)} items={menu("size", SIZE_LABEL)} /></div>
      <span className={styles.gap} />
      {tool("Bold (⌘B)", ico(Bold), () => exec("bold"))}
      {tool("Italic (⌘I)", ico(Italic), () => exec("italic"))}
      {tool("Underline (⌘U)", ico(Underline), () => exec("underline"))}
      {tool("Strikethrough", ico(Strikethrough), () => exec("strikeThrough"))}
      <div className={styles.menu}><DropdownMenu align="start" iconOnly label="Text colour" icon={ico(Baseline)} items={menu("color", COLOR_LABEL)} /></div>
      <span className={styles.gap} />
      <Popover open={linkOpen} onOpenChange={open => { if (open) { setEditing(null); prefill(); placeAtSelection(); } else setEditing(null); setLinkOpen(open); }}>
        <Tooltip content="Link (⌘K)">
          <PopoverTrigger asChild>
            <button type="button" className={styles.tool} aria-label="Link" onMouseDown={e => { e.preventDefault(); remember(); }}>{ico(Link)}</button>
          </PopoverTrigger>
        </Tooltip>
        {spot && <PopoverAnchor asChild><span aria-hidden="true" style={{ position: "fixed", left: spot.left, top: spot.top, width: spot.width, height: spot.height, pointerEvents: "none" }} /></PopoverAnchor>}
        <PopoverContent align="start" side="bottom" sideOffset={6} className={styles.linkPop}>
          {/* React passes a submit up through the portal, so stop it here or it also submits the compose or signature form. */}
          <form className={styles.linkForm} onSubmit={e => { e.preventDefault(); e.stopPropagation(); addLink(); }}>
            <input className={styles.linkInput} value={url} onChange={e => setUrl(e.target.value)} placeholder="Paste a link or email address" aria-label="Link address" autoFocus />
            {editing && <button type="button" className={styles.linkRemove} onClick={removeLink}>Remove</button>}
            <button type="submit" className={styles.linkApply} disabled={!url.trim()}>Apply</button>
          </form>
        </PopoverContent>
      </Popover>
      {tool("Numbered list", ico(ListOrdered), () => exec("insertOrderedList"))}
      {tool("Bulleted list", ico(List), () => exec("insertUnorderedList"))}
      {tool("Quote", ico(TextQuote), () => exec("formatBlock", "blockquote"))}
      <span className={styles.gap} />
      {tool("Clear formatting", ico(RemoveFormatting), () => {
        exec("removeFormat");
        root()?.querySelectorAll("span[data-font], span[data-size], span[data-color]").forEach(s => { if (getSelection()?.containsNode(s, true)) s.replaceWith(...Array.from(s.childNodes)); });
        changed();
      })}
    </div>
  );
}
