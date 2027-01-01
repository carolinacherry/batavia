/**
 * Cleans a received HTML email for the sandboxed reader. This is one of three layers; the other two are the frame's
 * sandbox (no scripts, no forms, no top navigation) and its Content-Security-Policy (no network at all until the reader
 * opts into images). An allowlist, not a blocklist: unknown tags are unwrapped, unknown attributes dropped.
 * DOMParser documents are inert: nothing in them runs or loads while we walk them.
 */

import { htmlToText } from "@batavia/core";

const DROP = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "form", "input", "button", "select", "textarea", "option",
  "link", "meta", "base", "svg", "math", "template", "noscript", "audio", "video", "source", "track", "canvas", "title", "head", "dialog", "portal"]);
const KEEP = new Set(["a", "abbr", "address", "b", "bdi", "bdo", "big", "blockquote", "br", "caption", "center", "cite", "code", "col", "colgroup",
  "dd", "del", "dfn", "div", "dl", "dt", "em", "figcaption", "figure", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd",
  "li", "mark", "ol", "p", "pre", "q", "s", "small", "span", "strike", "strong", "style", "sub", "sup", "table", "tbody", "td", "tfoot", "th",
  "thead", "tr", "tt", "u", "ul", "wbr", "section", "article", "header", "footer", "main", "nav", "aside", "label"]);
const ATTRS = new Set(["align", "alt", "bgcolor", "border", "cellpadding", "cellspacing", "class", "color", "colspan", "dir", "face", "height",
  "hspace", "lang", "rowspan", "size", "start", "style", "title", "type", "valign", "vspace", "width", "href", "src"]);
const SAFE_LINK = /^(https?:|mailto:|tel:)/i;
const SAFE_DATA_IMAGE = /^data:image\/(png|gif|jpe?g|webp);base64,/i;
/** Where mail clients put the quoted history, so a reply can show only what is new. */
const QUOTE = ".gmail_quote_container, .gmail_quote, blockquote[type=\"cite\"], .moz-cite-prefix, #divRplyFwdMsg, #appendonsend, .yahoo_quoted, .protonmail_quote";

/** Drops the trailing line breaks and empty blocks most clients leave at the end (Gmail ends with <br>s). */
function trimEnd(el: Element) {
  for (let last = el.lastChild; last; last = el.lastChild) {
    const blank = last.nodeType === 3 ? !last.textContent?.trim()
      : last.nodeType === 1 && ((last as Element).tagName === "BR" || (!(last as Element).textContent?.trim() && !(last as Element).matches("img, hr, table") && !(last as Element).querySelector("img, hr, table")));
    if (blank) { last.remove(); continue; }
    if (last.nodeType === 1 && (last as Element).tagName !== "TABLE") trimEnd(last as Element);
    return;
  }
}

/**
 * styled: the sender set background colours (newsletters), so it needs its own light paper in the dark theme.
 * darkReady: it brings its own dark styles (prefers-color-scheme: dark), so in the dark theme it draws itself dark.
 */
export interface CleanEmail { html: string; quoted: boolean; remoteImages: number; styled: boolean; darkReady: boolean }

/**
 * An address on this Mac or the network around it. Loaded as an "image", it would be a request to the app itself or to
 * a device nearby (a router's admin page), made from the owner's browser. The URL parser has already turned forms like
 * 2130706433 and 0x7f.1 into 127.0.0.1. A public name that points at a private address can't be told apart here.
 */
function nearby(src: string): boolean {
  let host: string;
  try { host = new URL(src).hostname.toLowerCase().replace(/^\[|\]$/g, ""); } catch { return true; }
  if (host === location.hostname || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host.includes(":")) return host === "::1" || host === "::" || /^::ffff:/.test(host) || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  // A bare name with no dot is a machine on the local network.
  if (!host.includes(".")) return true;
  // Only a whole IPv4 address: 10.example.com is a public name.
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!v4) return false;
  const a = Number(v4[1]), b = Number(v4[2]);
  // Loopback, private ranges, link-local, and the shared range VPNs like Tailscale hand out.
  return a === 127 || a === 10 || a === 0 || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * An image nobody could see: hidden by its own style, or one pixel or less in every size it gives. Senders use these to
 * learn that a message was opened. It is never loaded and never counted, so it can't bring up the Show images bar.
 */
