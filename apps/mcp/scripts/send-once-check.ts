// Checks that a message is never sent twice: pnpm --filter @batavia/mcp exec tsx scripts/send-once-check.ts
// Runs the real pipeline and store against the mock mail provider, with failures injected where crashes happen.
import { randomUUID } from "node:crypto";
import { ActionPipeline, SendInProgressError, type Email, type MailProvider } from "@batavia/core";
import { JitsiLinkProvider, MockJmapProvider } from "@batavia/providers";
import { SqliteStore } from "@batavia/store";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };

const store = new SqliteStore(":memory:");
const mock = new MockJmapProvider(store);
let submits = 0;
let failNextSubmit = false;
let failNextOutboxDone = false;
const slow = { ms: 0 };
// Counts real submissions; can fail one to stand in for a dropped connection, or delay one to overlap two requests.
const mail = new Proxy(mock, {
  get(target, prop) {
    if (prop === "submit") return async (m: Parameters<MailProvider["submit"]>[0]) => {
      if (slow.ms) await new Promise(r => setTimeout(r, slow.ms));
      if (failNextSubmit) { failNextSubmit = false; throw new Error("connection dropped"); }
      submits++;
      return target.submit(m);
    };
    const v = Reflect.get(target, prop);
    return typeof v === "function" ? v.bind(target) : v;
  },
}) as MockJmapProvider;
// The process dying right after the mail server accepted the message, before the outbox recorded it.
const realDone = store.outboxDone.bind(store);
store.outboxDone = (id: string, email: Email) => { if (failNextOutboxDone) { failNextOutboxDone = false; throw new Error("process died"); } realDone(id, email); };

const owner = { id: "owner", name: "Owner", email: "owner@example.org" };
const pipeline = new ActionPipeline({ mail, calendar: mock, contacts: mock, meetings: new JitsiLinkProvider(() => "x"), store, owner, agents: () => [], now: () => new Date(), newId: p => p + "_" + randomUUID().slice(0, 8) });
const send = (key: string) => pipeline.ownerSend({ to: [{ email: "someone@example.net" }], subject: "Hello", body: "Hi", idempotencyKey: key });

// A retry with the same key returns the first message.
let k = randomUUID();
const a = await send(k);
const b = await send(k);
check("retry sends once", submits === 1 && a.id === b.id, "submits " + submits);

// Two requests at once with the same key: one sends, the other is told it is in progress.
submits = 0; k = randomUUID(); slow.ms = 50;
const both = await Promise.allSettled([send(k), send(k)]);
slow.ms = 0;
check("concurrent requests send once", submits === 1 && both.filter(r => r.status === "rejected" && r.reason instanceof SendInProgressError).length === 1, "submits " + submits);

// Crash after the server accepted it: the retry finds it in Sent instead of sending again.
submits = 0; k = randomUUID(); failNextOutboxDone = true;
await send(k).catch(() => undefined);
const c = await send(k);
check("crash after sending: retry does not resend", submits === 1 && !!c.id, "submits " + submits);

// Crash before it was accepted: the retry sends it, once.
submits = 0; k = randomUUID(); failNextSubmit = true;
await send(k).catch(() => undefined);
await send(k);
await send(k);
check("failed send: retry sends exactly once", submits === 1, "submits " + submits);

// Different keys are different messages; no key sends every time.
submits = 0;
await send(randomUUID()); await send(randomUUID());
await pipeline.ownerSend({ to: [{ email: "someone@example.net" }], subject: "No key", body: "Hi" });
check("different keys and no key each send", submits === 3, "submits " + submits);

console.log(failed ? failed + " failed" : "all passed");
process.exitCode = failed ? 1 : 0;
