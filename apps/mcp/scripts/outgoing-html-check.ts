// Checks the outgoing-mail HTML rebuild: pnpm --filter @batavia/mcp exec tsx scripts/outgoing-html-check.ts
import { sanitizeOutgoingHtml } from "@batavia/core";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const out = (html: string) => sanitizeOutgoingHtml(html);

// Formatting the bar produces survives, mapped to fixed inline styles.
check("bold, italic, underline, strike", out("<p><b>a</b><i>b</i><u>c</u><s>d</s></p>").includes("<strong>a</strong><em>b</em><u>c</u><s>d</s>"));
check("font choice becomes a fixed family", /<span style="font-family:.Times New Roman[^"]*">x<\/span>/.test(out("<span data-font=\"serif\">x</span>")) && /font-family:Georgia/.test(out("<span data-font=\"georgia\">x</span>")));
check("size and colour choices", /font-size:24px;color:#d93025/.test(out("<span data-size=\"huge\" data-color=\"red\">x</span>")));
check("link keeps its address", out("<a href=\"https://example.com/a?b=1&amp;c=2\">site</a>").includes("<a href=\"https://example.com/a?b=1&amp;c=2\">site</a>"));
check("mailto links", out("<a href=\"mailto:a@b.co\">me</a>").includes("href=\"mailto:a@b.co\""));
check("lists and quotes", out("<ul><li>one</li></ul><blockquote>q</blockquote>").includes("<ul><li>one</li></ul><blockquote style="));

// Nothing hostile survives.
const evil = out("<script>alert(1)</script><img src=x onerror=alert(1)><p onclick=\"x()\" style=\"background:url(https://t.example/p.gif)\">hi</p><iframe src=\"https://e.example\"></iframe><svg onload=alert(1)>");
check("no script, img, iframe, svg", !/<(script|img|iframe|svg)/i.test(evil), evil);
check("no event handlers or free styles", !/onerror|onclick|onload|url\(/i.test(evil), evil);
check("text still there", evil.includes("hi"));
check("javascript: links dropped, text kept", (() => { const o = out("<a href=\"javascript:alert(1)\">click</a>"); return !o.includes("href") && o.includes("click"); })());
check("data: links dropped", !out("<a href=\"data:text/html,x\">x</a>").includes("href"));
const breakout = out("<a href='https://a.example/\"onmouseover=\"alert(1)'>x</a>");
check("an address cannot break out of href", !/href="[^"]*"\s*onmouseover/i.test(breakout), breakout);
check("unknown font or size values are ignored", (() => { const o = out("<span data-font=\"expression(alert(1))\" data-size=\"999px\">x</span>"); return !/expression|999px|<span/.test(o); })());
check("raw style attributes are ignored", !out("<span style=\"position:fixed;top:0\">x</span>").includes("position"));
check("text that looks like tags stays text", out("&lt;script&gt;alert(1)&lt;/script&gt;").includes("&lt;script&gt;"));
check("unclosed tags are closed", (() => { const o = out("<p><b>open"); return o.endsWith("</strong></div></div>"); })());
// Lines look the same sent as in the editor: no paragraph gaps, and an empty line keeps one line of height (Gmail's markup).
const sig = out("<p>Sam Rivera</p><p></p><p>email: a</p><p>site: b</p>");
check("editor lines go out as divs with no margin", sig.includes("<div>Sam Rivera</div>") && !sig.includes("<p") && !sig.includes("margin:0 0 1em"), sig);
check("an empty line keeps its height", sig.includes("<div>Sam Rivera</div><div><br></div><div>email: a</div>"), sig);
check("a dropped span does not close the outer one", out("<span data-size=\"large\">a<span>b</span>c</span>").includes(">abc</span>"));

const t0 = performance.now();
out("<b>".repeat(20000) + "<a href=\"".repeat(2000) + "<span data-font=\"".repeat(2000));
check("hostile input is fast", performance.now() - t0 < 300, (performance.now() - t0).toFixed(1) + "ms");

console.log(failed ? failed + " failed" : "all passed");
process.exitCode = failed ? 1 : 0;
