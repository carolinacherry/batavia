import type { Email } from "./types";

const failed = (v?: string) => v === "fail" || v === "softfail" || v === "permerror";

/**
 * Why a received message may not be from who it says, or null. The domain checks come only from the receiving edge's
 * verdict (Email.auth), which a sender can't forge; a message without one (local mail, the mock) is judged on its From alone.
 */
export function phishingWarning(e: Pick<Email, "from" | "auth">): string | null {
  const from = e.from[0];
  if (!from) return null;
  const domain = from.email.split("@")[1]?.toLowerCase() ?? "";
  const a = e.auth;
  // DMARC failing is the domain saying "not us". Without DMARC, SPF failing with no valid DKIM signature says the same.
  if (a && (a.dmarc === "fail" || (a.dmarc !== "pass" && failed(a.spf) && a.dkim !== "pass")))
    return "It says it's from " + domain + ", but " + domain + " didn't confirm it sent it.";
  // A display name that is itself an address, different from the real one: "support@paypal.com" <x@other.example>.
  const shown = /[^\s<>@"']+@[\w-]+(?:\.[\w-]+)+/.exec(from.name ?? "")?.[0];
  if (shown && shown.toLowerCase() !== from.email.toLowerCase()) return "The name shows " + shown + ", but it came from " + from.email + ".";
  return null;
}

/** Where a reported phishing message is forwarded, when the owner asks: the Anti-Phishing Working Group's intake. */
export const PHISHING_REPORT_ADDRESS = "reportphishing@apwg.org";
