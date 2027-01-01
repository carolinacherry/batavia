import type { Mailbox } from "./api";

/** Labels in display order: each parent followed by its children, with their depth for indenting. */
export function labelTree(mailboxes: Mailbox[]): { label: Mailbox; depth: number }[] {
  const labels = mailboxes.filter(m => m.role === null);
  const out: { label: Mailbox; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const l of labels.filter(x => (x.parentId ?? null) === parent).sort((a, b) => a.name.localeCompare(b.name))) { out.push({ label: l, depth }); walk(l.id, depth + 1); }
  };
  walk(null, 0);
  return out;
}

/** "Clients/Acme" for a nested label, "Clients" for a top one. */
export function labelPath(mailboxes: Mailbox[], id: string): string {
  const parts: string[] = [];
  for (let l = mailboxes.find(m => m.id === id); l; l = l.parentId ? mailboxes.find(m => m.id === l!.parentId) : undefined) parts.unshift(l.name);
  return parts.join("/");
}
