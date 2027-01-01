// Checks the reply-threading helpers on raw messages: pnpm --filter @batavia/mcp exec tsx scripts/threading-check.ts
import { addReference, baseSubject, needsThreadLink, readReplyHeaders } from "@batavia/core";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const enc = (s: string) => new Uint8Array([...s].map(c => c.charCodeAt(0) & 0xff));
const dec = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
const SES = "010001a2-56851f16@email.amazonses.com";
const OURS = "18f231d7.62d94d5c@localhost";

// A Gmail reply as received: folded References, CRLF line endings, a non-ASCII byte in the body.
const gmail = [
  "From: Sam Rivera <sam.rivera@example.com>",
  "Subject: Re: First mail out of Batavia",
  "In-Reply-To: <" + SES + ">",
  "References: <" + SES + ">",
  "\t<older@example.org>",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "hey!\r\n\xc3\xa9 body line\r\n",
].join("\r\n");
const h = readReplyHeaders(enc(gmail));
check("reads From address", h.from === "sam.rivera@example.com", h.from);
check("reads In-Reply-To", h.inReplyTo === SES);
check("reads folded References", h.references.join(" ") === SES + " older@example.org", h.references.join(" "));
check("needs a link when replying through the relay", needsThreadLink(h));
check("base subject strips Re/Fwd chains", baseSubject("Re: FWD: re[2]: First mail") === "first mail");
check("...with spaces and counters in the odd places mail clients put them", baseSubject("  re [2] : fw:AW : x") === "x" && baseSubject("FWD : SV: WG:  Ja") === "ja" && baseSubject("Regarding: x") === "regarding: x" && baseSubject("re  hello") === "re  hello" && baseSubject("Re: [list] Fwd: a") === "[list] fwd: a");
const slow = performance.now();
baseSubject("re" + " ".repeat(80_000) + "x");
check("a subject of 80,000 spaces is read at once", performance.now() - slow < 200, (performance.now() - slow).toFixed(1) + "ms");

const out = dec(addReference(enc(gmail), OURS));
const outHead = out.split("\r\n\r\n")[0]!;
check("References now starts with our ID", outHead.startsWith("References: <" + OURS + "> <" + SES + "> <older@example.org>"), outHead.split("\r\n")[0]);
check("old References and its fold are gone", (outHead.match(/^references:/gim) ?? []).length === 1 && !outHead.includes("\t<older@example.org>"));
check("other headers untouched", outHead.includes("In-Reply-To: <" + SES + ">") && outHead.includes("Subject: Re: First mail out of Batavia"));
check("body untouched, byte for byte", out.endsWith("\r\n\r\nhey!\r\n\xc3\xa9 body line\r\n"));
check("adding twice changes nothing", dec(addReference(enc(out), OURS)) === out);

// LF-only message without a References header.
const bare = "From: someone@example.org\nSubject: Re: Hi\nIn-Reply-To: <" + SES + ">\n\nbody\n";
const bareOut = dec(addReference(enc(bare), OURS));
check("adds References when missing (LF endings)", bareOut.startsWith("References: <" + OURS + ">\nFrom: someone@example.org"), bareOut.split("\n")[0]);
check("LF body untouched", bareOut.endsWith("\n\nbody\n"));

// A reply further down a Gmail conversation: In-Reply-To is Gmail's own message, the relay ID only in References.
const deeper = readReplyHeaders(enc("From: a@elsewhere.test\nSubject: Re: First mail\nIn-Reply-To: <x@mail.elsewhere.test>\nReferences: <" + SES + "> <x@mail.elsewhere.test>\n\nb"));
check("links a reply whose relay ID is only in References", needsThreadLink(deeper));

// Mail that does not need help.
check("ordinary reply needs no link", !needsThreadLink(readReplyHeaders(enc("Subject: Re: x\nIn-Reply-To: <abc@elsewhere.test>\n\nb"))));
check("new mail needs no link", !needsThreadLink(readReplyHeaders(enc("Subject: Hello\n\nb"))));

console.log(failed ? failed + " failed" : "all passed");
process.exitCode = failed ? 1 : 0;
