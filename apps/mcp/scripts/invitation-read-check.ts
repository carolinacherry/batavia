// Checks reading invitations others send and answering them: pnpm --filter @batavia/mcp exec tsx scripts/invitation-read-check.ts
import { buildInviteReply, readCancellation, readInvitation } from "@batavia/core";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const NY = "America/New_York";
const mail = (ics: string) => ["From: Organizer <org@gmail.test>", "To: owner@ours.test", "Subject: Invitation", "Content-Type: multipart/alternative; boundary=b", "", "--b", "Content-Type: text/calendar; method=REQUEST", "", ics, "--b--"].join("\r\n");
const cal = (method: string, ...event: string[]) => ["BEGIN:VCALENDAR", "METHOD:" + method, "BEGIN:VEVENT", ...event, "END:VEVENT", "END:VCALENDAR"].join("\r\n");

// Google: UTC times, quoted CN, folded attendee lines.
const google = readInvitation(mail(cal("REQUEST", "UID:abc123@calendar.example", "SEQUENCE:2", "DTSTART:20261221T200000Z", "DTEND:20261221T204500Z", "SUMMARY:Design review\\, round 2",
  'ORGANIZER;CN="Anna Lee: PM":mailto:anna@gmail.test', "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=owner@ours.test;X-NUM-GUESTS=0:mailto:owner@o", " urs.test",
  "LOCATION:Room 4", "DESCRIPTION:Bring notes.\\nThanks!")), NY);
check("Google: read at all", !!google);
check("UTC lands on the owner's clock", google?.start === "2026-12-21T15:00:00" && google.timeZone === NY && google.minutes === 45, google?.start + " " + google?.minutes);
check("text unescaped", google?.title === "Design review, round 2" && google?.description === "Bring notes.\nThanks!");
check("a quoted CN may hold a colon", google?.organizer.name === "Anna Lee: PM" && google?.organizer.email === "anna@gmail.test");
check("folded attendee line joined", google?.attendees[0]?.email === "owner@ours.test" && google.attendees[0].status === "needs-action");
check("uid and sequence", google?.uid === "abc123@calendar.example" && google.sequence === 2);

// Outlook: Windows zone names.
const outlook = readInvitation(mail(cal("REQUEST", "UID:040000008200E00074C5B7101A82E008", 'DTSTART;TZID="Pacific Standard Time":20261222T090000', 'DTEND;TZID="Pacific Standard Time":20261222T100000',
  "SUMMARY:Planning", "ORGANIZER;CN=Sam:mailto:sam@outlook.test", "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:owner@ours.test")), NY);
check("Outlook: Windows zone name mapped", outlook?.timeZone === "America/Los_Angeles" && outlook.start === "2026-12-22T09:00:00" && outlook.minutes === 60, outlook?.timeZone + " " + outlook?.start);

// Apple: IANA zone, weekly repeat with an end.
const apple = readInvitation(mail(cal("REQUEST", "UID:apple-1", "DTSTART;TZID=Europe/Berlin:20261221T100000", "DURATION:PT30M", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;UNTIL=20270301T090000Z",
  "SUMMARY:Standup", "ORGANIZER:mailto:mia@icloud.test")), NY);
check("Apple: IANA zone kept, duration read", apple?.timeZone === "Europe/Berlin" && apple.minutes === 30);
check("a repeat becomes the app's rule", apple?.recurrenceRules?.[0]?.frequency === "weekly" && apple.recurrenceRules[0].interval === 2 && apple.recurrenceRules[0].byDay?.[0]?.day === "mo" && apple.recurrenceRules[0].until === "2027-03-01T10:00:00", JSON.stringify(apple?.recurrenceRules));

