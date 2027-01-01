// Checks that usage counts are opt-in and carry nothing about the owner: pnpm --filter @batavia/mcp exec tsx scripts/usage-check.ts
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };

// A throwaway choice file, never the Mac's own, and no switch left on from the shell.
process.env.BATAVIA_USAGE_FILE = join(mkdtempSync(join(tmpdir(), "batavia-usage-")), "usage.json");
delete process.env.BATAVIA_USAGE_COUNTS;
delete process.env.DO_NOT_TRACK;
const { noteSetupFinished, sendUsage, setUsageChoice, usageState, USAGE_FILE } = await import("../src/usage");

const sent: { url: string; body: Record<string, unknown> }[] = [];
const fetcher = (async (url: string, init?: RequestInit) => { sent.push({ url, body: JSON.parse(String(init?.body)) }); return new Response("{}"); }) as typeof fetch;
const opts = { fetcher, key: "phc_test" };

check("before any choice, nothing is chosen", usageState().choice === null);
check("before any choice, nothing is sent", !(await sendUsage("still_running", opts)) && sent.length === 0);

await setUsageChoice("none", opts);
check("after Don't share, nothing is sent", !(await sendUsage("still_running", opts)) && sent.length === 0);

// Setup's test reply arrives before setup asks about sharing.
await noteSetupFinished(opts);
check("setup finishing before any Share sends nothing", sent.length === 0);

const refusing = (async () => new Response("no", { status: 503 })) as typeof fetch;
await setUsageChoice("share", { fetcher: refusing, key: "phc_test" });
check("an event the service refuses isn't marked as sent", JSON.parse(readFileSync(USAGE_FILE, "utf8")).installedSent !== true);

await setUsageChoice("share", opts);
check("Share sends installed once", sent.length === 1 && sent[0]!.body.event === "installed", JSON.stringify(sent.map(s => s.body.event)));
await setUsageChoice("share", opts);
check("choosing Share again doesn't send installed twice", sent.filter(s => s.body.event === "installed").length === 1);

await noteSetupFinished(opts);
await noteSetupFinished(opts);
check("after Share, setup finished goes out once", sent.filter(s => s.body.event === "setup_finished").length === 1, JSON.stringify(sent.map(s => s.body.event)));
sent.length = 1;

const body = sent[0]!.body as { api_key: string; event: string; distinct_id: string; properties: Record<string, unknown> };
check("an event carries exactly api_key, event, distinct_id and properties", JSON.stringify(Object.keys(body).sort()) === JSON.stringify(["api_key", "distinct_id", "event", "properties"]));
check("its properties are only the app version and macOS, with no profile and no location",
  JSON.stringify(Object.keys(body.properties).sort()) === JSON.stringify(["$geoip_disable", "$ip", "$process_person_profile", "app_version", "macos"]) && body.properties.$ip === null && body.properties.$process_person_profile === false);
const id = JSON.parse(readFileSync(USAGE_FILE, "utf8")).installId as string;
check("the ID is a random UUID made on this Mac", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) && body.distinct_id === id);
check("it goes to PostHog's capture endpoint over https", sent[0]!.url.startsWith("https://us.i.posthog.com/"));

process.env.DO_NOT_TRACK = "1";
check("DO_NOT_TRACK=1 stops it even after Share", !(await sendUsage("still_running", opts)));
delete process.env.DO_NOT_TRACK;
process.env.BATAVIA_USAGE_COUNTS = "off";
check("BATAVIA_USAGE_COUNTS=off stops it too", !(await sendUsage("still_running", opts)));
delete process.env.BATAVIA_USAGE_COUNTS;

check("without a project key, nothing is sent", !(await sendUsage("still_running", { fetcher, key: "" })));
await setUsageChoice("none", opts);
const before = sent.length;
check("switching to Don't share stops sending at once", !(await sendUsage("still_running", opts)) && sent.length === before);
const failing = (async () => { throw new Error("offline"); }) as typeof fetch;
await setUsageChoice("share", opts);
check("an offline Mac never throws", (await sendUsage("still_running", { fetcher: failing, key: "phc_test" })) === false);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
