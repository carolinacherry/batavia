/**
 * Rebuilds the compose editor's HTML as the HTML part of an outgoing email. Nothing from the input is passed through:
 * text is escaped, a fixed set of tags is re-emitted bare, links keep only an http(s) or mailto address, and font,
 * size and colour come from named choices (data-font, data-size, data-color) mapped to inline styles here. So neither
 * the web app nor an agent can put raw HTML, scripts or tracking into a message. A single forward scan, no backtracking.
 */

export const FONTS = { sans: "Arial, Helvetica, sans-serif", serif: "'Times New Roman', Times, serif", mono: "'Courier New', Courier, monospace", wide: "'Arial Black', 'Arial Bold', sans-serif", narrow: "'Arial Narrow', sans-serif-condensed, sans-serif", comic: "'Comic Sans MS', 'Comic Sans', cursive", garamond: "Garamond, 'EB Garamond', serif", georgia: "Georgia, serif", tahoma: "Tahoma, Verdana, sans-serif", trebuchet: "'Trebuchet MS', sans-serif", verdana: "Verdana, Geneva, sans-serif" } as const;
export const SIZES = { small: "12px", normal: "14px", large: "18px", huge: "24px" } as const;
export const COLORS = { default: "", gray: "#5f6368", red: "#d93025", orange: "#e37400", green: "#188038", blue: "#1a73e8" } as const;

// The editor's paragraphs are lines (it shows them with no margin), so they go out as divs, as Gmail sends them.
const BLOCK: Record<string, string> = { p: "div", div: "div", h1: "h1", h2: "h2", h3: "h3", ul: "ul", ol: "ol", li: "li", blockquote: "blockquote", pre: "pre" };
const INLINE: Record<string, string> = { b: "strong", strong: "strong", i: "em", em: "em", u: "u", s: "s", strike: "s", del: "s", code: "code", br: "br", a: "a", span: "span" };
const SKIP = new Set(["script", "style", "head", "title", "template", "noscript", "iframe", "object", "svg", "math"]);
const STYLE = {
  div: "", blockquote: "margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex;color:#555",
  code: "font-family:ui-monospace,Menlo,Consolas,monospace;font-size:90%;background:#f3f3f3;padding:0 3px;border-radius:3px",
  pre: "font-family:ui-monospace,Menlo,Consolas,monospace;font-size:90%;background:#f6f6f6;padding:8px;border-radius:4px;white-space:pre-wrap",
} as Record<string, string>;

const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0" };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
  if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ""; }
  return ENTITIES[e.toLowerCase()] ?? m;
});
const attr = (tag: string, name: string) => {
  const m = new RegExp("\\s" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i").exec(tag);
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? "").trim() : "";
};

export function sanitizeOutgoingHtml(input: string): string {
  const lower = input.toLowerCase();
  // Every opened element, kept or dropped, so a closing tag always matches its own opening tag.
  const open: { tag: string; kept: boolean }[] = [];
  const closeTo = (at: number) => { while (open.length > at) { const e = open.pop()!; if (e.kept) out += "</" + e.tag + ">"; } };
  let out = "";
  let i = 0;
  while (i < input.length) {
    const lt = input.indexOf("<", i);
    if (lt < 0) { out += escapeText(decode(input.slice(i))); break; }
    out += escapeText(decode(input.slice(i, lt)));
    if (input.startsWith("<!--", lt)) { const end = input.indexOf("-->", lt + 4); i = end < 0 ? input.length : end + 3; continue; }
    const gt = input.indexOf(">", lt + 1);
    if (gt < 0) { out += escapeText(input.slice(lt)); break; }
    const raw = input.slice(lt, gt + 1);
    const closing = raw[1] === "/";
    const name = /^<\/?\s*([a-zA-Z][a-zA-Z0-9]*)/.exec(raw)?.[1]?.toLowerCase() ?? "";
    i = gt + 1;
    if (!closing && SKIP.has(name)) { const close = lower.indexOf("</" + name, i); i = close < 0 ? input.length : (input.indexOf(">", close) + 1 || input.length); continue; }
    const tag = BLOCK[name] ?? INLINE[name];
    if (!tag) continue;
    if (tag === "br") { out += "<br>"; continue; }
    if (closing) {
      // Close only what we opened, innermost first, so the output is always well formed.
      let at = open.length - 1;
      while (at >= 0 && open[at]!.tag !== tag) at--;
      if (at >= 0) closeTo(at);
      continue;
    }
    let attrs = "";
    if (tag === "a") {
      const href = attr(raw, "href");
      if (!/^(https?:|mailto:)/i.test(href)) { open.push({ tag, kept: false }); continue; }
      attrs = " href=\"" + escapeAttr(href) + "\"";
    } else if (tag === "span") {
      const font = FONTS[attr(raw, "data-font") as keyof typeof FONTS];
      const size = SIZES[attr(raw, "data-size") as keyof typeof SIZES];
      const color = COLORS[attr(raw, "data-color") as keyof typeof COLORS];
      const style = [font && "font-family:" + font, size && "font-size:" + size, color && "color:" + color].filter(Boolean).join(";");
      if (!style) { open.push({ tag, kept: false }); continue; }
      attrs = " style=\"" + escapeAttr(style) + "\"";
    } else if (STYLE[tag]) attrs = " style=\"" + STYLE[tag] + "\"";
    out += "<" + tag + attrs + ">";
    open.push({ tag, kept: true });
  }
  closeTo(0);
  // An empty line would collapse to nothing; a br keeps its height, as in the editor.
  out = out.replace(/<div><\/div>/g, "<div><br></div>");
  return "<div dir=\"ltr\" style=\"font-family:" + FONTS.sans + ";font-size:" + SIZES.normal + "\">" + out + "</div>";
}
