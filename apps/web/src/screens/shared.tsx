import { Archive, CircleCheck, CircleX, FileText, MailOpen, Plane, Send, Tag, Undo2 } from "lucide-react";
import { Badge } from "@/components/arc/badge/badge";
import type { Intent, Proposal } from "../lib/api";

/** A timeline row without a photo or logo shows an icon for what happened. Never an empty circle or initials. */
export function actionIcon(action: string) {
  const Icon = action === "mail.sent" || action === "proposal.executed" ? Send : action === "mail.labeled" ? Tag : action === "mail.archived" ? Archive
    : action === "mail.read" ? MailOpen : action === "proposal.held" ? Plane : action === "proposal.undone" ? Undo2 : action === "proposal.approved" ? CircleCheck : action === "proposal.rejected" || action === "proposal.failed" ? CircleX : FileText;
  return <Icon size={14} strokeWidth={1.75} />;
}

/** An agent's answer to someone else's invitation, as the owner's own buttons word it. */
export const RSVP_WORD = { accepted: "Accept", tentative: "Maybe", declined: "Decline" } as const;

export function describeShort(i: Intent) {
  if (i.type === "rsvp") return RSVP_WORD[i.answer] + ": " + i.title;
  return i.type === "send" ? "Reply: " + i.subject.replace(/^Re:\s*/i, "") : "Invite: " + i.title;
}
/** Whose invitation an RSVP answers, for the line under its title. */
export const rsvpMeta = (i: Extract<Intent, { type: "rsvp" }>) => (i.organizer.name || i.organizer.email) + "\u2019s invite";
export function RiskBadge({ risk }: { risk: Proposal["risk"] }) {
  if (risk.level === "high") return <Badge size="sm" tone="danger">High risk</Badge>;
  if (risk.level === "medium") return <Badge size="sm" tone="warning">Check details</Badge>;
  return null;
}
export function StatusBadge({ status }: { status: Proposal["status"] }) {
  switch (status) {
    case "pending": return <Badge size="sm" tone="info">Waiting</Badge>;
    case "held": return <Badge size="sm" tone="info">Sending on its own</Badge>;
    case "executed": return <Badge size="sm" tone="success">Done</Badge>;
    case "approved": return <Badge size="sm" tone="success">Approved</Badge>;
    case "rejected": return <Badge size="sm" tone="neutral">Rejected</Badge>;
    case "failed": return <Badge size="sm" tone="danger">Failed</Badge>;
  }
}
