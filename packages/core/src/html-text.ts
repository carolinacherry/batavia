/**
 * Plain text from an HTML email body, for HTML-only mail: what agents read, what the injection scan checks, and the
 * fallback the app shows. A single forward scan with indexOf, no backtracking regexes, so hostile mail cannot stall it.
 */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™" };
const BLOCK = new Set(["p", "div", "br", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "table", "ul", "ol", "hr", "section", "article", "header", "footer"]);
const SKIP = new Set(["script", "style", "head", "title", "template", "noscript"]);

const decode = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
  if (e[0] === "#") {
    const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

export function htmlToText(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let i = 0;
  // Where the open link goes and where its text starts, so "click here" becomes "click here (https://…)".
  let link: { href: string; from: number } | null = null;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    if (html.startsWith("<!--", lt)) { const end = html.indexOf("-->", lt + 4); i = end < 0 ? html.length : end + 3; continue; }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) { out += html.slice(lt); break; }
    const name = /^\/?\s*([a-zA-Z][a-zA-Z0-9]*)/.exec(html.slice(lt + 1, Math.min(gt, lt + 40)))?.[1]?.toLowerCase() ?? "";
    const closing = html[lt + 1] === "/";
    i = gt + 1;
    if (!closing && SKIP.has(name)) {
      // Skip to the matching close tag; an unclosed one hides the rest, which is what a browser would do too.
      const close = lower.indexOf("</" + name, i);
      i = close < 0 ? html.length : (html.indexOf(">", close) + 1 || html.length);
      continue;
    }
    if (name === "a" && !closing) {
      const href = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(html.slice(lt, gt + 1));
      const url = decode((href?.[2] ?? href?.[3] ?? href?.[4] ?? "").trim());
      link = /^(https?:|mailto:)/i.test(url) ? { href: url.replace(/^mailto:/i, ""), from: out.length } : null;
    } else if (name === "a" && closing && link) {
      const text = decode(out.slice(link.from)).trim();
      if (text && text !== link.href && !text.includes(link.href)) out += " (" + link.href + ")";
      link = null;
    }
    if (name === "li" && !closing) out += "\n- ";
    // A div is a line, as Gmail and most editors write them: one break, not one on each side. <div><br></div> still makes
    // a blank line through its br. Paragraphs and the other blocks keep a break on each side.
    else if (name === "div") { if (!out.endsWith("\n")) out += "\n"; }
    else if (BLOCK.has(name)) out += "\n";
  }
  // Runs of spaces collapse first, so the two passes beside a line break only ever look at one character. Looking for
  // "spaces, then a line break" in a long run with no break is quadratic: 100 KB of spaces took 4.6 seconds.
  return decode(out).replace(/[ \t ]{2,}/g, " ").replace(/[ \t ]\n/g, "\n").replace(/\n[ \t ]/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
