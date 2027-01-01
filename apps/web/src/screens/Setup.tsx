import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, AtSign, ChartNoAxesColumn, Check, Inbox, Loader2, MailCheck, Send } from "lucide-react";
import { Input } from "@/components/arc/input/input";
import { docUrl, PRODUCT_NAME } from "@batavia/core/brand";
import { api } from "../lib/api";
import { go, goBackToApp } from "../lib/route";
import { showToast } from "../lib/toast";
import styles from "./setup.module.css";
import { BrandMark } from "../components/BrandMark";
import { SharingDialog, USAGE_LEDE, USAGE_TITLE, UsageChoices, UsageRows, WhatsSentDialog } from "./UsageCounts";

const say = (title: string) => showToast({ title });

/** One line per step from a setup script (scripts/setup-address.mjs, scripts/setup-cloudflare.mjs). */
type ScriptRow = { step: string; state: "ok" | "missing" | "unknown"; detail?: string; changed?: boolean; byHand?: boolean };
type Run = { running: boolean; applied: boolean; rows: ScriptRow[]; error?: string };
type TestState = { to: string; sentAt: string; repliedAt?: string };
type SetupState = { address: string | null; sending: boolean; test: TestState | null; runs: { address?: Run; receive?: Run; send?: Run }; signIn: { url?: string; state: "starting" | "waiting" | "done" | "failed"; detail?: string } | null };

type Row = { label: string; detail?: string; state: "done" | "working" | "waiting" };
function Checklist({ rows }: { rows: Row[] }) {
  return (
    <ul className={styles.checks} aria-live="polite">
      {rows.map(r => (
        <li key={r.label} className={styles.check} data-state={r.state}>
          <span className={styles.tick} aria-hidden="true">{r.state === "done" ? <Check size={12} strokeWidth={2.5} /> : r.state === "working" ? <Loader2 size={14} strokeWidth={2} className={styles.spin} /> : null}</span>
          <span className={styles.label}>{r.label}{r.detail && <span className={styles.note}>{r.detail}</span>}</span>
        </li>
      ))}
    </ul>
  );
}

// The scripts speak to someone at a Terminal; the page says the same thing for someone clicking.
const needsSignIn = (r: ScriptRow) => r.state !== "ok" && /wrangler login|not signed in/i.test(r.detail ?? "");
function plain(r: ScriptRow): string | undefined {
  if (r.state === "ok") return undefined;
  if (needsSignIn(r)) return "Needs your Cloudflare sign-in";
  return r.detail?.replace(/\. Run node scripts\/[^.]*\.?$/, "").replace(/^Run node scripts\/\S+ /, "");
}
/** The scripts name Cloudflare's parts; the page names what each one does for you. */
const NAMES: [RegExp, string][] = [
  [/^R2 bucket batavia-spool$/, "Storage for mail while this Mac sleeps"],
  [/^R2 bucket batavia-backups$/, "Storage for backups"],
  [/^Inbound secret in the Keychain$/, "A key only this Mac and Cloudflare share"],
  [/^Worker batavia-inbound$/, "Mail receiver"],
  [/^Worker has the inbound secret$/, "Mail receiver has the key"],
  [/^Mail to (\S+) goes to the Worker$/, "$1 routed here"],
  [/^Tunnel batavia-ingest$/, "Tunnel to this Mac"],
  [/^Tunnel token in the Keychain$/, "Tunnel key on this Mac"],
  [/^Private route from the Worker to this Mac$/, "Private route for mail through the tunnel"],
  [/^Tunnel connected from this Mac$/, "Tunnel connected"],
  [/^Nightly backup scheduled$/, "Backup every night at 3:30"],
  [/^First backup made$/, "First backup saved to Cloudflare"],
];
const named = (step: string) => { for (const [re, name] of NAMES) if (re.test(step)) return step.replace(re, name); return step; };
/** A script's rows as checklist rows, plus a spinner row while it's still going. */
function rowsOf(run: Run | undefined, waiting: string): Row[] {
  if (!run) return [{ label: waiting, state: "working" }];
  const rows: Row[] = run.rows.map(r => ({ label: named(r.step), detail: plain(r), state: r.state === "ok" ? "done" : "waiting" }));
  if (run.running) rows.push({ label: run.applied ? "Setting up" : "Checking", state: "working" });
  if (run.error) rows.push({ label: run.error, state: "waiting" });
  return rows;
}
const allOk = (run?: Run) => !!run && !run.running && !run.error && run.rows.length > 0 && run.rows.every(r => r.state === "ok");

