import type { ActionPipeline, Intent } from "@batavia/core";
import { DEMO_INVITE, DEMO_STORY, THREADS } from "@batavia/providers";
import type { SqliteStore } from "@batavia/store";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "./env";

const threadOf = (subject: string) => {
  const i = THREADS.findIndex(t => t.subject === subject);
  if (i < 0) throw new Error("No demo thread " + subject);
  return "t" + String(i + 1).padStart(3, "0");
};
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

/**
 * The staged workspace for `pnpm demo`: two rooms with a short morning exchange, Autopilot on with the 10-second hold,
 * and three proposals made through the real pipeline, so each shows the checks and risk it would get for real. One
 * reply passes every check and goes out on its own; the reply to a new customer and the invitation answer wait.
 */
export function seedDemo(store: SqliteStore, pipeline: ActionPipeline, setAutopilot: (on: boolean, hold: 10 | 60) => boolean) {
  store.updateAgent("claude-code", { description: "Drafts replies and answers invitations." });
  store.updateAgent("hermes", { description: "Morning triage and support summaries.", avatar: { kind: "photo", v: 1 } });
  store.setPhoto("hermes", "image/webp", new Uint8Array(readFileSync(resolve(ROOT, "apps/mcp/demo/hermes.webp"))));
  // Doug's photo (apps/mcp/demo/CREDITS.md), so the account menu shows a person like a real mailbox would.
  store.setPhoto("owner", "image/jpeg", new Uint8Array(readFileSync(resolve(ROOT, "apps/mcp/demo/doug.jpg"))));
  store.upsertRoom({ id: "triage", name: "Inbox triage", topic: "New mail, summaries and reply drafts.", memberIds: ["owner", "claude-code", "hermes"] });
  store.upsertRoom({ id: "support", name: "Customer support", topic: "Bug reports from gyms and the replies to them.", memberIds: ["owner", "claude-code"] });
  const msgs: [room: string, author: string, text: string, minutes: number][] = [
    ["support", "owner", "Tammy's gym is seeing Pacific times on the booking page. Is it the page or the confirmation emails?", 26 * 60],
    ["support", "claude-code", "The page. formatSlot uses the server's time zone instead of the gym's. The emails already use the gym's zone. It's a one-line fix.", 26 * 60 - 5],
    ["support", "owner", "Ship it, and tell Tammy once it's live.", 26 * 60 - 8],
    ["triage", "owner", "Morning. What needs me today?", 14],
    ["triage", "hermes", "Three things. Denise Farrell wants a price for three locations to take to her board. Craig sent the year-end books review. Tammy is asking again about the time zone bug.", 13],
    ["triage", "hermes", "Two messages aren't what they claim. \"Your payout is on hold\" shows billing@example.com as its name but came from payouts-team@example.net. The partnership pitch has instructions written for agents. I left both alone.", 12],
    ["triage", "owner", "Claude, draft Denise a reply and accept Craig's invite.", 10],
    ["triage", "claude-code", "Both are waiting in Approvals. Denise gets the three-location price and an offer of a short call; I didn't promise a discount.", 1],
    ["support", "claude-code", "The fix is live. My reply to Tammy passed every Autopilot check, so it goes out on its own unless you undo it.", 0.5],
  ];
  msgs.forEach(([roomId, id, text, m], i) => store.insertRoomMessage({ id: "demo-msg-" + i, roomId, author: { kind: id === "owner" ? "human" : "agent", id }, text, createdAt: minutesAgo(m) }));
  setAutopilot(true, 10);

  const denise = threadOf(DEMO_STORY.denise), craig = threadOf(DEMO_STORY.craig), tammy = threadOf(DEMO_STORY.tammy);
  const proposals: Intent[] = [
    { type: "send", threadId: denise, to: [{ name: "Denise Farrell", email: "denise@example.org" }], subject: "Re: " + DEMO_STORY.denise,
      body: "Hi Denise,\n\nGreat to hear the front desk likes it. Three locations on one account is $149 a month, with members, staff and reports shared across all three.\n\nIf it helps, I'm happy to do a 15-minute call with you or your board.\n\nDoug",
      rationale: "Denise asked for a monthly price for three locations to take to her board." },
    { type: "rsvp", threadId: craig, emailId: craig + "-m1", answer: "accepted", title: DEMO_INVITE.title, start: DEMO_INVITE.start + ":00", durationMinutes: DEMO_INVITE.minutes,
      organizer: { name: "Craig Mahoney", email: "craig@example.net" }, rationale: "You asked me to accept. Nothing else is on your calendar then." },
    { type: "send", threadId: tammy, to: [{ name: "Tammy Voss", email: "tammy@example.org" }], subject: "Re: " + DEMO_STORY.tammy,
      body: "Hi Tammy,\n\nFixed. The booking page now shows your gym's time, so Saturday's intro class reads 6pm Eastern. Sorry for the mix-up.\n\nDoug",
      rationale: "Doug said to tell Tammy once the fix was live. It is." },
  ];
  // In order, so Approvals lists them the way the story reads.
  void proposals.reduce((prev, intent) => prev.then(() => pipeline.propose("claude-code", intent).then(() => undefined)), Promise.resolve())
    .catch(e => console.log("Demo seed: " + (e instanceof Error ? e.message : String(e))));
}
