// Checks the one-line preview in the Inbox triage note: pnpm --filter @batavia/mcp exec tsx scripts/preview-check.ts
import { previewText } from "@batavia/core";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };

const reply = "Sounds good, Thursday works.\n\nOn Mon, Dec 21, 2026 at 2:37 PM Sam Rivera <sam@example.com> wrote:\n> Can we move the review?\n> Thanks";
check("a reply drops the quoted history", previewText(reply) === "Sounds good, Thursday works.", previewText(reply));
const wrapped = "Yes.\n\nOn Mon, Dec 21, 2026 at 2:37 PM Sam Rivera\n<sam@example.com> wrote:\n> earlier";
check("...when the attribution wraps onto two lines", previewText(wrapped) === "Yes.", previewText(wrapped));
check("...and bare > lines at the end", previewText("Done.\n\n> old text\n>> older") === "Done.");
check("short text is left alone, on one line", previewText("Hi Sam,\n\nSee you   there.") === "Hi Sam, See you there.");

const long = "The laptop order is fine, go ahead and place it today so it should show up on time for the new hire's first day next week, and send me the receipt when you have it.";
const p = previewText(long);
check("long text ends with …", p.endsWith("…"), p);
check("...within the limit", p.length <= 160, String(p.length));
check("...cut at a word", long.startsWith(p.slice(0, -1)) && long[p.length - 1] === " ", p);
check("...with no comma before the …", !/[,\s]…$/.test(previewText("word, ".repeat(40))));
const link = "See https://example.com/" + "a".repeat(200);
check("a long link is cut where it falls", previewText(link).length === 160);

if (failed) throw new Error(failed + " failed");
console.log("all passed");
