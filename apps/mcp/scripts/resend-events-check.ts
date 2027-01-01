// Checks Resend's delivery events: the signature, the bounce reader, the notice, and the ingest route.
//   pnpm --filter @batavia/mcp exec tsx scripts/resend-events-check.ts
import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bounceNotice, readBounce, readEngagement, verifyResendEvent, type Bounce, type Engagement } from "@batavia/core";
import { SqliteStore } from "@batavia/store";
import { startIngest } from "../src/ingest";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };

// Svix's own published example, so the math matches theirs and not only ours.
const SVIX = { secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", id: "msg_p5jXN8AQM9LWM0D4loKWxJek", timestamp: "1614265330", body: '{"test": 2432232314}', signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=" };
const at = Number(SVIX.timestamp) * 1000;
check("Svix's example verifies", await verifyResendEvent(SVIX.secret, SVIX, SVIX.body, at) === "ok");
check("one of several signatures is enough (secret rotation)", await verifyResendEvent(SVIX.secret, { ...SVIX, signature: "v1,bm9wZQ== " + SVIX.signature }, SVIX.body, at) === "ok");
check("a changed body fails", await verifyResendEvent(SVIX.secret, SVIX, SVIX.body.replace("2", "3"), at) === "bad");
check("another secret fails", await verifyResendEvent("whsec_" + Buffer.from("other-secret-32-bytes-long-xxxxx").toString("base64"), SVIX, SVIX.body, at) === "bad");
check("an old event is refused", await verifyResendEvent(SVIX.secret, SVIX, SVIX.body, at + 6 * 60_000) === "stale");
check("missing headers fail", await verifyResendEvent(SVIX.secret, { ...SVIX, signature: "" }, SVIX.body, at) === "bad");

const event = (type: string, data: object) => JSON.stringify({ type, created_at: "2026-12-18T19:00:00.000Z", data });
const bounced = event("email.bounced", { email_id: "e1", from: "Sam <owner@ours.test>", to: ["Bob@Typo.test"], subject: "Re: Lunch", bounce: { message: "550 5.1.1 No such user", type: "Permanent" } });
const b = readBounce(bounced);
check("a bounce is read", b?.to[0] === "Bob@Typo.test" && b.subject === "Re: Lunch" && b.reason === "550 5.1.1 No such user", JSON.stringify(b));
check("other events are not bounces", readBounce(event("email.delivered", { to: ["a@b.test"], subject: "x" })) === null);
check("junk is not a bounce", readBounce("not json") === null && readBounce(event("email.bounced", { to: ["not an address"] })) === null);

// Opens and clicks: counts and times, never who or where.
const opened = event("email.opened", { email_id: "e2", created_at: "2026-12-18T18:59:00.000Z", to: ["ann@acme.test"], subject: "Re: Lunch" });
const o = readEngagement(opened);
check("an open is read with its send time", o?.kind === "opened" && o.to[0] === "ann@acme.test" && o.sentAt === "2026-12-18T18:59:00.000Z" && o.subject === "Re: Lunch", JSON.stringify(o));
const clicked = event("email.clicked", { email_id: "e2", created_at: "2026-12-18T18:59:00.000Z", to: ["ann@acme.test"], subject: "Re: Lunch", click: { link: "https://example.com/menu", ipAddress: "203.0.113.9", userAgent: "Mozilla/5.0" } });
const c = readEngagement(clicked);
check("a click is read with its link", c?.kind === "clicked" && c.link === "https://example.com/menu", JSON.stringify(c));
check("who clicked (IP, browser) is not kept", !JSON.stringify(c).includes("203.0.113.9") && !JSON.stringify(c).includes("Mozilla"));
check("a javascript: link is dropped", readEngagement(event("email.clicked", { created_at: "2026-12-18T18:59:00.000Z", to: ["ann@acme.test"], subject: "x", click: { link: "javascript:alert(1)" } }))?.link === undefined);
check("an open without a send time is ignored", readEngagement(event("email.opened", { to: ["ann@acme.test"], subject: "x" })) === null);
const delivered = readEngagement(event("email.delivered", { email_id: "e2", created_at: "2026-12-18T18:59:00.000Z", to: ["ann@acme.test"], subject: "Re: Lunch" }));
check("a delivery is read with its send time", delivered?.kind === "delivered" && delivered.sentAt === "2026-12-18T18:59:00.000Z" && delivered.to[0] === "ann@acme.test", JSON.stringify(delivered));
check("bounces and sent events are not deliveries or opens", readEngagement(bounced) === null && readEngagement(event("email.sent", { to: ["a@b.test"], created_at: "2026-12-18T18:59:00.000Z" })) === null);

