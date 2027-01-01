import type { Human } from "./types";

/** Every address that reaches the owner, lowercased: the one they send from first, then older ones still delivered to them. */
export const ownerAddresses = (owner: Pick<Human, "email" | "aliases">) => [owner.email, ...(owner.aliases ?? [])].map(a => a.trim().toLowerCase());

export const isOwnerAddress = (owner: Pick<Human, "email" | "aliases">, email: string) => ownerAddresses(owner).includes(email.trim().toLowerCase());