const allDay = readInvitation(mail(cal("REQUEST", "UID:d1", "DTSTART;VALUE=DATE:20261224", "DTEND;VALUE=DATE:20261226", "SUMMARY:Offsite", "ORGANIZER:mailto:a@b.test")), NY);
check("all-day over two days", allDay?.allDay === true && allDay.start === "2026-12-24T00:00:00" && allDay.minutes === 2880, allDay?.minutes + "");
const cancelled = readInvitation(mail(cal("CANCEL", "UID:abc123@calendar.example", "DTSTART:20261221T200000Z", "ORGANIZER:mailto:anna@gmail.test", "STATUS:CANCELLED")), NY);
check("a cancellation", cancelled?.method === "CANCEL" && cancelled.uid === "abc123@calendar.example");
check("a reply is not an invitation", readInvitation(mail(cal("REPLY", "UID:x", "DTSTART:20261221T200000Z", "ORGANIZER:mailto:a@b.test")), NY) === null);
check("no organizer, no invitation", readInvitation(mail(cal("REQUEST", "UID:x", "DTSTART:20261221T200000Z")), NY) === null);
check("plain mail is not an invitation", readInvitation("From: a@b\r\n\r\nhello", NY) === null);
const overrideFirst = readInvitation(mail(["BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:s", "RECURRENCE-ID:20261228T150000Z", "DTSTART:20261228T160000Z", "ORGANIZER:mailto:a@b.test", "SUMMARY:Moved", "END:VEVENT",
  "BEGIN:VEVENT", "UID:s", "DTSTART:20261221T200000Z", "RRULE:FREQ=WEEKLY", "ORGANIZER:mailto:a@b.test", "SUMMARY:Series", "END:VEVENT", "END:VCALENDAR"].join("\r\n")), NY);
check("the series is read, not a single changed occurrence", overrideFirst?.title === "Series", overrideFirst?.title);

// Cancellations that remove an event on arrival: only the organizer's own, vouched for by the edge.
const cancelIcs = cal("CANCEL", "UID:abc123@calendar.example", "SEQUENCE:3", "DTSTART:20261221T200000Z", "SUMMARY:Design review", "ORGANIZER:mailto:anna@gmail.test");
const signed = (from: string, auth: string) => ["Authentication-Results: " + auth, "From: " + from, "To: owner@ours.test", "Subject: Canceled event", "Content-Type: text/calendar; method=CANCEL", "", cancelIcs].join("\r\n");
const vouched = "mx.cloudflare.net; dkim=pass; spf=pass; dmarc=pass header.from=gmail.test";
check("the organizer's vouched cancellation", readCancellation(signed("Anna <anna@gmail.test>", vouched))?.sequence === 3);
check("someone else's cancellation is ignored", readCancellation(signed("Mallory <mallory@evil.test>", vouched)) === null);
check("a cancellation naming the organizer only inside the quoted name is ignored", readCancellation(signed('"<anna@gmail.test>" <mallory@evil.test>', vouched)) === null && readCancellation(signed("<anna@gmail.test> <mallory@evil.test>", vouched)) === null);
check("a cancellation whose header only mentions a DMARC pass is ignored", readCancellation(signed("Anna <anna@gmail.test>", "mx.cloudflare.net; dmarc=fail header.from=gmail.test; spf=pass smtp.mailfrom=dmarc=pass@evil.test")) === null);
check("a cancellation that failed DMARC is ignored", readCancellation(signed("Anna <anna@gmail.test>", "mx.cloudflare.net; dmarc=fail")) === null);
check("a cancellation without the edge's stamp is ignored", readCancellation(signed("Anna <anna@gmail.test>", "evil.example; dmarc=pass")) === null);

// The answer.
const reply = buildInviteReply({ invitation: google!, owner: { name: "Sam Rivera", email: "owner@ours.test" }, status: "accepted", zone: NY, messageId: "r1@ours.test", now: Date.parse("2026-12-18T17:00:00Z") });
const replyIcs = atob(/method=REPLY\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(reply.raw)?.[1]?.replace(/\s/g, "") ?? "").replace(/\r\n /g, "");
check("reply subject as Gmail writes it", reply.subject === "Accepted: Design review, round 2 @ Monday, December 21, 2026 · 3pm – 3:45pm (EST)", reply.subject);
check("reply goes to the organizer", /^To: .*<anna@gmail\.test>/m.test(reply.raw));
check("reply calendar: same uid and sequence, the owner's answer", replyIcs.includes("METHOD:REPLY") && replyIcs.includes("UID:abc123@calendar.example") && replyIcs.includes("SEQUENCE:2") && replyIcs.includes("PARTSTAT=ACCEPTED:mailto:owner@ours.test"), replyIcs.slice(0, 200));
check("maybe and no", buildInviteReply({ invitation: google!, owner: { email: "owner@ours.test" }, status: "tentative", zone: NY, messageId: "r" }).subject.startsWith("Tentatively accepted:")
  && buildInviteReply({ invitation: google!, owner: { email: "owner@ours.test" }, status: "declined", zone: NY, messageId: "r" }).subject.startsWith("Declined:"));

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
