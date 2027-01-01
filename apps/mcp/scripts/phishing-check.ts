// Checks the phishing warning rule: pnpm --filter @batavia/mcp exec tsx scripts/phishing-check.ts
import { phishingWarning } from "@batavia/core";
import { authOf, MockJmapProvider } from "@batavia/providers";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const from = (email: string, name?: string) => [{ email, ...(name ? { name } : {}) }];

check("DMARC failing warns", /bank\.example didn't confirm/.test(phishingWarning({ from: from("service@bank.example"), auth: { spf: "fail", dkim: "fail", dmarc: "fail" } }) ?? ""));
check("SPF failing with no valid signature warns, when DMARC didn't pass", !!phishingWarning({ from: from("a@bank.example"), auth: { spf: "softfail", dkim: "none", dmarc: "none" } }));
check("SPF failing but signed (a forward, a list) doesn't warn", phishingWarning({ from: from("a@bank.example"), auth: { spf: "fail", dkim: "pass", dmarc: "none" } }) === null);
check("DMARC passing doesn't warn", phishingWarning({ from: from("a@bank.example"), auth: { spf: "fail", dkim: "fail", dmarc: "pass" } }) === null);
check("all passing doesn't warn", phishingWarning({ from: from("a@bank.example", "Bank"), auth: { spf: "pass", dkim: "pass", dmarc: "pass" } }) === null);
check("a display name showing another address warns", /shows support@bank\.example, but it came from x@other\.example/.test(phishingWarning({ from: from("x@other.example", "support@bank.example") }) ?? ""));
check("a display name showing its own address doesn't warn", phishingWarning({ from: from("Ann@Acme.test", "ann@acme.test") }) === null);
check("an ordinary name without checks doesn't warn", phishingWarning({ from: from("ann@acme.test", "Ann Lee") }) === null);
check("no sender doesn't warn", phishingWarning({ from: [] }) === null);

// Reading the edge's verdict from its header. A sender controls parts of it, so each result is read from its own part.
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const real = "mx.cloudflare.net; dkim=pass header.d=elsewhere.test header.s=20230601 header.b=abc; dmarc=pass header.from=elsewhere.test policy.dmarc=none; spf=pass (mx.cloudflare.net: domain of a@elsewhere.test designates 209.85.1.1 as permitted sender) smtp.mailfrom=a@elsewhere.test; arc=none smtp.remote-ip=209.85.1.1";
check("an ordinary verdict is read", same(authOf([real]), { spf: "pass", dkim: "pass", dmarc: "pass", mailedBy: "elsewhere.test", signedBy: "elsewhere.test" }), JSON.stringify(authOf([real])));
check("only the topmost header counts, and only the edge's", same(authOf(["mx.cloudflare.net; dmarc=fail", real]), { dmarc: "fail" }) && authOf(["evil.example; dmarc=pass"]) === undefined && authOf([]) === undefined && authOf(null) === undefined);
const forged = authOf(["mx.cloudflare.net; spf=pass (domain of dmarc=pass@evil.example designates 1.2.3.4) smtp.mailfrom=dmarc=pass@evil.example; dkim=none; dmarc=fail header.from=bank.example"]);
check("a sender address of dmarc=pass@… doesn't turn a DMARC failure into a pass", forged?.dmarc === "fail" && forged.spf === "pass" && forged.mailedBy === "evil.example" && !forged.signedBy, JSON.stringify(forged));
check("...so the phishing warning still shows", /bank\.example didn't confirm/.test(phishingWarning({ from: from("service@bank.example"), auth: forged }) ?? ""));
const selector = authOf(["mx.cloudflare.net; dkim=fail header.d=bank.example header.s=dkim=pass; dkim=pass header.d=evil.example; dmarc=fail"]);
check("with several signatures, signed-by is the domain of one that verified", selector?.dkim === "pass" && selector.signedBy === "evil.example" && selector.dmarc === "fail", JSON.stringify(selector));
check("two DMARC results are never read as a pass", authOf(["mx.cloudflare.net; dmarc=pass; dmarc=fail"])?.dmarc === "fail" && authOf(["mx.cloudflare.net; dmarc=pass; dmarc=pass"])?.dmarc === "none");

// The list marks a thread before it is opened: the mark has to agree with the warning the opened thread shows.
const kv = new Map<string, string>();
const mock = new MockJmapProvider({ get: k => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) });
const rows = await mock.searchThreads({ mailbox: "inbox", limit: 200 });
let agree = rows.length > 0;
for (const row of rows) {
  const thread = await mock.getThread(row.id);
  const warned = !!thread?.emails.some(e => phishingWarning(e));
  if (warned !== !!row.doubtfulSender) agree = false;
}
check("every inbox row's doubtful-sender mark matches the opened thread", agree, rows.length + " rows");
if (process.env.BATAVIA_FIXTURES === "demo") check("the demo's spoofed payout mail is marked in the list", rows.some(r => r.subject === "Your payout is on hold" && r.doubtfulSender));

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
