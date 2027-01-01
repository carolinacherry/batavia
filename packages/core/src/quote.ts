/**
 * Splits off the quoted history a reply carries ("On Thu, Dec 17 … wrote:" and the "> " lines after it), so a reply
 * shows only what is new, as in Gmail. The attribution line can wrap onto a second line.
 *
 * A plain line scan on purpose: a regex version backtracked exponentially on deeply nested "> >>" quoting and froze
 * the page.
 */
export function splitQuote(text: string): [string, string] {
  const lines = text.split("\n");
  const isAttribution = (i: number) => {
    const line = lines[i]!.trim();
    if (!line.startsWith("On ")) return false;
    if (/wrote:$/.test(line)) return true;
    const next = lines[i + 1]?.trim() ?? "";
    return !next.startsWith(">") && /wrote:$/.test(next);
  };

  let at = -1;
  for (let i = 1; i < lines.length; i++) if (isAttribution(i)) { at = i; break; }

  if (at < 0) {
    // No attribution: a trailing run of "> " lines (blank lines allowed) is the quote.
    let i = lines.length;
    while (i > 0 && (lines[i - 1]!.startsWith(">") || !lines[i - 1]!.trim())) i--;
    if (i < lines.length && lines.slice(i).some(l => l.startsWith(">"))) at = i;
  }

  if (at <= 0) return [text, ""];
  return [lines.slice(0, at).join("\n").trimEnd(), lines.slice(at).join("\n").trim()];
}

/** What someone wrote, without the quoted history, on one line and cut at a word with "…" when longer than max. */
export function previewText(body: string, max = 160) {
  const text = splitQuote(body)[0].replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  // A word longer than a third of the line (a long link) is cut where it falls.
  return (space > max * 2 / 3 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—]+$/, "") + "…";
}
