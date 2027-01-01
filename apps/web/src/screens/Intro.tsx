import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/arc/button/button";
import { GlassActionButton } from "@/components/liquid-glass/glass-action-button";
import { ArrowRight, ArrowUpRight, ChartLine, FilePenLine, ListChecks, Monitor, Route as RouteIcon, ScanText, Timer } from "lucide-react";
import { readStored, writeStored } from "../lib/persist";
import { go, goBackToApp } from "../lib/route";
import { api, type Bootstrap } from "../lib/api";
import { changed } from "../lib/live";
import { SOURCE_URL } from "@batavia/core/brand";
import styles from "./intro.module.css";
import { BrandMark } from "../components/BrandMark";

const Out = () => <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />;
const ext = { target: "_blank", rel: "noopener noreferrer" } as const;

/** The four cards, in order. Each is plain content; the frame around them is IntroScreen. */
const STEPS: { title: ReactNode; body: ReactNode; visual: ReactNode }[] = [
  {
    title: "Your mail on your own server, with your own agents.",
    body: "One open app for your mail, your calendar and your AI agents. They read your mail and draft replies. You decide what they do on their own.",
    visual: (
      <div className={styles.box}><div className={styles.verbs}>
        <div className={styles.verb}><ScanText size={18} strokeWidth={1.75} aria-hidden="true" /><b>Agents read</b><span>The mail, calendar and contacts you allow</span></div>
        <div className={styles.verb}><FilePenLine size={18} strokeWidth={1.75} aria-hidden="true" /><b>Agents propose</b><span>Replies and invites, with reasons</span></div>
        <div className={styles.verb}><ListChecks size={18} strokeWidth={1.75} aria-hidden="true" /><b>You approve</b><span>Each draft, unless you let Autopilot send routine replies</span></div>
      </div></div>
    ),
  },
  {
    title: "Google now stands between you and your agents.",
    body: "From February 1, 2027, AI agents have to reach Google Workspace data through Google's own MCP servers or CLI.",
    visual: (
      <div className={styles.box}>
        <div className={styles.rules}>
          <div className={styles.rule}><RouteIcon size={18} strokeWidth={1.75} aria-hidden="true" /><span>Agents have to go through Google&apos;s servers</span></div>
          <div className={styles.rule}><Timer size={18} strokeWidth={1.75} aria-hidden="true" /><span>What agents derive from that access, such as memory indexes and user profiles, can&apos;t be stored for more than 30&nbsp;days</span></div>
          <div className={styles.rule}><ChartLine size={18} strokeWidth={1.75} aria-hidden="true" /><span>From April&nbsp;1,&nbsp;2027, projects move to Google&apos;s standard rate limits unless they pay for a higher tier</span></div>
        </div>
        <div className={styles.sources}>
          <a className={styles.source} href="https://workspaceupdates.googleblog.com/2026/11/mcp-servers-cli-standardized-usage-tiers-now-available.html" {...ext}>Google&apos;s announcement<Out /></a>
          <a className={styles.source} href="https://workspace.google.com/terms/ai-tools" {...ext}>The addendum<Out /></a>
        </div>
      </div>
    ),
  },
  {
    title: "Built on open source.",
    body: "Batavia is fully open source under Apache 2.0, and is built on the work listed here.",
    visual: (
      <div className={styles.box + " " + styles.credits}>
        {([
          ["https://stalw.art", "Stalwart", "JMAP mail and calendar server · AGPL-3.0"],
          ["https://modelcontextprotocol.io", "Model Context Protocol", "How agents connect"],
          ["https://uiarc.dev", "Arc UI", "Interface components"],
          ["https://github.com/bilalgursen/liquid-glass", "Liquid Glass", "Bilal Abdullah Gürşen · MIT"],
          ["https://glimm.dev", "glimm", "The page sweep · Noman Ijaz · MIT"],
        ] as const).map(([href, name, meta]) => (
          <a key={name} className={styles.credit} href={href} {...ext}><b>{name}<span className={styles.out}><Out /></span></b><span>{meta}</span></a>
        ))}
        <div className={styles.credit} data-static="">
          <b className={styles.multi}><a href="https://motion.dev" {...ext}>Motion</a> · <a href="https://lucide.dev" {...ext}>Lucide</a> · <a href="https://react.dev" {...ext}>React</a> · <a href="https://phosphoricons.com" {...ext}>Phosphor</a></b>
          <span>MIT · ISC · MIT · MIT</span>
        </div>
        <a className={styles.credit} href="https://pixabay.com/videos/fog-city-night-street-streetlight-192731/" {...ext}><b>Fog street footage<span className={styles.out}><Out /></span></b><span>Atipaats on Pixabay</span></a>
      </div>
    ),
  },
  {
    title: "Nobody gets to gatekeep your inbox.",
    body: "Batavia was built because your agents should be able to work in your inbox without asking a platform for permission. It runs on your machine. Cloudflare brings mail in and Resend sends it out, and your mail and your agents' keys stay on your machine.",
    visual: (
      <>
        <div className={styles.box + " " + styles.route} aria-label="Mail comes in through Cloudflare to your machine and goes out through Resend">
          <div className={styles.path}>
            <span className={styles.hop}>Cloudflare<small>mail in</small></span><i />
            <span className={styles.home}><Monitor size={14} strokeWidth={1.75} aria-hidden="true" />Your machine</span><i />
            <span className={styles.hop}>Resend<small>mail out</small></span>
          </div>
          <p className={styles.routeNote}>You use your own Cloudflare and Resend accounts, and both have free plans.</p>
        </div>
      </>
    ),
  },
];

