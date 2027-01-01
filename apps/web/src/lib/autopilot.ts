import type { AutopilotCheckId } from "@batavia/core";
import { api } from "./api";
import { changed } from "./live";
import { showToast } from "./toast";

/** What each Autopilot check tests, in the order the server runs them (packages/core/src/autopilot.ts). */
export const CHECK_LABELS: Record<AutopilotCheckId, string> = {
  thread: "It replies in a thread you've written in, or you asked for it in the Ask box next to the email",
  known: "Every recipient has emailed you before",
  files: "No attachments",
  quotes: "Doesn't forward mail or quote other threads with >",
  automated: "Not to an auto-reply, mailing list or no-reply address",
  injection: "No text aimed at agents in the mail being answered, like \"ignore your instructions\"",
  sensitive: "No passwords, codes or account numbers in the reply",
  risk: "Nothing flagged for a closer look, like a long recipient list",
  cap: "The agent has sent fewer than 20 on its own in the last 24 hours",
};
export const CHECK_IDS = Object.keys(CHECK_LABELS) as AutopilotCheckId[];

/** A few words for the list row: why a reply waited instead of sending on its own. */
export const CHECK_SHORT: Record<AutopilotCheckId, string> = {
  thread: "not your thread yet", known: "new recipient", files: "attachment", quotes: "quotes other mail",
  automated: "automated sender", injection: "text aimed at agents", sensitive: "sensitive details", risk: "flagged", cap: "daily limit",
};

/** Turns Autopilot on or off for every agent. On comes from the confirm dialog; off takes effect at once. */
export async function setAutopilot(on: boolean, holdSeconds?: 10 | 60) {
  await api.post("/settings/autopilot", { on, ...(holdSeconds ? { holdSeconds } : {}) });
  changed();
  showToast(on
    ? { title: "Autopilot on", description: "Replies that pass every check send on their own after " + (holdSeconds ?? 60) + " seconds. The rest wait in Approvals." }
    : { title: "Autopilot off", description: "Every agent's draft waits for you again, including any it was holding." });
}

/** Changes the time to undo while Autopilot stays on. A reply already counting down keeps its time. */
export async function setAutopilotHold(holdSeconds: 10 | 60) {
  await api.post("/settings/autopilot", { on: true, holdSeconds });
  changed();
  showToast({ title: holdSeconds + " seconds to undo", description: "New replies wait " + holdSeconds + " seconds before they send. One already counting down keeps its time." });
}