function trackingPixel(img: HTMLElement): boolean {
  const s = img.style;
  if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return true;
  const px = (v: string | null | undefined) => { const m = /^\s*(\d*\.?\d+)\s*(px)?\s*$/i.exec(v ?? ""); return m ? Number(m[1]) : null; };
  const sizes = [s.width || img.getAttribute("width"), s.height || img.getAttribute("height")].map(px).filter((n): n is number => n !== null);
  return sizes.length > 0 && sizes.every(n => n <= 1);
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Never throws: markup this can't read is shown as its text, so one message can't take the reader down. */
export function sanitizeEmail(input: string, options: { showImages: boolean; hideQuote: boolean }): CleanEmail {
  try { return clean(input, options); }
  catch { return { html: "<div style=\"white-space:pre-wrap\">" + escapeHtml(htmlToText(input)) + "</div>", quoted: false, remoteImages: 0, styled: false, darkReady: false }; }
}

function clean(input: string, options: { showImages: boolean; hideQuote: boolean }): CleanEmail {
  const doc = new DOMParser().parseFromString(input, "text/html");
  // Before anything reads a property. A form answers form.tagName, form.remove and the rest with its own
  // <input name=tagName>, and a document can answer for an element named like one of its properties. Forms are dropped
  // anyway and no name is kept, so both go first, through the prototypes, which a message can't replace.
  for (const el of Document.prototype.querySelectorAll.call(doc, "form, [name]")) {
    if (el instanceof HTMLFormElement) Element.prototype.remove.call(el);
    else Element.prototype.removeAttribute.call(el, "name");
  }
  let remoteImages = 0;
  let quoted = false;

  if (options.hideQuote) {
    const first = doc.body.querySelector(QUOTE);
    if (first) {
      quoted = true;
      // Everything from the quote on is history (Outlook puts it after a divider, Thunderbird after the cite line).
      let node: ChildNode | null = first;
      while (node) { const next: ChildNode | null = node.nextSibling; node.remove(); node = next; }
    }
  } else quoted = !!doc.body.querySelector(QUOTE);

  const walk = (el: Element) => {
    for (const child of [...el.children]) {
      const tag = child.tagName.toLowerCase();
      if (DROP.has(tag)) { child.remove(); continue; }
      if (!KEEP.has(tag)) { walk(child); child.replaceWith(...child.childNodes); continue; }
      for (const attr of [...child.attributes]) {
        const name = attr.name.toLowerCase();
        if (!ATTRS.has(name)) { child.removeAttribute(attr.name); continue; }
        const value = attr.value.trim();
        if (name === "href" && (tag !== "a" || !SAFE_LINK.test(value))) child.removeAttribute(attr.name);
        // Old IE expression() and behavior: are the only script vectors left in CSS; the frame blocks every url() load.
        if (name === "style" && /expression\s*\(|behavior\s*:|javascript:/i.test(value)) child.removeAttribute(attr.name);
      }
      if (tag === "a" && child.hasAttribute("href")) { child.setAttribute("target", "_blank"); child.setAttribute("rel", "noopener noreferrer"); }
      if (tag === "img") {
        const src = child.getAttribute("src") ?? "";
        if (SAFE_DATA_IMAGE.test(src)) { /* inline image, no request */ }
        else if (/^https?:/i.test(src) && !nearby(src) && !trackingPixel(child as HTMLElement)) {
          remoteImages++;
          if (!options.showImages) child.removeAttribute("src");
        } else child.removeAttribute("src");
        if (!child.getAttribute("src")) { child.setAttribute("alt", child.getAttribute("alt") ?? ""); (child as HTMLElement).style.display = "none"; }
      }
      if (tag === "style") { if (/expression\s*\(|behavior\s*:|javascript:/i.test(child.textContent ?? "")) child.remove(); continue; }
      walk(child);
    }
  };
  // <style> blocks in <head> carry most newsletter layout; keep them, cleaned the same way.
  const styles = [...doc.head.querySelectorAll("style")].filter(s => !/expression\s*\(|behavior\s*:|javascript:/i.test(s.textContent ?? ""));
  // They are written out whole, so they keep only the attribute that changes when they apply.
  for (const s of styles) for (const attr of [...s.attributes]) if (attr.name.toLowerCase() !== "media") s.removeAttribute(attr.name);
  walk(doc.body);
  collapseEmptyImageCells(doc.body);
  trimEnd(doc.body);
  const html = styles.map(s => s.outerHTML).join("") + doc.body.innerHTML;
  const styled = /\bbgcolor\s*=|background(-color)?\s*:\s*(?!transparent|none|inherit|initial)/i.test(html);
  const darkReady = /prefers-color-scheme\s*:\s*dark/i.test(html);
  return { html, quoted, remoteImages, styled, darkReady };
}

/**
 * The frame document. The policy allows no scripts, no connections, no fonts and no frames; images only as data: URLs
 * unless the reader chose to show remote ones. No referrer leaves with them either.
 */
/** light and dark follow the app; paper is a sender-styled message shown on its own white page in the dark theme. */
export type FrameTone = "light" | "dark" | "paper";
const TONES: Record<FrameTone, { text: string; muted: string; rule: string; link: string; bg: string }> = {
  light: { text: "#1f1f1f", muted: "#5f5f5f", rule: "#d0d0d0", link: "#1a5fd0", bg: "transparent" },
  dark: { text: "#e8e8e8", muted: "#a3a3a3", rule: "#474747", link: "#8ab4f8", bg: "transparent" },
  paper: { text: "#1f1f1f", muted: "#5f5f5f", rule: "#d0d0d0", link: "#1a5fd0", bg: "#fff" },
};

/**
 * A table cell that only held an image we didn't load (an icon column, a logo cell) would keep its width as an empty
 * gap, pushing the text beside it off-centre. Such cells shrink to their leading padding; they stay in the table, so rows
 * and columns still line up. Showing images brings them back as the sender built them.
 */
function collapseEmptyImageCells(root: HTMLElement) {
  for (const cell of root.querySelectorAll<HTMLElement>("td, th")) {
    if (cell.textContent?.trim()) continue;
    const kids = [...cell.querySelectorAll("*")];
    if (!kids.length || !kids.every(k => k.tagName === "IMG" ? !k.getAttribute("src") : k.children.length > 0 || !k.textContent?.trim())) continue;
    if (!kids.some(k => k.tagName === "IMG")) continue;
    cell.removeAttribute("width"); cell.removeAttribute("height");
    // Its leading padding stays: it is often the only space before the text that follows (Google's attachment pill).
    cell.style.setProperty("width", "0"); cell.style.setProperty("padding-right", "0"); cell.style.setProperty("font-size", "0");
  }
}

export function frameDocument(body: string, showImages: boolean, tone: FrameTone): string {
  const t = TONES[tone];
  const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:" + (showImages ? " https: http:" : "") + "; font-src data:; form-action 'none'";
  return "<!doctype html><html><head><meta charset=\"utf-8\">"
    + "<meta http-equiv=\"Content-Security-Policy\" content=\"" + csp + "\">"
    + "<meta name=\"referrer\" content=\"no-referrer\"><meta http-equiv=\"x-dns-prefetch-control\" content=\"off\"><base target=\"_blank\">"
    + "<style>html,body{margin:0;padding:0}html{color-scheme:" + (tone === "dark" ? "dark" : "light") + "}"
    + "body{font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;color:" + t.text + ";background:" + t.bg + ";overflow-wrap:anywhere}"
    + "a{color:" + t.link + "}img{max-width:100%;height:auto}table{max-width:100%}"
    + "blockquote{margin:0 0 0 .8ex;border-left:2px solid " + t.rule + ";padding-left:1ex;color:" + t.muted + "}p{margin:0 0 1em}</style>"
    + "</head><body>" + body + "</body></html>";
}