function CoffeeCup() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 2v2M14 2v2M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1" /><path d="M6 2v2" /></svg>;
}

/** One dot per step of the first run: Welcome, then the four cards. */
export function StepDots({ at }: { at: number }) {
  return <div className={styles.dots} aria-hidden="true">{[null, ...STEPS].map((_, i) => <i key={i} data-on={i === at || undefined} />)}</div>;
}
/**
 * On first launch, whether the intro should lead to the setup page: true while a setup step is not done. A test mail
 * that came back settles it, and so do three steps that look done. The sample inbox has no mail to set up.
 */
export function useSetupPending(firstRun: boolean) {
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!firstRun) return;
    api.get<{ demo?: boolean; test: { repliedAt?: string | null } | null; steps?: { address: boolean; receive: boolean; send: boolean } }>("/setup")
      .then(s => setPending(!s.demo && !s.test?.repliedAt && !(s.steps?.address && s.steps.receive && s.steps.send)), () => {});
  }, [firstRun]);
  // A browser new to an account that has seen the intro asks before bootstrap says so: that answer is dropped.
  return firstRun && pending;
}
/** The setup page with no step named: it checks each step and opens the first that isn't done. */
export const toSetup = () => go({ screen: "setup" });
/** The first run is over: recorded in this browser for the next first paint, and with the account for every other browser. */
export const markIntroSeen = () => { writeStored("local", "onboarding.seen", true); void api.postTwice("/settings/intro-seen").then(() => changed(), () => {}); };
/** Whether the intro has been seen before, by this browser's record or the account's. */
export function useRevisit(boot: Bootstrap | null) {
  const [here] = useState(() => readStored("local", "onboarding.seen", false));
  return here || !!boot?.introSeen;
}

/** The cards' addresses start after Welcome's: #/intro/2 is the first card. */
const FIRST_CARD = 2;
const SWEEP_BLUE = ["#0b3fb8", "#0a6cff", "#5aa9ff", "#d6e9ff"];

/**
 * What Batavia is, why it exists, what it is built on and who made it. Welcome is the step before the first card, on
 * first launch and when reopened from About Batavia. All four cards sit in one grid cell, so the card is always as
 * tall as the tallest and only the content moves, sideways.
 */
