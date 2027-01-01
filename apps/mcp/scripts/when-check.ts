// Checks finding an event's date in a message: pnpm --filter @batavia/mcp exec tsx scripts/when-check.ts
import { findCallLink, findWhen } from "@batavia/core";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
// Friday, December 18 2026, 10am in New York.
const AT = "2026-12-18T15:00:00Z", NY = "America/New_York";
const is = (text: string, start: string | null, minutes = 60, allDay = false) => {
  const w = findWhen(text, AT, NY);
  const ok = start === null ? w === null : !!w && w.start === start && w.minutes === minutes && w.allDay === allDay;
  check(JSON.stringify(text), ok, w ? w.start + " " + w.minutes + "m" + (w.allDay ? " all day" : "") + " from " + JSON.stringify(w.text) : "nothing");
};

is("Can we meet Thursday at 3pm?", "2026-12-24T15:00");
is("How about Monday 12/21 at 10:30am", "2026-12-21T10:30");
is("Dinner tomorrow at 7:30 pm", "2026-12-19T19:30");
is("Drinks tonight?", "2026-12-18T19:00");
is("Call today 2-3pm", "2026-12-18T14:00");
is("Review on Dec 22, 11 – 1pm", "2026-12-22T11:00", 120);
is("Kickoff: Tuesday, January 5, 2027 from 9:00 AM to 10:30 AM", "2027-01-05T09:00", 90);
is("The offsite is on 14th January", "2027-01-14T00:00", 60, true);
is("Party on December 31st at noon", "2026-12-31T12:00");
is("Due 2027-02-01", "2027-02-01T00:00", 60, true);
is("3pm on Wednesday works", "2026-12-23T15:00");
is("Lunch next Friday 12:30", "2026-12-25T12:30");
is("Sync 12/22 at 9:15", "2026-12-22T09:15");
is("Thanks, see you soon", null);
is("The help desk is staffed 8 AM Eastern (13:00 GMT) - 6 PM Eastern (23:00 GMT) Monday through Friday, with someone on call 24/7.", null);
is("Open Monday to Friday, 9am to 5pm", null);
is("The address was blocked after a failed delivery on 11 December at 14:17 UTC.", null);
is("The outage on Dec 17 lasted an hour. Let's review it Monday at 2pm.", "2026-12-21T14:00");
is("Maintenance on 22 December at 14:30 UTC", "2026-12-22T09:30");
is("Launch call Dec 22, 01:00 GMT", "2026-12-21T20:00");
is("Ships today", "2026-12-18T00:00", 60, true);
is("We're in Tuesday - Thursday", null);
is("Open Mon-Fri. Can we talk Wednesday at 2pm?", "2026-12-23T14:00");
is("Monday or Tuesday works for me", "2026-12-21T00:00", 60, true);
is("Add 1/2 cup of sugar", null);
is("You may want to sat down and read this", null);
is("Back on Dec 10", null);
is("See you March 3", "2027-03-03T00:00", 60, true);
is("Feb 30 is not a day, but Dec 21 at 4pm is", "2026-12-21T16:00");
// No backtracking blow-up on long runs of digits, dashes and colons.
const t0 = Date.now(); findWhen("1:".repeat(20000) + "- ".repeat(20000) + "Dec ".repeat(5000), AT, NY);
check("long hostile input stays fast", Date.now() - t0 < 500, Date.now() - t0 + "ms");

check("Zoom link", findCallLink("Join https://us02web.zoom.us/j/8123456?pwd=abc. Thanks") === "https://us02web.zoom.us/j/8123456?pwd=abc");
check("Meet link", findCallLink("Meet: https://meet.google.com/abc-defg-hij") === "https://meet.google.com/abc-defg-hij");
check("no link", findCallLink("https://example.com/meet") === null);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
