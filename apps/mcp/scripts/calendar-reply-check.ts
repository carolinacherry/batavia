// Checks reading a guest's reply to an invitation: pnpm --filter @batavia/mcp exec tsx scripts/calendar-reply-check.ts
import { calendarPart, edgeVouches, readCalendarReply, senderOf } from "@batavia/core";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };

const ics = (attendee: string, partstat = "ACCEPTED", method = "REPLY") => ["BEGIN:VCALENDAR", "METHOD:" + method, "BEGIN:VEVENT", "UID:event-123", "ORGANIZER:mailto:owner@ours.test",
  "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=" + partstat + ";CN=Guest", " Person:mailto:" + attendee, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
const msg = (o: { ar?: string[]; from?: string; body?: string }) => [
  ...(o.ar ?? ["mx.cloudflare.net; dkim=pass header.d=elsewhere.test; spf=pass; dmarc=pass header.from=elsewhere.test"]).map(a => "Authentication-Results: " + a),
  "From: Guest <" + (o.from ?? "guest@elsewhere.test") + ">", "To: owner@ours.test", "Subject: Accepted: Test", "Content-Type: multipart/mixed; boundary=b", "", "--b", "Content-Type: text/calendar; method=REPLY", "", o.body ?? ics("guest@elsewhere.test"), "--b--", ""].join("\r\n");

check("a guest's yes is read", JSON.stringify(readCalendarReply(msg({}))) === JSON.stringify({ uid: "event-123", attendee: "guest@elsewhere.test", status: "accepted" }));
check("no and maybe", readCalendarReply(msg({ body: ics("guest@elsewhere.test", "DECLINED") }))?.status === "declined" && readCalendarReply(msg({ body: ics("guest@elsewhere.test", "TENTATIVE") }))?.status === "tentative");
check("folded lines are joined", readCalendarReply(msg({}))?.attendee === "guest@elsewhere.test");
check("a guest can't answer for someone else", readCalendarReply(msg({ from: "mallory@evil.test" })) === null);
// Who the message is from must be readable one way only. DMARC vouched for the address a mail server reads,
// so a header that also shows the guest's address somewhere else names nobody.
const rawFrom = (from: string) => msg({}).replace("From: Guest <guest@elsewhere.test>", "From: " + from);
const h = (from: string) => "From: " + from + "\r\n\r\n";
check("ordinary senders read as before", ["Anna <Anna@elsewhere.test>", "anna@elsewhere.test", "<anna@elsewhere.test>", '"Lee, Anna" <anna@elsewhere.test>', "=?UTF-8?B?QW5uYQ==?= <anna@elsewhere.test>"].every(f => senderOf(h(f)) === "anna@elsewhere.test"));
check("an address inside the quoted name is not the sender", senderOf(h('"<guest@elsewhere.test>" <mallory@evil.test>')) === "mallory@evil.test" && readCalendarReply(rawFrom('"<guest@elsewhere.test>" <mallory@evil.test>')) === null);
check("two addresses, an open quote or an address in a comment name nobody", ["<guest@elsewhere.test> <mallory@evil.test>", "guest@elsewhere.test, mallory@evil.test", '"<guest@elsewhere.test> <mallory@evil.test>', "(guest@elsewhere.test) mallory@evil.test", "guest@elsewhere.test <mallory@evil.test>"].every(f => senderOf(h(f)) === "" && readCalendarReply(rawFrom(f)) === null));
check("two From headers name nobody", senderOf("From: guest@elsewhere.test\r\nFrom: mallory@evil.test\r\n\r\n") === "" && readCalendarReply(msg({}).replace("From: Guest", "From: mallory@evil.test\r\nFrom: Guest")) === null);
check("an invitation is not a reply", readCalendarReply(msg({ body: ics("guest@elsewhere.test", "ACCEPTED", "REQUEST") })) === null);
check("plain mail is not a reply", readCalendarReply(msg({ body: "Hello" })) === null);

const b64 = Buffer.from(ics("guest@elsewhere.test", "DECLINED")).toString("base64").replace(/(.{76})/g, "$1\r\n");
const encoded = ["Authentication-Results: mx.cloudflare.net; dmarc=pass", "From: guest@elsewhere.test", "Content-Type: multipart/mixed; boundary=b", "", "--b", "Content-Type: text/calendar; charset=UTF-8; method=REPLY", "Content-Transfer-Encoding: base64", "", b64, "--b--"].join("\r\n");
check("a base64 calendar part is read", readCalendarReply(encoded)?.status === "declined");

check("the edge vouches when its result is on top and DMARC passed", edgeVouches(msg({})));
check("DMARC failing at the edge isn't trusted", !edgeVouches(msg({ ar: ["mx.cloudflare.net; dmarc=fail header.from=elsewhere.test"] })));
check("a result planted below the edge's isn't trusted", !edgeVouches(msg({ ar: ["mx.cloudflare.net; dmarc=fail", "mx.cloudflare.net; dmarc=pass"] })));
check("another server's result isn't trusted", !edgeVouches(msg({ ar: ["evil.test; dmarc=pass"] })));
check("no result isn't trusted", !edgeVouches(msg({ ar: [] })));

// The edge's verdict is read result by result. A sender controls parts of that header (the envelope address, a DKIM
// selector), so "dmarc=pass" appearing somewhere in it proves nothing.
const ar = (v: string) => "Authentication-Results: " + v + "\r\nFrom: a@b.c\r\n\r\n";
check("a folded header with comments and several results is trusted when DMARC passed", edgeVouches(ar("mx.cloudflare.net;\r\n\tdkim=pass header.d=elsewhere.test header.s=20230601 header.b=abc;\r\n\tdmarc=pass header.from=elsewhere.test policy.dmarc=none;\r\n\tspf=pass (mx.cloudflare.net: domain of a@elsewhere.test designates 209.85.1.1 as permitted sender) smtp.mailfrom=a@elsewhere.test;\r\n\tarc=none smtp.remote-ip=209.85.1.1")));
check("...with a version after the server's name too", edgeVouches(ar("mx.cloudflare.net 1; dmarc=pass header.from=elsewhere.test")) && edgeVouches(ar("MX.Cloudflare.NET; DMARC=PASS")));
const planted = [
  "mx.cloudflare.net; dkim=none; dmarc=fail header.from=corp.example; spf=pass (mx.cloudflare.net: domain of dmarc=pass@evil.example designates 1.2.3.4 as permitted sender) smtp.mailfrom=dmarc=pass@evil.example",
  "mx.cloudflare.net; spf=pass smtp.mailfrom=dmarc=pass@evil.example",
  "mx.cloudflare.net; dkim=pass header.d=evil.example header.s=dmarc=pass; dmarc=fail header.from=corp.example",
  'mx.cloudflare.net; dmarc=fail header.from=corp.example; spf=pass smtp.mailfrom="a; dmarc=pass"@evil.example',
  'mx.cloudflare.net; spf=pass smtp.mailfrom="a; dmarc=pass "@evil.example',
  "mx.cloudflare.net; spf=pass (domain of a;dmarc=pass@evil.example) smtp.mailfrom=a;dmarc=pass@evil.example; dmarc=fail",
  "mx.cloudflare.net; spf=pass smtp.mailfrom=a;dmarc=pass@evil.example",
  "mx.cloudflare.net; dmarc=pass; dmarc=pass", "mx.cloudflare.net; dmarc=pass (unclosed", 'mx.cloudflare.net; dmarc=pass "unclosed',
  "evil.example; dmarc=pass", "mx.cloudflare.net.evil.example; dmarc=pass", "mx.cloudflare.net evil; dmarc=pass", "mx.cloudflare.net; dmarc=fail", "mx.cloudflare.net; dmarc=passed", "mx.cloudflare.net; dmarc=none", "mx.cloudflare.net; none", ""];
const trusted = planted.filter(v => edgeVouches(ar(v)));
check("none of " + planted.length + " headers with a planted or missing DMARC pass is trusted", trusted.length === 0, trusted.join(" | "));

const t0 = Date.now(); readCalendarReply("Content-Type: text/calendar\r\n" + "Content-Transfer-Encoding: base64\r\n".repeat(5000) + "\r\n" + "A".repeat(200000));
check("long hostile input stays fast", Date.now() - t0 < 500, Date.now() - t0 + "ms");
// Two more shapes that were quadratic: 800 KB and 1000 KB each took over 5 seconds.
const t1 = Date.now(); calendarPart("BEGIN:VCALENDAR\n".repeat(51_200));
check("a message of nothing but BEGIN:VCALENDAR is read at once", Date.now() - t1 < 200, Date.now() - t1 + "ms");
const t2 = Date.now(); calendarPart("Content-Type: text/calendar\n".repeat(36_571));
check("...and so is one of nothing but calendar part headers", Date.now() - t2 < 200, Date.now() - t2 + "ms");
const vcal = "BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nEND:VCALENDAR";
const vcal64 = Buffer.from(vcal).toString("base64");
check("the calendar is still found written as-is, and it ends at its own END", calendarPart("x\r\n" + vcal + "\r\ny " + vcal) === vcal && calendarPart("BEGIN:VCALENDAR no end") === null);
check("...and in a base64 part, after a part that isn't base64 and one that isn't valid", calendarPart(["Content-Type: text/calendar", "", "plain", "Content-Type: text/calendar", "Content-Transfer-Encoding: base64", "", "!!!", "", "Content-Type: text/calendar; method=REPLY", "Content-Transfer-Encoding: base64", "", vcal64, "--b--"].join("\r\n")) === vcal);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
