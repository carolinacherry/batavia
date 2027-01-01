// Checks repeat rules and their expansion: pnpm --filter @batavia/mcp exec tsx scripts/recurrence-check.ts
import { customOf, customRules, describeCustom, endBefore, excludeOne, expand, overrideOne, overridesFrom, presetLabel, presetOf, rulesFor, shiftSeries, type CalendarEvent, type CustomRepeat, type RepeatPreset } from "@batavia/core";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const ev = (start: string, preset: RepeatPreset, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({ "@type": "Event", id: "e", uid: "u", title: "t", start, timeZone: "America/New_York", duration: "PT1H", status: "confirmed", participants: {}, recurrenceRules: rulesFor(preset, start), ...extra });
const days = (e: CalendarEvent, from: string, to: string) => expand(e, from + "T00:00:00", to + "T00:00:00").map(o => o.start.slice(5, 10)).join(" ");

// Thursday Dec 17 2026, 10:00.
const thu = "2026-12-17T10:00:00";
check("labels match Google", presetLabel("weekly", thu) === "Weekly on Thursday" && presetLabel("monthly", thu) === "Monthly on the third Thursday" && presetLabel("yearly", thu) === "Annually on December 17", presetLabel("monthly", thu));
check("one-off in range", days(ev(thu, "none"), "2026-12-14", "2026-12-21") === "12-17");
check("one-off out of range", days(ev(thu, "none"), "2026-12-21", "2026-12-28") === "");
check("daily fills the week from its start", days(ev(thu, "daily"), "2026-12-14", "2026-12-21") === "12-17 12-18 12-19 12-20");
check("weekly lands on Thursdays, weeks later", days(ev(thu, "weekly"), "2027-01-04", "2027-01-18") === "01-07 01-14");
check("weekdays skip the weekend", days(ev(thu, "weekdays"), "2026-12-21", "2026-12-28") === "12-21 12-22 12-23 12-24 12-25");
check("monthly: third Thursday of January is the 21st", days(ev(thu, "monthly"), "2027-01-01", "2027-02-01") === "01-21");
check("monthly: a fifth Thursday repeats as the last", days(ev("2026-10-29T09:00:00", "monthly"), "2026-11-01", "2026-12-01") === "11-26", days(ev("2026-10-29T09:00:00", "monthly"), "2026-11-01", "2026-12-01"));
check("annually on the same date", days(ev(thu, "yearly"), "2027-12-01", "2028-01-01") === "12-17");
check("nothing before the series starts", days(ev(thu, "daily"), "2026-12-01", "2026-12-17") === "");
check("time of day is kept", expand(ev(thu, "daily"), "2026-12-18T00:00:00", "2026-12-19T00:00:00")[0]?.start === "2026-12-18T10:00:00");
check("occurrences carry the series start", expand(ev(thu, "daily"), "2026-12-18T00:00:00", "2026-12-19T00:00:00")[0]?.seriesStart === thu);
const counted = ev(thu, "daily"); counted.recurrenceRules![0]!.count = 3;
check("count stops the series", days(counted, "2026-12-14", "2026-12-28") === "12-17 12-18 12-19");
const until = ev(thu, "daily"); until.recurrenceRules![0]!.until = "2026-12-19T23:59:59";
check("until stops the series", days(until, "2026-12-14", "2026-12-28") === "12-17 12-18 12-19");
for (const p of ["none", "daily", "weekly", "monthly", "yearly", "weekdays"] as const) check("preset round trip: " + p, presetOf(rulesFor(p, thu), thu) === p);
check("a rule the menu lacks reads as custom", presetOf([{ "@type": "RecurrenceRule", frequency: "weekly", interval: 2 }], thu) === "custom");

// Custom repeats, as Google's panel makes them.
const custom = (c: CustomRepeat, start = thu): CalendarEvent => ({ ...ev(start, "none"), recurrenceRules: customRules(c, start) });
check("every 2 weeks on Mon and Wed", days(custom({ frequency: "weekly", interval: 2, days: ["mo", "we"] }), "2026-12-14", "2027-01-04") === "12-17 12-28 12-30", days(custom({ frequency: "weekly", interval: 2, days: ["mo", "we"] }), "2026-12-14", "2027-01-04"));
check("every 3 days", days(custom({ frequency: "daily", interval: 3 }), "2026-12-14", "2026-12-28") === "12-17 12-20 12-23 12-26");
check("monthly on day 17", days(custom({ frequency: "monthly", interval: 1, monthly: "day" }), "2027-01-01", "2027-03-01") === "01-17 02-17");
check("every 2 months on the third Thursday", days(custom({ frequency: "monthly", interval: 2, monthly: "nth" }), "2027-01-01", "2027-03-01") === "02-18");
check("ends after 4 times", days(custom({ frequency: "daily", interval: 1, count: 4 }), "2026-12-14", "2027-01-01") === "12-17 12-18 12-19 12-20");
check("ends on a date, that day included", days(custom({ frequency: "daily", interval: 1, until: "2026-12-19" }), "2026-12-14", "2027-01-01") === "12-17 12-18 12-19");
check("custom in words", describeCustom({ frequency: "weekly", interval: 2, days: ["we", "mo"], count: 10 }, thu) === "Every 2 weeks on Monday, Wednesday, 10 times", describeCustom({ frequency: "weekly", interval: 2, days: ["we", "mo"], count: 10 }, thu));
check("until in words", describeCustom({ frequency: "monthly", interval: 1, monthly: "nth", until: "2027-06-30" }, thu) === "Monthly on the third Thursday, until Jun 30, 2027");
const back = customOf(customRules({ frequency: "weekly", interval: 2, days: ["mo", "we"], count: 10 }, thu));
check("custom round trip", JSON.stringify(back) === JSON.stringify({ frequency: "weekly", interval: 2, days: ["mo", "we"], count: 10 }), JSON.stringify(back));
check("a custom rule reads as custom in the menu", presetOf(customRules({ frequency: "weekly", interval: 2, days: ["mo"] }, thu), thu) === "custom");

// One occurrence of a series: this event, this and following, all events.
const daily = ev(thu, "daily");
const fri = "2026-12-18T10:00:00", sat = "2026-12-19T10:00:00", sun = "2026-12-20T10:00:00";
const one = { ...daily, recurrenceOverrides: overrideOne(daily, fri, { title: "Moved", start: "2026-12-18T15:00:00", duration: "PT1H" }) };
check("this event: only what differs is stored", JSON.stringify(one.recurrenceOverrides) === JSON.stringify({ [fri]: { title: "Moved", start: "2026-12-18T15:00:00" } }), JSON.stringify(one.recurrenceOverrides));
const week = expand(one, "2026-12-14T00:00:00", "2026-12-21T00:00:00");
check("this event: the occurrence moves and is renamed, the rest stay", week.map(o => o.start.slice(8, 13) + (o.title === "Moved" ? "*" : "")).join(" ") === "17T10 18T15* 19T10 20T10", week.map(o => o.start.slice(8, 13) + (o.title === "Moved" ? "*" : "")).join(" "));
check("occurrences carry their recurrence id", week[1]?.recurrenceId === fri);
check("this event changed back clears the override", !overrideOne(one, fri, { title: "t", start: fri, duration: "PT1H" })[fri]);
const gone = { ...daily, recurrenceOverrides: excludeOne(daily, sat) };
check("this event deleted: that day is skipped", days(gone, "2026-12-14", "2026-12-21") === "12-17 12-18 12-20");
const threeDays = ev(thu, "daily", { recurrenceRules: [{ "@type": "RecurrenceRule", frequency: "daily", count: 3 }] });
check("a deleted occurrence still counts toward the count", days({ ...threeDays, recurrenceOverrides: excludeOne(threeDays, fri) }, "2026-12-14", "2026-12-28") === "12-17 12-19");
const moved = shiftSeries(gone, fri, "2026-12-18T11:00:00");
check("all events: the series moves by the occurrence's change", moved.start === "2026-12-17T11:00:00");
check("all events: overrides move with it", Object.keys(moved.recurrenceOverrides ?? {})[0] === "2026-12-19T11:00:00");
const head = endBefore({ ...threeDays, recurrenceOverrides: { ...excludeOne(threeDays, fri) } }, sat);
check("following: the old series ends the day before", head.rules[0]?.until === "2026-12-18T23:59:59" && head.rules[0]?.count === undefined, JSON.stringify(head.rules));
check("following: the count left goes to the new series", head.remaining === 1, String(head.remaining));
check("following: earlier overrides stay with the old series", Object.keys(head.recurrenceOverrides ?? {}).join() === fri);
check("following: the old series stops there", days({ ...daily, recurrenceRules: endBefore(daily, sat).rules }, "2026-12-14", "2026-12-28") === "12-17 12-18");
check("following: later overrides go to the new series, moved", Object.keys(overridesFrom({ ...daily, recurrenceOverrides: excludeOne(daily, sun) }, sat, "2026-12-19T12:00:00") ?? {}).join() === "2026-12-20T12:00:00");
check("a moved occurrence from next week still shows", days({ ...daily, recurrenceOverrides: { "2026-12-22T10:00:00": { start: "2026-12-20T18:00:00" } } }, "2026-12-20", "2026-12-21") === "12-20 12-20");

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
