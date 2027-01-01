import { useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Switch } from "@/components/arc/switch/switch";
import { api } from "../lib/api";
import { changed, useData } from "../lib/live";
import { showToast } from "../lib/toast";
import { addThisDevice, touchIdHere, type PasskeyView } from "../lib/touch-id";
import styles from "./filters.module.css";
import { InfoHint } from "@/components/InfoHint";
import own from "./touch-id.module.css";

const guessName = () => /Android|iPhone|iPad/i.test(navigator.userAgent) ? "Phone" : "Mac";
const site = (rpId: string) => rpId === "localhost" ? "on this Mac" : "at " + rpId;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/**
 * Touch ID: one passkey per device. While it's on, approving what agents propose, Autopilot, resuming agents
 * and agent keys ask for a fingerprint; mail the owner sends doesn't. The switch turns the asking off and keeps the devices.
 * A device added later waits here until one already added approves it.
 */
export function TouchIdDialog({ open, onOpenChange, owner }: { open: boolean; onOpenChange: (open: boolean) => void; owner: { name: string; email: string } }) {
  const list = useData<{ on: boolean; passkeys: PasskeyView[]; pending: PasskeyView[] }>("/passkeys");
  const [name, setName] = useState(guessName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keys = list.data?.passkeys ?? [];
  const pending = list.data?.pending ?? [];
  // Approving needs a passkey already added on this site; a device that is itself waiting can only wait.
  const onThisSite = keys.some(k => k.rpId === location.hostname);
  const waitingHere = !onThisSite && pending.some(p => p.rpId === location.hostname);

  const run = async (work: () => Promise<string | null>) => {
    setBusy(true); setError(null);
    try { const done = await work(); if (done) showToast({ title: done }); list.reload(); changed(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const add = () => run(async () => {
    const out = await addThisDevice(name.trim() || guessName(), owner);
    return out.added ? "Touch ID is on" : "Waiting for approval from a device already added";
  });
  const approve = (p: PasskeyView) => run(async () => { await api.post("/passkeys/pending/" + p.pendingId + "/approve"); return "Added " + p.name; });
  const dismiss = (p: PasskeyView) => run(async () => { await api.post("/passkeys/pending/" + p.pendingId + "/dismiss"); return null; });
  const flip = (on: boolean) => run(async () => { await api.post("/passkeys/switch", { on }); return null; });
  const remove = (k: PasskeyView) => run(async () => {
    await api.post("/passkeys/" + encodeURIComponent(k.id) + "/remove");
    return keys.length === 1 ? "Touch ID is off" : "Removed " + k.name;
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Touch ID" info={<InfoHint label="What asks for Touch ID"><p>Approving what agents propose, turning on Autopilot, resuming agents and new agent keys ask for your fingerprint.</p></InfoHint>} className={styles.dialog}>
        <div className={styles.listWrap}>
          {!touchIdHere() ? (
            <p className={styles.empty}>Passkeys can't live on an IP address. Open the app at <a href={location.href.replace(location.hostname, "localhost")}>localhost:{location.port || "5190"}</a> to use Touch ID.</p>
          ) : list.data ? (
            <>
              {keys.length > 0 && <Switch className={own.switch} label="Ask for Touch ID" checked={!!list.data.on} disabled={busy} onCheckedChange={on => void flip(on)} />}
              {keys.length ? (
                <ul className={styles.list}>
                  {keys.map(k => (
                    <li key={k.id} className={styles.row}>
                      <div className={styles.rowMain}>
                        <span className={styles.criteria}>{k.name}</span>
                        <span className={styles.actions + " " + own.detail}>{"Added " + day(k.createdAt) + " " + site(k.rpId) + (k.lastUsedAt ? ", last used " + day(k.lastUsedAt) : "")}</span>
                      </div>
                      {onThisSite && <Button type="button" variant="ghost" size="sm" aria-label={"Remove " + k.name} disabled={busy} onClick={() => void remove(k)}>Remove</Button>}
                    </li>
                  ))}
                </ul>
              ) : <p className={styles.empty}>Touch ID is off. Until you add this device, the app works as before.</p>}
              {pending.length > 0 && (
                <ul className={styles.list} aria-label="Waiting for approval">
                  {pending.map(p => (
                    <li key={p.pendingId} className={styles.row}>
                      <div className={styles.rowMain}>
                        <span className={styles.criteria}>{p.name} is waiting</span>
                        <span className={styles.actions + " " + own.detail}>{"Asked " + day(p.createdAt) + " " + site(p.rpId) + (onThisSite ? ". Approve only if you added it." : ".")}</span>
                      </div>
                      <Button type="button" variant="ghost" size="sm" aria-label={"Dismiss " + p.name} disabled={busy} onClick={() => void dismiss(p)}>Dismiss</Button>
                      {onThisSite && <Button type="button" variant="primary" size="sm" aria-label={"Approve " + p.name} disabled={busy} onClick={() => void approve(p)}>Approve</Button>}
                    </li>
                  ))}
                </ul>
              )}
              {waitingHere && <p className={styles.hint}>This device is waiting. Approve it from Touch ID on a device already added.</p>}
              {!onThisSite && !waitingHere && (
                <form className={styles.form} onSubmit={e => { e.preventDefault(); void add(); }}>
                  <Input label="This device" value={name} maxLength={60} onChange={e => setName(e.target.value)} />
                  {keys.length > 0 && <p className={styles.hint}>It starts working once you approve it here from a device already added.</p>}
                  <div className={styles.footer}>
                    <Button type="submit" variant="primary" loading={busy}>Add this device</Button>
                  </div>
                </form>
              )}
            </>
          ) : <p className={styles.empty}>Loading…</p>}
          {error && <p className={styles.error} role="alert">{error}</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
