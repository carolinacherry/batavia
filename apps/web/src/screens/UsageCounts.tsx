import { useState } from "react";
import * as RadixDialog from "@radix-ui/react-dialog";
import { ArrowRight, ChartNoAxesColumn, Check } from "lucide-react";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { api } from "../lib/api";
import { changed } from "../lib/live";
import { showToast } from "../lib/toast";
import styles from "./usage.module.css";

/**
 * Usage counts, opt-in like iPhone setup's Share Analytics: what's sent, what never is, and two equal choices with
 * nothing pre-selected. The same words in setup (last card), the account menu and `pnpm demo`. The API sends
 * (apps/mcp/src/usage.ts); this only records the choice.
 */
export const USAGE_TITLE = "Help improve Batavia?";
export const USAGE_LEDE = "Send anonymous analytics to the developer.";

export function UsageRows({ onWhatsSent }: { onWhatsSent: () => void }) {
  return (
    <>
      <dl className={styles.rows}>
        <div><dt>What's sent</dt><dd>A data point goes to our analytics service when you install Batavia, when you finish setup, and once a week after that. Each one says which version of Batavia and of macOS you're running.</dd></div>
        <div><dt>Never sent</dt><dd>Your mail, contacts, addresses, domain or agent names.</dd></div>
        <div><dt>Your ID</dt><dd>A random one made on this Mac. It isn't linked to your name, email or domain.</dd></div>
      </dl>
      <p className={styles.quiet}>Nothing is shared unless you opt in. You can change this from the account menu.</p>
      <p className={styles.quiet}><button type="button" className={styles.link} onClick={onWhatsSent}>See exactly what's sent</button></p>
    </>
  );
}

export function UsageChoices({ onChosen, current }: { onChosen?: (share: boolean) => void; current?: "share" | "none" | null }) {
  const [busy, setBusy] = useState(false);
  const choose = async (share: boolean) => {
    setBusy(true);
    try { await api.post("/usage", { share }); changed(); onChosen?.(share); } finally { setBusy(false); }
  };
  return (
    <div className={styles.pair}>
      <button type="button" className={styles.choice} disabled={busy} aria-pressed={current === "none" || undefined} onClick={() => void choose(false)}>Don't share</button>
      <button type="button" className={styles.choice} disabled={busy} aria-pressed={current === "share" || undefined} onClick={() => void choose(true)}>Share</button>
    </div>
  );
}

const EVENTS: [string, string][] = [
  ["installed", "Once, after you choose Share"],
  ["setup_finished", "Once, when your mail works end to end"],
  ["demo_started", "Each time you run pnpm demo"],
  ["still_running", "Once a week while the app is on"],
];

export function WhatsSentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="What Batavia sends" description="Nothing, unless you choose Share. Then these four events go to PostHog, an analytics service." className={styles.dialog}>
        <ul className={styles.events}>
          {EVENTS.map(([name, when]) => <li key={name}><code>{name}</code><span>{when}</span></li>)}
        </ul>
        <p className={styles.caption}>Everything in one event. The ID is the random one made on this Mac.</p>
        <pre className={styles.payload}>{`{
  "event": "still_running",
  "distinct_id": "4f0c2a9e-…",
  "properties": {
    "app_version": "a1b2c3d",
    "macos": "15.6"
  }
}`}</pre>
        <p className={styles.never}><b>Never sent:</b> mail, contacts, calendar, addresses, your domain, agent names, what agents do, or your location.</p>
      </DialogContent>
    </Dialog>
  );
}

/** The account menu's switch, when it is on: stops sharing at once, like turning Autopilot off. */
export const stopSharing = () => api.post("/usage", { share: false }).then(
  () => { changed(); showToast({ title: "Analytics off", description: "Nothing more is shared." }); },
  (e: Error) => showToast({ title: "Analytics didn't turn off", description: e.message }));

/** After Share in setup: says the choice was saved and where to turn it off. Its button or Esc moves on; a click outside does nothing, so a stray click can't leave setup. */
export function SharingDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <RadixDialog.Root open={open} onOpenChange={v => { if (!v) onClose(); }}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={styles.shade} />
        <RadixDialog.Content className={styles.confirm} onInteractOutside={e => e.preventDefault()}>
          <header className={styles.confirmHead}>
            <span className={styles.mark} aria-hidden="true"><ChartNoAxesColumn size={20} strokeWidth={1.75} /><span className={styles.tick}><Check size={10} strokeWidth={3} /></span></span>
            <div>
              <RadixDialog.Title className={styles.confirmTitle}>You're sharing analytics</RadixDialog.Title>
              <RadixDialog.Description className={styles.confirmText}>Thank you. It helps improve Batavia.</RadixDialog.Description>
            </div>
          </header>
          <section className={styles.confirmPart}>
            <h3>To stop sharing</h3>
            <p className={styles.confirmText}>Open the account menu and turn off Analytics.</p>
          </section>
          <footer className={styles.confirmFoot}><RadixDialog.Close asChild><button type="button" autoFocus className={styles.done}>Open inbox<ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" /></button></RadixDialog.Close></footer>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/** From the account menu: the same card as setup, with the current choice marked. */
export function UsageDialog({ open, onOpenChange, current }: { open: boolean; onOpenChange: (open: boolean) => void; current: "share" | "none" | null }) {
  const [sent, setSent] = useState(false);
  return (
    <>
      <Dialog open={open && !sent} onOpenChange={onOpenChange}>
        <DialogContent title={USAGE_TITLE} description={USAGE_LEDE} className={styles.dialog}>
          <UsageRows onWhatsSent={() => setSent(true)} />
          <UsageChoices current={current} onChosen={share => { onOpenChange(false); showToast(share ? { title: "Analytics on", description: "Thank you. It helps improve Batavia." } : { title: "Analytics off", description: "Nothing is shared." }); }} />
        </DialogContent>
      </Dialog>
      <WhatsSentDialog open={open && sent} onOpenChange={v => { if (!v) setSent(false); }} />
    </>
  );
}
