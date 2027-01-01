// Checks drafts against the local Stalwart (the inbound account): pnpm --filter @batavia/mcp exec tsx scripts/drafts-check.ts
// Creates and deletes only its own drafts.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JmapProvider } from "@batavia/providers";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");
const u = (JSON.parse(readFileSync(resolve(ROOT, ".stalwart/secrets.json"), "utf8")) as { inbound?: { email: string; password: string } }).inbound;
if (!u) throw new Error("Run node scripts/stalwart.mjs inbound <domain> first");
const p = new JmapProvider({ baseUrl: "http://127.0.0.1:18080", username: u.email, password: u.password }, u.email);
let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const me = { name: "Drafts Check", email: u.email };
const tag = "drafts-check-" + Date.now();

// A new email's draft: saved, rewritten whole, listed in Drafts once.
const first = await p.saveDraft({ from: me, to: [{ email: "someone@example.com" }], bcc: [{ email: "hidden@example.com" }], subject: tag, body: "first", html: "<p>first</p>" });
const second = await p.saveDraft({ replaceId: first.id, from: me, to: [{ email: "someone@example.com" }], bcc: [{ email: "hidden@example.com" }], subject: tag, body: "second", html: "<p>second</p>" });
const listed = (await p.searchThreads({ mailbox: "drafts", limit: 50 })).filter(t => t.subject === tag);
check("a new draft is listed in Drafts once", listed.length === 1, listed.length + "");
check("rewriting replaces the old copy", second.id !== first.id && !(await p.getThread(first.threadId))?.emails.some(e => e.id === first.id));
const own = await p.getThread(second.threadId);
check("a draft-only thread opens as its draft", !!own?.draft && own.emails.length === 0 && own.draft.textBody.includes("second") && !!own.draft.htmlBody?.includes("second"));
check("bcc is kept on the owner's draft", own?.draft?.bcc?.[0]?.email === "hidden@example.com");
check("the row says it has a draft", listed[0]?.hasDraft === true);

// A reply draft joins the conversation it answers, but isn't one of its messages.
const target = (await p.searchThreads({ mailbox: "inbox", limit: 5 }))[0];
if (target) {
  const before = (await p.getThread(target.id))!;
  const reply = await p.saveDraft({ threadId: target.id, from: me, to: [{ email: "someone@example.com" }], subject: "Re: " + before.subject, body: tag, html: "<p>" + tag + "</p>" });
  const after = (await p.getThread(target.id))!;
  check("a reply draft files into its conversation", reply.threadId === target.id, reply.threadId + " vs " + target.id);
  check("it shows as the thread's draft, not as a message", after.draft?.id === reply.id && after.emails.length === before.emails.length);
  const row = (await p.searchThreads({ mailbox: "inbox", limit: 20 })).find(t => t.id === target.id);
  check("the inbox row keeps its last real message and marks the draft", !!row?.hasDraft && row.preview === (await p.searchThreads({ mailbox: "inbox", limit: 20 })).find(t => t.id === target.id)!.preview && !row.preview.includes(tag));
  await p.deleteDraft(reply.id);
  check("deleting the reply draft leaves the conversation as it was", !(await p.getThread(target.id))!.draft);
  // Only drafts can be deleted this way.
  await p.deleteDraft(before.emails[0]!.id);
  check("a received message can't be deleted as a draft", (await p.getThread(target.id))!.emails.some(e => e.id === before.emails[0]!.id));
}

await p.deleteDraft(second.id);
check("deleting the draft empties it from Drafts", !(await p.searchThreads({ mailbox: "drafts", limit: 50 })).some(t => t.subject === tag));
console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