export function IntroScreen({ step = FIRST_CARD, boot }: { step?: number; boot: Bootstrap | null }) {
  const revisit = useRevisit(boot);
  const setupPending = useSetupPending(!revisit);
  const [at, setAt] = useState(Math.min(Math.max(step - FIRST_CARD, 0), STEPS.length - 1));
  const [dir, setDir] = useState(1);
  // The slide lives in the address, so a reload stays on it. Replaced, not pushed: Back leaves the intro instead of
  // stepping through every slide, and replacing the address fires no hashchange, so nothing re-renders.
  useEffect(() => { if (location.hash.startsWith("#/intro")) history.replaceState(history.state, "", "#/intro/" + (at + FIRST_CARD)); }, [at]);
  const last = at === STEPS.length - 1;
  // Skip leaves the whole first run, the same as Skip on Welcome.
  const leave = () => { markIntroSeen(); if (setupPending) toSetup(); else goBackToApp(); };
  const move = (n: number) => { setDir(n > at ? 1 : -1); setAt(n); };
  // Welcome is the step before the first card.
  const back = () => at > 0 ? move(at - 1) : go({ screen: "welcome" });
  // Begin, on the last card, ends the first run at connecting an agent, or at the setup page while mail isn't set up.
  const begin = () => { markIntroSeen(); if (setupPending) toSetup(); else go({ screen: "agent", agentId: "new" }); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea")) return;
      if (e.key === "ArrowRight" && !last) move(at + 1);
      if (e.key === "ArrowLeft") back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div className={styles.intro}>
      <div className={styles.scrim} aria-hidden="true" />
      <header className={styles.top}>
        <span className={styles.mark}><BrandMark />Batavia</span>
        <button type="button" className={styles.skip} onClick={leave}>{revisit ? "Close" : "Skip"}</button>
      </header>
      <main className={styles.stage}>
        <section className={styles.card} aria-roledescription="carousel" aria-label="About Batavia">
          <div className={styles.steps}>
            {STEPS.map((s, i) => (
              <article key={i} className={styles.step} aria-label={`${i + FIRST_CARD} of ${STEPS.length + 1}`} inert={i !== at || undefined}
                data-current={i === at || undefined} data-dir={i === at ? (dir < 0 ? "back" : "next") : undefined}>
                <h1 className={styles.title}>{s.title}</h1>
                <p className={styles.body}>{s.body}</p>
                <div className={styles.visual}>{s.visual}</div>
              </article>
            ))}
          </div>
          <footer className={styles.nav}>
            <StepDots at={at + 1} />
            <Button variant="ghost" onClick={back}>Back</Button>
            {/* The one page-turning action in the app: the page leans in, a ring opens from the button, and Connect lands behind it.
                Without WebGL, view transitions or with reduced motion, the page simply turns. */}
            {last
              ? <GlassActionButton size="lg" material="tinted" className={styles.begin} icon={<ArrowRight strokeWidth={2} />}
                  onAction={() => new Promise<void>(r => setTimeout(r, 300))}
                  sweep={{ from: "center", colors: SWEEP_BLUE, tune: { gather: 1000, run: 1300 }, change: begin }}>Begin</GlassActionButton>
              : <Button variant="primary" className={styles.next} onClick={() => move(at + 1)}>
                  Continue<ArrowRight size={16} strokeWidth={2} aria-hidden="true" />
                </Button>}
          </footer>
        </section>
        {/* The sign-off is about the maker, not the product, so it sits under the card as a credit line on the last step. */}
        <p className={styles.byline} data-show={last || undefined} aria-hidden={!last || undefined}>
          <span>Made by <a href={SOURCE_URL} {...ext} tabIndex={last ? undefined : -1}>carolinacherry</a></span><span aria-hidden="true">·</span>
          <a href="https://buymeacoffee.com/danielan" {...ext} tabIndex={last ? undefined : -1}><CoffeeCup />Buy me a coffee</a>
        </p>
      </main>
    </div>
  );
}
