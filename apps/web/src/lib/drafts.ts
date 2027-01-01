import type { Email } from "@batavia/core";
import { openCompose } from "./compose";

/** Reopens a saved new-email draft in the compose window, as it was written. */
export function openDraft(d: Email) {
  const list = (a?: { email: string }[]) => (a ?? []).map(x => x.email).join(", ");
  openCompose({ draftId: d.id, to: list(d.to), cc: d.cc?.length ? list(d.cc) : undefined, bcc: d.bcc?.length ? list(d.bcc) : undefined, subject: d.subject,
    html: d.htmlBody ?? (d.textBody ? "<p>" + d.textBody.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>") + "</p>" : ""), attachments: d.attachments });
}
