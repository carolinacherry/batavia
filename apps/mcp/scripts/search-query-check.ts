// Checks the mail search text and the mock mailbox's narrowed search: pnpm --filter @batavia/mcp exec tsx scripts/search-query-check.ts
import { formatSearch, matchesPartly, parseSearch, withPartMatches, type MailSearch } from "@batavia/core";
import { MockJmapProvider } from "@batavia/providers";
import { SqliteStore } from "@batavia/store";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const sorted = (o: object) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
const same = (a: object, b: object) => sorted(a) === sorted(b);
const day = (y: number, m: number, d: number) => new Date(y, m - 1, d).toISOString();

check("plain words stay text", same(parseSearch("lunch friday"), { text: "lunch friday" }));
check("from, to and subject", same(parseSearch("from:dana to:doug subject:invoice"), { from: "dana", to: "doug", subject: "invoice" }));
check("a quoted value keeps its spaces", parseSearch("from:\"Dana Whitfield\" hello").from === "Dana Whitfield" && parseSearch("from:\"Dana Whitfield\" hello").text === "hello");
check("a quoted phrase stays quoted in text", parseSearch("\"lunch friday\"").text === "\"lunch friday\"");
check("minus words are excluded", same(parseSearch("invoice -paid -\"past due\""), { text: "invoice", not: ["paid", "past due"] }));
check("has:attachment", parseSearch("has:attachment").hasAttachment === true);
check("sizes read K, M and bytes", parseSearch("larger:5M").minSize === 5 * 1024 * 1024 && parseSearch("smaller:200k").maxSize === 200 * 1024 && parseSearch("larger:900").minSize === 900);
check("dates are the start of a local day", parseSearch("after:2026-12-01 before:2026/12/31").after === day(2026, 12, 1) && parseSearch("after:2026-12-01 before:2026/12/31").before === day(2026, 12, 31));
check("in:anywhere", parseSearch("in:anywhere report").anywhere === true);
check("an unknown operator is plain text", same(parseSearch("ticket:42"), { text: "ticket:42" }));
check("a bad date or size is plain text", same(parseSearch("after:2026-02-31 larger:big"), { text: "after:2026-02-31 larger:big" }));
check("a minus operator is plain text", same(parseSearch("-from:dana"), { text: "-from:dana" }));
check("a time like 10:30 is plain text", same(parseSearch("meet 10:30"), { text: "meet 10:30" }));
check("a long query is cut, not refused", (parseSearch("a ".repeat(2000)).text ?? "").length <= 500);
const round: MailSearch = { from: "Dana Whitfield", to: "doug", subject: "invoice", text: "march", not: ["paid"], hasAttachment: true, minSize: 5 * 1024 * 1024, after: day(2026, 12, 1), before: day(2026, 12, 31), anywhere: true };
check("the panel's text reads back as the same search", same(parseSearch(formatSearch(round)), round), formatSearch(round));

const yo = { subject: "yoyoyo", preview: "Thanks!", participants: [{ name: "Dana Whitfield", email: "dana@example.com" }] };
check("part of a word matches the subject", matchesPartly(yo, "yoyo"));
check("part of a name or address matches", matchesPartly(yo, "whit") && matchesPartly(yo, "dana@exa"));
check("every word has to appear", matchesPartly(yo, "yoyo thanks") && !matchesPartly(yo, "yoyo invoice"));
check("case and quotes don't matter", matchesPartly(yo, "\"YOYO\""));
// A mail server that matches whole words finds nothing for "yoyo"; the recent list adds the conversation.
const recent = [{ ...yo, id: "a", lastAt: "2026-12-21T10:00:00Z" }, { ...yo, id: "b", subject: "Invoice", lastAt: "2026-12-22T10:00:00Z" }];
check("a whole-word miss is added from the recent list", withPartMatches([], recent, "yoyo").map(t => t.id).join() === "a");
check("what the server found is kept once, newest first", withPartMatches([recent[1]!], recent, "yoyo").map(t => t.id).join() === "b,a" && withPartMatches([recent[0]!], recent, "yoyo").length === 1);

// The mock mailbox narrows the same way the mail server does.
const mail = new MockJmapProvider(new SqliteStore(":memory:"));
const all = await mail.searchThreads({ mailbox: "inbox", limit: 500 });
const first = all[0]!;
const sender = first.lastFrom.email;
const bySender = await mail.searchThreads({ mailbox: "inbox", from: sender, limit: 500 });
check("from: keeps only that sender's conversations", bySender.length > 0 && bySender.length < all.length && bySender.some(t => t.id === first.id), bySender.length + " of " + all.length);
check("subject: finds a conversation by its subject", (await mail.searchThreads({ mailbox: "inbox", subject: first.subject, limit: 500 })).some(t => t.id === first.id));
check("a minus word drops conversations", (await mail.searchThreads({ mailbox: "inbox", not: [first.subject], limit: 500 })).every(t => t.id !== first.id));
check("before the first day of 2000 finds nothing", (await mail.searchThreads({ mailbox: "inbox", before: day(2000, 1, 1), limit: 500 })).length === 0);
check("larger than a gigabyte finds nothing", (await mail.searchThreads({ mailbox: "inbox", minSize: 1024 ** 3, limit: 500 })).length === 0);
const withFiles = await mail.searchThreads({ hasAttachment: true, limit: 500 });
check("has:attachment narrows the list", withFiles.length < (await mail.searchThreads({ limit: 500 })).length, String(withFiles.length));

if (failed) { console.error(failed + " failed"); process.exit(1); }
console.log("All passed");
