// Checks which screens reload for which changes: pnpm --filter @batavia/web exec tsx src/lib/live.check.ts
import { affects } from "./live";

let failed = 0;
const check = (name: string, ok: boolean) => { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) failed++; };
const batch = (...events: [string, string][]) => ({ n: 1, events: events.map(([kind, subject]) => ({ kind, subject })) });

const message = batch(["room", "triage"], ["audit", ""]);
check("a room message reloads that room", affects(message, "/rooms/triage/messages"));
check("...not another room", !affects(message, "/rooms/hiring/messages"));
check("...and who is typing there", affects(message, "/rooms/triage/typing") && !affects(message, "/rooms/hiring/typing"));
check("...not the inbox", !affects(message, "/threads?mailbox=inbox"));
check("...not the approvals list", !affects(message, "/proposals?status=pending"));
check("new mail reloads the inbox and the open thread", affects(batch(["mail", "x"]), "/threads?mailbox=inbox") && affects(batch(["mail", "x"]), "/threads/t1"));
check("...not a room", !affects(batch(["mail", "x"]), "/rooms/triage/messages"));
check("a proposal reloads approvals, the inbox's draft rows and the sidebar count", ["/proposals?status=pending", "/threads?mailbox=inbox", "/bootstrap"].every(p => affects(batch(["proposal", "p1"]), p)));
check("an agent's photo reloads the agent list, not mail", affects(batch(["photo", "hermes"]), "/agents") && !affects(batch(["photo", "hermes"]), "/threads/t1"));
check("the app's own change reloads everything", affects({ n: 2, events: null }, "/rooms/hiring/messages") && affects({ n: 2, events: null }, "/filters"));
check("a path nobody mapped reloads on any change", affects(batch(["room", "triage"]), "/something-new"));

if (failed) throw new Error(failed + " failed");
console.log("all passed");