const notice = bounceNotice(b!, { owner: "owner@ours.test", hostname: "mail.ours.test", messageId: "n1@mail.ours.test", inReplyTo: "<sent1@ours.test>", now: at });
check("notice threads with the message that bounced", /^In-Reply-To: <sent1@ours\.test>$/m.test(notice) && /^References: <sent1@ours\.test>$/m.test(notice));
check("a threaded notice keeps the subject, so the server joins the conversation", /^Subject: Re: Lunch$/m.test(notice));
check("an unthreaded notice says what happened in the subject", /^Subject: Not delivered: Re: Lunch$/m.test(bounceNotice(b!, { owner: "owner@ours.test", hostname: "mail.ours.test", messageId: "n2@mail.ours.test" })));
check("notice comes from the mail server and says it's automatic", /^From: Mail delivery <mailer-daemon@mail\.ours\.test>$/m.test(notice) && /^Auto-Submitted: auto-replied$/m.test(notice));
const text = Buffer.from(notice.split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString("utf8");
check("notice names the address and the reason", text.includes("Bob@Typo.test") && text.includes("550 5.1.1 No such user"), text);

// The route: only signed, fresh events act, and each only once.
const SECRET = "whsec_" + Buffer.from("route-check-secret-32-bytes-xxxx").toString("base64");
const store = new SqliteStore(join(tmpdir(), "batavia-resend-" + Date.now() + ".db"));
const seen: Bounce[] = [];
const engaged: Engagement[] = [];
const PORT = 5392;
const server = startIngest({ store, secret: "unused", smtp: { host: "127.0.0.1", port: 1 }, port: PORT, resend: { secret: SECRET, onBounce: async x => { seen.push(x); }, onEngagement: async x => { engaged.push(x); } } });
await new Promise(r => setTimeout(r, 200));
const post = (body: string, id: string, sign = SECRET, ts = String(Math.floor(Date.now() / 1000))) => {
  const sig = "v1," + createHmac("sha256", Buffer.from(sign.slice(6), "base64")).update(id + "." + ts + "." + body).digest("base64");
  return fetch("http://127.0.0.1:" + PORT + "/resend-events", { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": ts, "svix-signature": sig } }).then(r => r.status);
};
check("a signed bounce is applied", await post(bounced, "msg_1") === 200 && seen.length === 1);
check("the same event again does nothing", await post(bounced, "msg_1") === 200 && seen.length === 1);
check("a forged event is refused", await post(bounced, "msg_2", "whsec_" + Buffer.from("forged-secret-32-bytes-long-xxxx").toString("base64")) === 401 && seen.length === 1);
check("a replayed old event is refused", await post(bounced, "msg_3", SECRET, String(Math.floor(Date.now() / 1000) - 3600)) === 401 && seen.length === 1);
check("a delivered event is accepted and ignored", await post(event("email.delivered", { to: ["a@b.test"] }), "msg_4") === 200 && seen.length === 1);
check("a signed open is recorded once", await post(opened, "msg_5") === 200 && await post(opened, "msg_5") === 200 && engaged.length === 1 && seen.length === 1);
check("a forged click is refused", await post(clicked, "msg_6", "whsec_" + Buffer.from("forged-secret-32-bytes-long-xxxx").toString("base64")) === 401 && engaged.length === 1);
server.close();

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
