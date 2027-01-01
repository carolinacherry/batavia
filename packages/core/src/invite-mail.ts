/**
 * The email that carries an invitation: a plain message in the product's own layout, the calendar inline as
 * text/calendar (what Gmail and Outlook read to show Yes / Maybe / No) and again as invite.ics, Google's structure.
 */
import { PRODUCT_NAME } from "./brand";
import { buildIcs, foldLine, icsText, inviteWhen, type InviteMethod } from "./ics";
import type { Invitation } from "./invitation";
import type { CalendarEvent } from "./types";

export interface InviteEmail { subject: string; raw: string }

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** A header value with anything outside ASCII as an RFC 2047 word, and line breaks removed so nothing can add a header. */
const header = (s: string) => { const flat = s.replace(/[\r\n]+/g, " "); return /^[\x20-\x7e]*$/.test(flat) ? flat : "=?UTF-8?B?" + b64(flat) + "?="; };
const b64 = (s: string) => { let bin = ""; for (const byte of new TextEncoder().encode(s)) bin += String.fromCharCode(byte); return btoa(bin); };
const b64Body = (s: string) => b64(s).replace(/.{76}/g, "$&\r\n");
const mailbox = (p: { name?: string; email: string }) => p.name ? header('"' + p.name.replace(/["\\]/g, "") + '"') + " <" + p.email + ">" : p.email;

export function buildInviteEmail(o: {
  method: InviteMethod;
  /** An invitation sent before for this event: the subject says Updated. */
  update?: boolean;
  event: CalendarEvent;
  organizer: { name?: string; email: string };
  to: { name?: string; email: string }[];
  sequence: number;
  /** The zone times are shown in (the organizer's). */
  zone: string;
  messageId: string;
  now?: number;
}): InviteEmail {
  const ev = o.event, when = inviteWhen(ev, o.zone);
  const verb = o.method === "CANCEL" ? "Cancelled" : o.update ? "Updated invitation" : "Invitation";
  const subject = verb + ": " + ev.title + " @ " + when;
  const place = ev.locations ? Object.values(ev.locations)[0]?.name : undefined;
  const call = ev.virtualLocations ? Object.values(ev.virtualLocations)[0]?.uri : undefined;
  const guests = Object.values(ev.participants ?? {});
  const from = o.organizer.name || o.organizer.email;
  const lead = o.method === "CANCEL" ? from + " cancelled this event." : o.update ? from + " updated this event." : from + " invited you to this event.";

  const row = (label: string, value: string) => '<tr><td style="width:64px;padding:7px 16px 7px 0;color:#6b6b6b;font-size:13px;line-height:1.5;vertical-align:top;white-space:nowrap">' + label + '</td><td style="padding:6px 0;color:#1f1f1f;font-size:14px;line-height:1.5">' + value + "</td></tr>";
  // Gmail drops <body> styles, so the font and spacing sit on the outer table, which every client keeps.
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Helvetica,Arial,sans-serif";
  const html = '<!doctype html><html><body style="margin:0;padding:0;background:#ffffff">'
    + '<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;border-collapse:collapse;margin:0;' + font + '"><tr><td style="padding:24px">'
    + '<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;' + font + '">'
    + '<tr><td style="padding:0 0 4px;color:#6b6b6b;font-size:13px">' + esc(lead) + "</td></tr>"
    + '<tr><td style="padding:0 0 16px;color:#1f1f1f;font-size:22px;font-weight:600;line-height:1.3' + (o.method === "CANCEL" ? ";text-decoration:line-through" : "") + '">' + esc(ev.title) + "</td></tr>"
    + '<tr><td><table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse">'
    + row("When", esc(when))
    + (place ? row("Where", esc(place)) : "")
    + (call && o.method !== "CANCEL" ? row("Video", '<a href="' + esc(call) + '" style="color:#1a5fd0;text-decoration:none">Join the video call</a>') : "")
    + row("Guests", guests.map(g => esc(g.name || g.email) + (g.roles.owner ? ' <span style="color:#6b6b6b">· organizer</span>' : "")).join("<br>"))
    + (ev.description && o.method !== "CANCEL" ? row("Notes", esc(ev.description).replace(/\r?\n/g, "<br>")) : "")
    + "</table></td></tr>"
    + '<tr><td style="height:20px;line-height:20px;font-size:0">&nbsp;</td></tr>'
    + '<tr><td style="padding:20px 0 0;border-top:1px solid #ececec;color:#8a8a8a;font-size:12px;line-height:1.5">'
    + (o.method === "CANCEL" ? "" : "Reply with Yes, Maybe or No in your calendar app. ") + "From " + esc(from) + " · Sent with " + PRODUCT_NAME
    + "</td></tr></table></td></tr></table></body></html>";
  const text = [lead, "", ev.title, "", "When: " + when, ...(place ? ["Where: " + place] : []), ...(call && o.method !== "CANCEL" ? ["Video: " + call] : []),
    "Guests: " + guests.map(g => (g.name || g.email) + (g.roles.owner ? " (organizer)" : "")).join(", "),
    ...(ev.description && o.method !== "CANCEL" ? ["", ev.description] : []), "", "From " + from + " · Sent with " + PRODUCT_NAME].join("\r\n");
  const ics = buildIcs({ method: o.method, event: ev, organizer: o.organizer, sequence: o.sequence, now: o.now });

  const mixed = "mixed-" + o.messageId.replace(/[^\w]/g, "").slice(0, 24), alt = "alt-" + o.messageId.replace(/[^\w]/g, "").slice(0, 24);
  const raw = [
    "From: " + mailbox(o.organizer),
    "To: " + o.to.map(mailbox).join(", "),
    "Subject: " + header(subject),
    "Date: " + new Date(o.now ?? Date.now()).toUTCString().replace("GMT", "+0000"),
    "Message-ID: <" + o.messageId + ">",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="' + mixed + '"',
    "",
    "--" + mixed,
    'Content-Type: multipart/alternative; boundary="' + alt + '"',
    "",
    "--" + alt, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64Body(text),
    "--" + alt, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64Body(html),
    "--" + alt, "Content-Type: text/calendar; charset=UTF-8; method=" + o.method, "Content-Transfer-Encoding: base64", "", b64Body(ics),
    "--" + alt + "--",
    "--" + mixed, 'Content-Type: application/ics; name="invite.ics"', 'Content-Disposition: attachment; filename="invite.ics"', "Content-Transfer-Encoding: base64", "", b64Body(ics),
    "--" + mixed + "--", "",
  ].join("\r\n");
  return { subject, raw };
}

/** The visible part alone, for previews. */
export function inviteEmailHtml(o: Parameters<typeof buildInviteEmail>[0]): string {
  const raw = buildInviteEmail(o).raw;
  const part = /Content-Type: text\/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(raw)?.[1] ?? "";
  return new TextDecoder().decode(Uint8Array.from(atob(part.replace(/\s+/g, "")), c => c.charCodeAt(0)));
}

/**
 * The owner's answer to someone else's invitation (METHOD:REPLY), to the organizer, as Gmail and Outlook send it: a
 * one-line message and the calendar reply their calendar reads to record the answer.
 */
export function buildInviteReply(o: {
  invitation: Invitation;
  owner: { name?: string; email: string };
  status: "accepted" | "declined" | "tentative";
  zone: string;
  messageId: string;
  now?: number;
}): InviteEmail {
  const inv = o.invitation, who = o.owner.name || o.owner.email;
  const verb = { accepted: ["Accepted", "accepted"], declined: ["Declined", "declined"], tentative: ["Tentatively accepted", "tentatively accepted"] }[o.status];
  const when = inviteWhen({ "@type": "Event", id: "", uid: inv.uid, title: inv.title, start: inv.start, timeZone: inv.timeZone, duration: "PT" + inv.minutes + "M", showWithoutTime: inv.allDay, status: "confirmed", participants: {} }, o.zone);
  const subject = verb[0] + ": " + inv.title + " @ " + when;
  const stamp = new Date(o.now ?? Date.now()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const dt = inv.allDay ? "DTSTART;VALUE=DATE:" + inv.start.slice(0, 10).replace(/-/g, "") : "DTSTART;TZID=" + inv.timeZone + ":" + inv.start.slice(0, 19).replace(/[-:]/g, "");
  const ics = ["BEGIN:VCALENDAR", "PRODID:-//Batavia//Invitations//EN", "VERSION:2.0", "CALSCALE:GREGORIAN", "METHOD:REPLY", "BEGIN:VEVENT",
    "UID:" + inv.uid, "DTSTAMP:" + stamp, dt, "SEQUENCE:" + inv.sequence, "SUMMARY:" + icsText(inv.title),
    "ORGANIZER" + (inv.organizer.name ? ';CN="' + inv.organizer.name.replace(/["\r\n]/g, "") + '"' : "") + ":mailto:" + inv.organizer.email,
    "ATTENDEE" + (o.owner.name ? ';CN="' + o.owner.name.replace(/["\r\n]/g, "") + '"' : "") + ";PARTSTAT=" + o.status.toUpperCase() + ":mailto:" + o.owner.email,
    "END:VEVENT", "END:VCALENDAR"].map(foldLine).join("\r\n") + "\r\n";
  const line = who + " has " + verb[1] + " this invitation.";
  const html = '<!doctype html><html><body style="margin:0;padding:0"><table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Inter,Helvetica,Arial,sans-serif"><tr><td style="padding:16px 24px;color:#1f1f1f;font-size:14px;line-height:1.5">'
    + esc(line) + '<br><span style="color:#6b6b6b">' + esc(inv.title) + " · " + esc(when) + "</span></td></tr></table></body></html>";
  const alt = "alt-" + o.messageId.replace(/[^\w]/g, "").slice(0, 24);
  const raw = [
    "From: " + mailbox(o.owner), "To: " + mailbox(inv.organizer), "Subject: " + header(subject),
    "Date: " + new Date(o.now ?? Date.now()).toUTCString().replace("GMT", "+0000"), "Message-ID: <" + o.messageId + ">", "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="' + alt + '"', "",
    "--" + alt, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64Body(line + "\r\n" + inv.title + " · " + when),
    "--" + alt, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64Body(html),
    "--" + alt, "Content-Type: text/calendar; charset=UTF-8; method=REPLY", "Content-Transfer-Encoding: base64", "", b64Body(ics),
    "--" + alt + "--", "",
  ].join("\r\n");
  return { subject, raw };
}