type Step = { icon: ReactNode; done: boolean; short: string; title: string; lede: string; body: ReactNode;
  action: { label: string; out?: boolean; busy?: boolean; disabled?: boolean; run: () => void }; hint?: ReactNode;
  /** In place of the one action: a choice between equal buttons (usage counts). */
  choice?: ReactNode };

/**
 * First-run setup: one card on a plain page, after Cloudflare's own sign-in pages. The night scene stays with the
 * intro and Welcome. Each card: what this step does, what it needs, one action; quiet links below.
 * Cards 1 to 3 run the setup scripts on this Mac; card 4 sends a real test and waits for the reply.
 */
export function SetupScreen({ step }: { step?: number }) {
  const [state, setState] = useState<SetupState | null>(null);
  // Usage counts are asked once per Mac: no card when a choice exists or they're off for this run.
  const [usage, setUsage] = useState<{ choice: "share" | "none" | null; off: boolean } | null>(null);
  useEffect(() => { api.get<{ choice: "share" | "none" | null; off: boolean }>("/usage").then(setUsage, () => {}); }, []);
  const [whatsSent, setWhatsSent] = useState(false);
  const [usageChosen, setUsageChosen] = useState<"share" | "none" | null>(null);
  // A choice made on this page keeps its card up until the page is left, so the check and the confirmation are seen.
  const usageAsked = !usageChosen && !!usage && (usage.off || usage.choice !== null);
  const toInbox = () => go({ screen: "mail", mailbox: "inbox" });
  const [domain, setDomain] = useState("");
  const [local, setLocal] = useState("");
  const address = (local.trim() + "@" + domain.trim()).toLowerCase();

  const refresh = useCallback(() => api.get<SetupState>("/setup").then(s => { setState(s); return s; }), []);
  const run = useCallback((card: "address" | "receive" | "send", apply: boolean, who?: string) =>
    api.post<SetupState>("/setup/run", { card, apply, ...(who ? { address: who } : {}) }).then(setState, (e: Error) => say(e.message)), []);

  // A Mac that already has an address is checked on every card as the page opens, so a finished setup shows as finished.
  const [returning, setReturning] = useState(false);
  // The address this Mac already has fills card 1, so a Mac that's set up opens with every row ticked.
  useEffect(() => {
    // In development React runs this effect twice; the first pass is dropped here so the address check starts once.
    let dropped = false;
    refresh().then(s => {
      if (dropped || !s.address) return;
      setReturning(true);
      const [l, d] = s.address.split("@");
      setLocal(l ?? ""); setDomain(d ?? "");
      if (!s.runs.address) run("address", false, s.address);
    }, () => {});
    return () => { dropped = true; };
  }, [refresh, run]);
  // While a script runs or a sign-in waits, ask again every second for the rows done so far.
  const busy = !!state && (!!state.runs.address?.running || !!state.runs.receive?.running || !!state.runs.send?.running || (!!state.test && !state.test.repliedAt) || state.signIn?.state === "waiting" || state.signIn?.state === "starting");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => { refresh().catch(() => {}); }, 1000);
    return () => clearInterval(t);
  }, [busy, refresh]);
  // A run started somewhere else (another tab, or this page on another device) shows when this tab is looked at again.
  useEffect(() => {
    const look = () => { if (document.visibilityState === "visible") refresh().catch(() => {}); };
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => { window.removeEventListener("focus", look); document.removeEventListener("visibilitychange", look); };
  }, [refresh]);

  // Four cards, and a fifth for usage counts until they have been asked on this Mac.
  const at = Math.min(Math.max(step ?? 1, 1), usageAsked ? 4 : 5) - 1;
  const setAt = (i: number) => go({ screen: "setup", step: i + 1 });
  // Card 2 checks Cloudflare when it opens, once an address exists. It takes a little while: each row is one call to Cloudflare.
  // On a returning Mac the checks run one after another without waiting for their cards: address, then receive, then send.
  const addressChecked = !!state?.runs.address && !state.runs.address.running;
  const receiveChecked = !!state?.runs.receive && !state.runs.receive.running;
  useEffect(() => {
    if ((at === 1 || (returning && addressChecked)) && state?.address && !state.runs.receive) run("receive", false);
  }, [at, returning, addressChecked, state?.address, state?.runs.receive, run]);
  // Card 3 checks sending when it opens.
  useEffect(() => {
    if ((at === 2 || (returning && receiveChecked)) && state?.address && !state.runs.send) run("send", false);
  }, [at, returning, receiveChecked, state?.address, state?.runs.send, run]);
  // Once the Cloudflare sign-in is approved, make what's missing.
  const signedIn = state?.signIn?.state === "done";
  useEffect(() => {
    if (signedIn && state?.runs.receive && !state.runs.receive.running && !allOk(state.runs.receive)) run("receive", true);
    // Only when the sign-in finishes, not on every poll.
  }, [signedIn]); // eslint-disable-line react-hooks/exhaustive-deps

  const addressRun = state?.runs.address?.rows.length || state?.runs.address?.running ? state.runs.address : undefined;
  const addressDone = allOk(addressRun) && state?.address === address;
  const receive = state?.runs.receive;
  const receiveDone = allOk(receive);
  const signInNeeded = !!receive?.rows.some(needsSignIn);
  const fixable = !!receive?.rows.some(r => r.state === "missing" && !r.byHand);
  // When backups are the one thing left, the button names it.
  const onlyBackupLeft = !!receive && receive.rows.filter(r => r.state !== "ok").every(r => /backup/i.test(r.step));

  const sending = state?.runs.send;
  // The app already sends when the API started with the relay ready; a check run since then can also say so. The
  // tick holds while that check runs, and drops only if the finished check finds something missing.
  const sendDone = allOk(sending) || (!!state?.sending && (!!sending?.running || !sending?.rows.some(r => r.state !== "ok")));
  const [resendKey, setResendKey] = useState("");
  const [resendOpened, setResendOpened] = useState(false);
  const keyMissing = !!sending?.rows.some(r => r.step === "Resend key in the Keychain" && r.state !== "ok");
  // Adding the domain and its DNS records both happen in Resend's dashboard.
  const inResend = !!sending?.rows.some(r => (r.step === "DNS records for sending" || r.step.endsWith(" added in Resend")) && r.state === "missing");
  const domainMissing = !!sending?.rows.some(r => r.step.endsWith(" added in Resend") && r.state === "missing");
  const openResend = () => { window.open(domainMissing ? "https://resend.com/domains/add" : "https://resend.com/domains", "_blank", "noopener"); setResendOpened(true); };
  const sendFixable = !!sending?.rows.some(r => r.state === "missing" && !r.byHand);
  // The Send rows change in Resend's dashboard, outside this page, and the API keeps the last result across a reload.
  // So an unfinished Send card checks again when the page loads with an earlier result, and when the window or tab
  // comes back. A check changes nothing.
  const sendUnfinished = at === 2 && !!state?.address && !!sending && !sending.running && !sendDone && !keyMissing && !resendKey;
  const loadedWithSendResult = useRef<boolean | null>(null);
  if (state && loadedWithSendResult.current === null) loadedWithSendResult.current = !!state.runs.send;
  const sendRecheckedAt = useRef(0);
  useEffect(() => {
    if (!sendUnfinished) return;
    // Focus and visibility both fire when a tab comes back; one check is enough.
    const recheck = () => {
      if (document.visibilityState !== "visible" || Date.now() - sendRecheckedAt.current < 3000) return;
      sendRecheckedAt.current = Date.now();
      run("send", false);
    };
    if (loadedWithSendResult.current) { loadedWithSendResult.current = false; recheck(); }
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => { window.removeEventListener("focus", recheck); document.removeEventListener("visibilitychange", recheck); };
  }, [sendUnfinished, run]);
  // A pasted key goes to the Keychain first; then the script runs with it.
  const saveKeyAndSetUp = async () => {
    if (resendKey.trim()) {
      const saved = await api.post("/setup/resend-key", { key: resendKey.trim() }).then(() => true, (e: Error) => { say(e.message); return false; });
      if (!saved) return;
      setResendKey("");
    }
    run("send", true);
  };
  const [testTo, setTestTo] = useState("");
  const testToSelf = !!state?.address && testTo.trim().toLowerCase() === state.address.toLowerCase();
  const test = state?.test ?? null;
  // Back on the page after a reload, the field shows where the test went, so the card says it's still waiting.
  useEffect(() => { if (test?.to) setTestTo(to => to || test.to); }, [test?.to]);
  const sendTest = () => api.post<{ test: TestState }>("/setup/test", { to: testTo.trim() })
    .then(r => setState(s => s && { ...s, test: r.test }), (e: Error) => say(e.message));
  const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  const signIn = async () => {
    const s = await api.post<SetupState["signIn"]>("/setup/signin").catch((e: Error) => { say(e.message); return null; });
    if (s?.url) window.open(s.url, "_blank", "noopener");
    refresh().catch(() => {});
  };
  const copySignIn = () => state?.signIn?.url && navigator.clipboard.writeText(state.signIn.url).then(() => say("Link copied"));

  const steps: Step[] = [
    {
      icon: <AtSign size={18} strokeWidth={1.75} />, done: addressDone, short: "Address",
      title: "Your address", lede: "Use a domain you own. Its DNS has to be on Cloudflare. The free plan is fine.",
      body: (
        <div className={styles.fields}>
          <Input label="Domain" placeholder="yourdomain.com" value={domain} onChange={e => setDomain(e.target.value)} spellCheck={false} autoCapitalize="off" />
          <div className={styles.address}>
            <Input label="Name" placeholder="you" value={local} onChange={e => setLocal(e.target.value)} spellCheck={false} autoCapitalize="off" />
            <span className={styles.at}>@{domain.trim() || "yourdomain.com"}</span>
          </div>
          {addressRun && <Checklist rows={rowsOf(addressRun, "Checking")} />}
        </div>
      ),
      action: addressDone ? { label: "Continue", run: () => setAt(1) }
        : { label: addressRun?.running ? "Setting up" : "Set up " + (domain.trim() ? address : "your address"), busy: addressRun?.running,
            disabled: !local.trim() || !domain.trim() || addressRun?.running, run: () => run("address", true, address) },
    },
    {
      icon: <Inbox size={18} strokeWidth={1.75} />, done: receiveDone, short: "Receive",
      title: "Receive mail", lede: "Cloudflare takes in " + (state?.address ? "mail for " + state.address : "your mail") + " and holds it while this Mac sleeps. It also stores an encrypted backup of your mail every night. Allow access once and Batavia sets up the rest.",
      body: !state || state.address ? <Checklist rows={rowsOf(receive, "Checking Cloudflare")} /> : <p className={styles.hint}>Set up your address first.</p>,
      action: receiveDone ? { label: "Continue", run: () => setAt(2) }
        : receive?.running ? { label: receive.applied ? "Setting up" : "Checking", busy: true, disabled: true, run: () => {} }
        : signInNeeded && !signedIn ? { label: state?.signIn?.state === "waiting" ? "Waiting for Cloudflare" : "Allow in Cloudflare", out: true, busy: state?.signIn?.state === "waiting", run: signIn }
        : fixable ? { label: onlyBackupLeft ? "Turn on nightly backup" : "Set up", run: () => run("receive", true) }
        : { label: "Check again", disabled: !state?.address, run: () => run("receive", false) },
      hint: !signInNeeded ? undefined
        // A sign-in that ended without approval says why under the button; its link no longer works, so it isn't offered.
        : state?.signIn?.state === "failed" ? state.signIn.detail
        : state?.signIn?.state === "waiting" && state.signIn.url ? <>Signed in to Cloudflare in a different browser? <button type="button" className={styles.inline} onClick={copySignIn}>Copy the link</button> and open it there.</> : undefined,
    },
    {
      icon: <Send size={18} strokeWidth={1.75} />, done: sendDone, short: "Send",
      title: "Send mail", lede: "Paste a full-access API key from Resend. It goes in your Mac's Keychain.",
      body: (
        <div className={styles.fields}>
          {(keyMissing || resendKey) && <Input label="Resend API key" type="password" placeholder="re_…" value={resendKey} onChange={e => setResendKey(e.target.value)} autoComplete="off" />}
          {!state || state.address ? <Checklist rows={rowsOf(sending, "Checking Resend")} /> : <p className={styles.hint}>Set up your address first.</p>}
        </div>
      ),
      action: sendDone ? { label: "Continue", run: () => setAt(3) }
        : sending?.running ? { label: sending.applied ? "Setting up" : "Checking", busy: true, disabled: true, run: () => {} }
        : keyMissing || resendKey.trim() ? { label: "Save key and set up", disabled: !resendKey.trim(), run: saveKeyAndSetUp }
        : inResend ? (resendOpened ? { label: "Check again", run: () => run("send", true) } : { label: "Open Resend", out: true, run: openResend })
        : sendFixable ? { label: "Set up", run: () => run("send", true) }
        : { label: "Check again", disabled: !state?.address, run: () => run("send", false) },
      hint: inResend && !sending?.running ? (resendOpened ? <>If Cloudflare asked you to log in, go back to Resend and click Auto configure again. Then check again here. <button type="button" className={styles.inline} onClick={openResend}>Open Resend again</button></> : <>Resend opens in a new tab. Use the browser where you're signed in to the Resend account you made for this address. Already done there? <button type="button" className={styles.inline} onClick={() => run("send", true)}>Check again</button></>) : undefined,
    },
    {
      icon: <MailCheck size={18} strokeWidth={1.75} />, done: !!test?.repliedAt, short: "Test",
      title: "Send yourself a test", lede: "Send a test to another address of yours, then reply from there. Your reply shows up here.",
      body: (
        <div className={styles.fields}>
          <Input label="Send to" type="email" placeholder="you@example.com" value={testTo} onChange={e => setTestTo(e.target.value)} spellCheck={false} autoCapitalize="off" />
          {test && <Checklist rows={[
            { label: "Sent to " + test.to, detail: time(test.sentAt), state: "done" },
            test.repliedAt ? { label: "Your reply arrived", detail: time(test.repliedAt), state: "done" } : { label: "Waiting for your reply", detail: "It can take a minute or two to arrive. This page updates by itself.", state: "working" },
          ]} />}
        </div>
      ),
      action: test?.repliedAt ? (usageAsked ? { label: "Finish", run: () => go({ screen: "mail", mailbox: "inbox" }) } : { label: "Continue", run: () => setAt(4) })
        : test && test.to === testTo.trim().toLowerCase() ? { label: "Waiting for your reply", busy: true, disabled: true, run: () => {} }
        : { label: test ? "Send another test" : "Send test", disabled: !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(testTo.trim()) || !sendDone || testToSelf, run: sendTest },
      hint: !sendDone && !test ? "Finish the Send step first." : testToSelf ? "That's the address you just set up. Use another one you can reply from." : undefined,
    },
    // Last, and only once per Mac: whether to send anonymous usage counts. Off for this run (DO_NOT_TRACK): not asked.
    ...(usageAsked ? [] : [{
      icon: <ChartNoAxesColumn size={18} strokeWidth={1.75} />, done: !!usageChosen, short: "Analytics",
      title: USAGE_TITLE, lede: USAGE_LEDE,
      body: <UsageRows onWhatsSent={() => setWhatsSent(true)} />,
      action: { label: "", run: () => {} },
      // Share is confirmed in a dialog that says where to turn it off. Don't share shows the check for a moment, then the inbox opens.
      choice: <UsageChoices onChosen={share => { setUsageChosen(share ? "share" : "none"); if (!share) setTimeout(toInbox, 700); }} />,
    } satisfies Step]),
  ];
  const current = steps[at]!;
  // Opened without a step on a returning Mac (the Mail status link): once the checks are back, go to the first step
  // that isn't done, or to the test when all are.
  const sendChecked = !!state?.runs.send && !state.runs.send.running;
  const landed = useRef(false);
  const firstOpen = steps.slice(0, 3).findIndex(x => !x.done);
  useEffect(() => {
    if (landed.current || step !== undefined || !returning || !addressChecked || !receiveChecked || !sendChecked) return;
    landed.current = true;
    setAt(firstOpen < 0 ? 3 : firstOpen);
  });
  // Those checks take a while (the Cloudflare ones are a call each), and until they're back the page sits on the first card.
  const findingPlace = step === undefined && returning && !(addressChecked && receiveChecked && sendChecked);
  const next = () => { if (!current.action.disabled) current.action.run(); };

  // Arrow keys move between steps, as in the intro, except while typing in a field. Right only goes to steps already reached.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof HTMLElement && e.target.closest("input, textarea"))) return;
      if (e.key === "ArrowRight" && current.done) { e.preventDefault(); setAt(at + 1); }
      if (e.key === "ArrowLeft" && at > 0) { e.preventDefault(); setAt(at - 1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div className={styles.page}>
      {/* What this page is, before anything else: the product, then the task. */}
      <header className={styles.intro}>
        <span className={styles.wordmark}><BrandMark size={15} />{PRODUCT_NAME}</span>
        <h1 className={styles.heading}>Set up your mail</h1>
        <p className={styles.sub} role="status">{findingPlace ? <><Loader2 size={13} strokeWidth={2} className={styles.spin + " " + styles.subSpin} aria-hidden="true" />Checking your setup. This takes up to a minute.</> : (["", "One step", "Two steps", "Three steps", "Four steps", "Five steps"][steps.length] ?? steps.length + " steps") + "."}</p>
      </header>
      {/* Where you are: one segment per step, named, ticked when it is done. A step opens once it is done or every step before it is. */}
      <nav className={styles.steps} aria-label="Setup steps">
        <ol>
          {steps.map((x, i) => (
            <li key={x.short} data-state={i === at ? "current" : x.done ? "done" : "next"} data-done={x.done || undefined}>
              <button type="button" disabled={i > at && !x.done && !steps.slice(0, i).every(s => s.done)} aria-current={i === at ? "step" : undefined} onClick={() => setAt(i)}>
                <span className={styles.bar} aria-hidden="true" />
                <span className={styles.name}>{x.done && <Check size={12} strokeWidth={2.5} aria-hidden="true" />}{x.short}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <main className={styles.card} aria-label={"Set up your mail, step " + (at + 1) + " of " + steps.length}>
        {/* Every step is rendered in the same spot, the others hidden, so the card is always as tall as the tallest step
            and nothing around it moves between steps. Each part (header, body) stacks on its own. */}
        <div className={styles.stack + " " + styles.headStack}>
          {steps.map((x, i) => (
            <header key={x.short} className={styles.head} data-current={i === at || undefined} inert={i !== at || undefined} aria-hidden={i !== at || undefined}>
              <span className={styles.icon} aria-hidden="true">{x.icon}{x.done && <span className={styles.badge}><Check size={10} strokeWidth={3} /></span>}</span>
              <div>
                <h2 className={styles.title}>{x.title}</h2>
                <p className={styles.lede}>{x.lede}</p>
              </div>
            </header>
          ))}
        </div>
        <div className={styles.stack + " " + styles.bodyStack}>
          {steps.map((x, i) => (
            // A form, so Enter in a field takes the step's action.
            <form key={x.short} className={styles.body} data-current={i === at || undefined} inert={i !== at || undefined} aria-hidden={i !== at || undefined}
              onSubmit={e => { e.preventDefault(); next(); }}>
              {x.body}
              {/* The step's one action, the card's full width, always at the bottom so it never moves between steps. The arrow
                  says where it goes: on to the next step, or out to Cloudflare. */}
              <div className={styles.actions}>
                {x.hint && <p className={styles.hint}>{x.hint}</p>}
                {x.choice ?? (
                  <button type="submit" className={styles.action} disabled={x.action.disabled} aria-busy={x.action.busy || undefined}>
                    <span>{x.action.label}</span>
                    {x.action.busy ? <Loader2 size={16} strokeWidth={2} className={styles.spin} aria-hidden="true" />
                      : x.action.out ? <ArrowUpRight size={16} strokeWidth={2} aria-hidden="true" /> : <ArrowRight size={16} strokeWidth={2} aria-hidden="true" />}
                  </button>
                )}
              </div>
            </form>
          ))}
        </div>
        <footer className={styles.foot}>
          {at > 0 && <><button type="button" className={styles.link} onClick={() => setAt(at - 1)}>Back</button><span aria-hidden="true">·</span></>}
          <a className={styles.link} href={docUrl("docs/cloudflare.md")} target="_blank" rel="noreferrer">Setup docs</a><span aria-hidden="true">·</span>
          <button type="button" className={styles.link} onClick={goBackToApp}>Finish later</button>
        </footer>
      </main>
      <WhatsSentDialog open={whatsSent} onOpenChange={setWhatsSent} />
      <SharingDialog open={usageChosen === "share"} onClose={toInbox} />
    </div>
  );
}
