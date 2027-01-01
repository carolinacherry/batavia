import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Ellipsis, File, FileArchive, FileImage, FileSpreadsheet, FileText, ImageOff } from "lucide-react";
import { splitQuote } from "@batavia/core/quote";
import { frameDocument, sanitizeEmail } from "../lib/sanitize-email";
import styles from "./mail.module.css";

function QuoteToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? "Hide quoted text" : "Show quoted text";
  return (
    <button type="button" className={styles.quoteToggle} aria-expanded={open} aria-label={label} title={label} onClick={onToggle}>
      <Ellipsis size={16} strokeWidth={2} aria-hidden="true" />
    </button>
  );
}

/** The message with its quoted history behind a small three-dot toggle, as in Gmail. HTML mail goes to the sandboxed reader. */
export function MessageBody({ text, html }: { text: string; html?: string }) {
  const [showQuoted, setShowQuoted] = useState(false);
  if (html) return <HtmlBody html={html} showQuoted={showQuoted} onToggleQuote={() => setShowQuoted(v => !v)} />;
  const [fresh, quoted] = splitQuote(text);
  return (
    <div className={styles.body}>
      {fresh && <p className={styles.bodyText}>{fresh}</p>}
      {quoted && (
        <>
          <QuoteToggle open={showQuoted} onToggle={() => setShowQuoted(v => !v)} />
          {showQuoted && <p className={styles.bodyText + " " + styles.quoted}>{quoted}</p>}
        </>
      )}
    </div>
  );
}

/** The app's theme, read from what it actually paints (the OS setting can differ), and live across theme switches. */
const appIsDark = () => {
  const bg = getComputedStyle(document.body).backgroundColor;
  const ok = /oklch\(\s*([\d.]+)(%?)/.exec(bg);
  if (ok) return +ok[1]! / (ok[2] ? 100 : 1) < 0.5;
  const rgb = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
  return !!rgb && (0.2126 * +rgb[1]! + 0.7152 * +rgb[2]! + 0.0722 * +rgb[3]!) < 128;
};
const watchTheme = (cb: () => void) => {
  const observer = new MutationObserver(() => requestAnimationFrame(cb));
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
  const media = matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", cb);
  return () => { observer.disconnect(); media.removeEventListener("change", cb); };
};

/**
 * Received HTML in a sandboxed frame: no scripts (no allow-scripts), no forms, no top navigation; links open in a new
 * tab with no opener and no referrer. allow-same-origin only lets this page measure the frame's height, which is safe
 * because nothing inside can run. Remote images stay off until asked for, so tracking pixels never fire.
 */
/**
 * Each message's measured height, so going back to it lays out at its real size at once and nothing below jumps.
 * Keyed by the document the frame shows; a few hundred messages at most in a session.
 */
const frameHeights = new Map<string, number>();

function HtmlBody({ html, showQuoted, onToggleQuote }: { html: string; showQuoted: boolean; onToggleQuote: () => void }) {
  const [showImages, setShowImages] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  const dark = useSyncExternalStore(watchTheme, appIsDark);
  const clean = useMemo(() => sanitizeEmail(html, { showImages, hideQuote: !showQuoted }), [html, showImages, showQuoted]);
  // Plain mail takes the app's colours in either theme. Mail with its own dark styles draws itself dark; other mail
  // that brings its own backgrounds keeps a white page in dark. The frame's color-scheme sets its prefers-color-scheme,
  // so the sender's dark styles follow the app's theme, not the Mac's.
  const tone = !dark ? "light" : clean.styled && !clean.darkReady ? "paper" : "dark";
  const doc = useMemo(() => frameDocument(clean.html, showImages, tone), [clean.html, showImages, tone]);

  // The message is written into the frame's own document, synchronously, before the browser paints. Loading it with
  // srcdoc instead is a navigation that leaves the frame blank for a moment on every switch. The sandbox still applies
  // (no scripts, so nothing inside can run) and the Content-Security-Policy travels in the written document.
  useLayoutEffect(() => {
    const el = frame.current;
    const d = el?.contentDocument;
    if (!el || !d) return;
    d.open(); d.write(doc); d.close();
    const measure = () => {
      if (!d.documentElement) return;
      const h = Math.ceil(d.documentElement.scrollHeight);
      frameHeights.set(doc, h); setHeight(h);
    };
    measure();
    // Images and late layout can still change the height.
    const observer = d.body ? new ResizeObserver(measure) : null;
    if (observer && d.body) observer.observe(d.body);
    return () => observer?.disconnect();
  }, [doc]);

  return (
    <div className={styles.body + " " + styles.htmlBody}>
      {clean.remoteImages > 0 && !showImages && (
        <div className={styles.imagesBar}>
          <ImageOff size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>Images from the web are hidden.</span>
          <button type="button" className={styles.imagesButton} onClick={() => setShowImages(true)}>Show images</button>
        </div>
      )}
      {/* A new frame when images are shown: a policy written into a document stays in force when that document is
          written again, so in the same frame the images-off policy would go on blocking them. */}
      <iframe key={showImages ? "images" : "no-images"} ref={frame} title="Message" className={styles.htmlFrame} data-paper={tone === "paper" || undefined} style={{ height: height ?? frameHeights.get(doc) ?? 24, colorScheme: dark ? "dark" : "light" }}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" />
      {clean.quoted && <QuoteToggle open={showQuoted} onToggle={onToggleQuote} />}
    </div>
  );
}

const size = (n: number) => n < 1024 ? n + " B" : n < 1024 * 1024 ? Math.round(n / 1024) + " KB" : (n / 1024 / 1024).toFixed(1) + " MB";
const fileIcon = (type: string, name: string) => /^image\//.test(type) ? FileImage
  : /pdf|text|word|document|rtf/.test(type) || /\.(pdf|docx?|txt|md|rtf|pages)$/i.test(name) ? FileText
  : /sheet|excel|csv/.test(type) || /\.(xlsx?|csv|numbers)$/i.test(name) ? FileSpreadsheet
  : /zip|compressed|tar|gzip/.test(type) || /\.(zip|tgz|gz|rar|7z)$/i.test(name) ? FileArchive : File;

/** A message's files as quiet chips; each downloads (never opens inside the app). */
export function Attachments({ emailId, files }: { emailId: string; files?: { blobId: string; name: string; type: string; size: number }[] }) {
  if (!files?.length) return null;
  return (
    <ul className={styles.attachments} aria-label="Attachments">
      {files.map(f => {
        const Icon = fileIcon(f.type, f.name);
        return (
          <li key={f.blobId}>
            <a className={styles.attachment} href={"/api/ui/emails/" + encodeURIComponent(emailId) + "/attachments/" + encodeURIComponent(f.blobId)} download={f.name} title={"Download " + f.name}>
              <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className={styles.attachmentName}>{f.name}</span>
              <span className={styles.attachmentSize}>{size(f.size)}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
