// Checks the Sieve script built from filters and muted conversations: pnpm --filter @batavia/mcp exec tsx scripts/filters-check.ts
import { describeActions, describeCriteria, hasActions, hasCriteria, matchesFilter, needsText, sieveScript, type MailFilter } from "@batavia/core";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const script = (filters: MailFilter[], muted: string[] = []) => sieveScript({ filters, mutedMessageIds: muted, mailboxPath: id => id === "label-1" ? "Clients/Acme" : null, archive: "Archive", trash: "Deleted Items" });

const none = script([]);
check("no filters: everything is kept in the Inbox", none.includes("else { keep; }") && !none.includes("if header"));
const one = script([{ id: "f-1", from: "billing@acme.test", skipInbox: true, label: "label-1", markRead: true }]);
check("criteria become header tests", one.includes('if header :contains "From" "billing@acme.test" {'));
check("a label files into its full path", one.includes('fileinto "Clients/Acme";'));
check("skip the Inbox sends it to Archive once", one.includes('set "dest" "archive";') && one.includes('elsif string :is "${dest}" "archive" { fileinto "Archive"; }'));
check("mark as read sets the seen flag", one.includes('addflag "\\\\Seen";'));
const both = script([{ id: "f-2", from: "a@b.c", subject: "invoice", star: true }]);
check("two criteria must both match", both.includes('allof (header :contains "From" "a@b.c", header :contains "Subject" "invoice")'));
check("delete wins over the rest", script([{ id: "f-3", subject: "x", trash: true, label: "label-1", skipInbox: true }]).includes('set "trash" "1";') && !script([{ id: "f-3", subject: "x", trash: true, label: "label-1" }]).includes("Clients/Acme"));
check("a filter with no action or no criteria is left out", !script([{ id: "f-4", from: "x" }, { id: "f-5", skipInbox: true }]).includes("if header :contains"));
check("a deleted label is skipped, the rest of the filter stays", (() => { const s = script([{ id: "f-6", from: "x", label: "label-gone", star: true }]); return !s.includes("fileinto \"null") && s.includes('addflag "\\\\Flagged";'); })());
const muted = script([], ["<root@elsewhere.test>", "reply@elsewhere.test", "reply@elsewhere.test"]);
check("muted replies are archived as read and stay muted", muted.includes('if header :contains ["In-Reply-To", "References"] ["<root@elsewhere.test>", "<reply@elsewhere.test>"] {') && muted.includes('addflag "$muted";'));
// A Message-ID is the sender's text. Bare, one like "@" or ".com" matched every reply the owner gets.
const badIds = ["@", ".com", "x", "", "<>", "a@", "@b", "a b@c", "a@b c", "a@b> <d@e", "${dest}@elsewhere.test", "a@${hex:40}", 'a"@b', "a\\@b", "a@b\r\nkeep;", "<a<b@c>"];
const onlyGood = script([], [...badIds, "<good.1@mail.example.org>"]);
check("a muted ID that isn't left@right, or could be read as a variable, is left out (" + badIds.length + " cases)", onlyGood.includes('["In-Reply-To", "References"] ["<good.1@mail.example.org>"] {'), /\["In-Reply-To", "References"\] (.*) \{/.exec(onlyGood)?.[1]);
check("with only such IDs muted there is no mute rule at all", !script([], badIds).includes("In-Reply-To"));

// Text from the owner can't break out of a string, close the rule or add a command.
const hostile = script([{ id: "f-7", from: 'x" { discard; } if true { redirect "evil@elsewhere.test"; } #', subject: "a\\\nb\r\nc", skipInbox: true }]);
check("quotes and backslashes are escaped", hostile.includes('"x\\" { discard; } if true { redirect \\"evil@elsewhere.test\\"; } #"') && hostile.includes('"a\\\\ b c"'), hostile.split("\n").find(l => l.startsWith("if header")));
check("no line of the rule starts a command", !hostile.split("\n").some(l => /^\s*(discard|redirect)\b/.test(l)));
check("the comment line stays one line", hostile.split("\n").filter(l => l.startsWith("# From:")).length === 1);

check("criteria and actions", hasCriteria({ from: " " }) === false && hasCriteria({ subject: "hi" }) && hasActions({ star: true }) && !hasActions({}));
check("describe for the list", describeCriteria({ from: "a@b.c", subject: "x" }) === "From: a@b.c · Subject: x" && describeActions({ skipInbox: true, label: "label-1", markRead: true }, () => "Receipts") === "Skip the Inbox, Mark as read, Apply label Receipts");

// Matching mail already here follows the script's rule: substring, any case, name or address.
const anna = { from: [{ name: "Anna Lee", email: "anna@acme.test" }], subject: "Invoice #42 for December" };
check("matches by address, domain or name", matchesFilter({ from: "anna@acme.test" }, anna) && matchesFilter({ from: "ACME.test" }, anna) && matchesFilter({ from: "anna lee" }, anna));
check("subject words, any case", matchesFilter({ subject: "invoice" }, anna) && !matchesFilter({ subject: "receipt" }, anna));
check("both criteria must match", !matchesFilter({ from: "acme.test", subject: "receipt" }, anna) && matchesFilter({ from: "acme.test", subject: "december" }, anna));
check("no criteria matches nothing", !matchesFilter({ from: "  " }, anna));

// To, words and size: the same rule on the server and for mail already in the mailbox.
const more = script([{ id: "f-10", to: "team@lists.acme.test", hasWords: "unsubscribe", doesntHave: "invoice", sizeOver: 5_000_000, skipInbox: true }]);
check("the body extension is required", more.includes('require ["fileinto", "imap4flags", "variables", "body"];'));
check("To also looks at Cc, as Gmail's does", more.includes('header :contains ["To", "Cc"] "team@lists.acme.test"'));
check("has the words: subject or body", more.includes('anyof (header :contains "Subject" "unsubscribe", body :text :contains "unsubscribe")'));
check("doesn't have: neither subject nor body", more.includes('not anyof (header :contains "Subject" "invoice", body :text :contains "invoice")'));
check("size is a byte test", more.includes("size :over 5000000") && script([{ id: "f-11", sizeUnder: 20_000, star: true }]).includes("size :under 20000"));
check("all criteria must match", more.includes("if allof (header :contains [\"To\", \"Cc\"]"));
check("words can't break out of the string", script([{ id: "f-12", hasWords: 'a" { discard; } #', star: true }]).includes('body :text :contains "a\\" { discard; } #"'));
check("these alone count as criteria", hasCriteria({ to: "x" }) && hasCriteria({ hasWords: "x" }) && hasCriteria({ doesntHave: "x" }) && hasCriteria({ sizeOver: 1 }) && !hasCriteria({ sizeOver: 0 }) && !hasCriteria({ to: "  " }));
check("only word criteria need the message text", needsText({ hasWords: "x" }) && needsText({ doesntHave: "x" }) && !needsText({ to: "x", sizeOver: 5 }));
check("described for the list", describeCriteria({ to: "team@elsewhere.test", hasWords: "sale", doesntHave: "receipt", sizeOver: 5_000_000, sizeUnder: 300_000 }) === "To: team@elsewhere.test · Has: \u201csale\u201d · Doesn\u2019t have: \u201creceipt\u201d · Larger than 5 MB · Smaller than 300 KB");

const msg = { from: [{ name: "Acme", email: "news@acme.test" }], to: [{ email: "me@ours.test" }, { name: "Team", email: "team@lists.acme.test" }], subject: "Big Sale", size: 6_000_000, text: "Click to Unsubscribe here." };
check("existing mail: To matches a Cc'd list", matchesFilter({ to: "lists.acme.test" }, msg));
check("existing mail: words in the body, any case", matchesFilter({ hasWords: "unsubscribe" }, msg) && matchesFilter({ hasWords: "big sale" }, msg));
check("existing mail: doesn't have excludes", !matchesFilter({ doesntHave: "unsubscribe" }, msg) && matchesFilter({ doesntHave: "invoice" }, msg));
check("existing mail: size over and under", matchesFilter({ sizeOver: 5_000_000 }, msg) && !matchesFilter({ sizeUnder: 5_000_000 }, msg));
check("existing mail: every criterion must match", !matchesFilter({ to: "lists.acme.test", hasWords: "invoice" }, msg));

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
