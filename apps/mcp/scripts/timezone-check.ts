// Checks moving wall-clock times between zones: pnpm --filter @batavia/mcp exec tsx scripts/timezone-check.ts
import { convertLocal, instantOf, isTimeZone, zoneLabel } from "@batavia/core";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const c = (local: string, from: string, to: string) => convertLocal(local, from, to);

check("Tokyo 10am is New York 8pm the evening before", c("2026-12-17T10:00:00", "Asia/Tokyo", "America/New_York") === "2026-12-16T20:00:00", c("2026-12-17T10:00:00", "Asia/Tokyo", "America/New_York"));
check("London 9am is New York 4am in winter", c("2026-12-17T09:00:00", "Europe/London", "America/New_York") === "2026-12-17T04:00:00");
check("London 9am is New York 4am in summer too (both shift)", c("2026-07-01T09:00:00", "Europe/London", "America/New_York") === "2026-07-01T04:00:00");
check("the gap weeks: London 9am is New York 5am on 2027-03-22", c("2027-03-22T09:00:00", "Europe/London", "America/New_York") === "2027-03-22T05:00:00", c("2027-03-22T09:00:00", "Europe/London", "America/New_York"));
check("same zone is unchanged", c("2026-12-17T10:00:00", "America/New_York", "America/New_York") === "2026-12-17T10:00:00");
check("minutes without seconds are accepted", c("2026-12-17T10:30", "UTC", "America/New_York") === "2026-12-17T05:30:00");
check("half-hour zones", c("2026-12-17T10:00:00", "Asia/Kolkata", "UTC") === "2026-12-17T04:30:00");
check("round trip", c(c("2026-12-17T10:00:00", "America/Los_Angeles", "Australia/Sydney"), "Australia/Sydney", "America/Los_Angeles") === "2026-12-17T10:00:00");
check("a skipped spring-forward time lands an hour later", c("2027-03-14T02:30:00", "America/New_York", "UTC") === "2027-03-14T07:30:00", c("2027-03-14T02:30:00", "America/New_York", "UTC"));
check("instant of New York 10am in winter", new Date(instantOf("2026-12-17T10:00:00", "America/New_York")).toISOString() === "2026-12-17T15:00:00.000Z");
check("labels like Google", zoneLabel("America/New_York", Date.parse("2026-12-17T12:00:00Z")) === "(GMT-05:00) New York" && zoneLabel("Asia/Kolkata", Date.parse("2026-12-17T12:00:00Z")) === "(GMT+05:30) Kolkata", zoneLabel("Asia/Kolkata", Date.parse("2026-12-17T12:00:00Z")));
check("known and unknown zones", isTimeZone("Europe/Paris") && !isTimeZone("Mars/Olympus"));

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
