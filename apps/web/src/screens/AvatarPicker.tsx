import { useRef, useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { api, type AgentAvatar, type AgentRecord } from "../lib/api";
import { AgentMark, COLORS, LOGOS, LogoMark, SHAPES, ShapeMark, avatarOf, prepareImage } from "../lib/avatars";
import { changed } from "../lib/live";
import styles from "./avatar-picker.module.css";

type Tab = "logo" | "shape" | "upload";

/**
 * Choose how an agent looks (an official mark, a shape, or an upload), or upload the owner's photo.
 * Every change saves at once, as in a settings sheet; Remove takes the look away entirely.
 */
export function AvatarPicker({ open, onOpenChange, agent, agents = [] }: { open: boolean; onOpenChange: (open: boolean) => void; agent: AgentRecord | null; agents?: AgentRecord[] }) {
  const current = agent ? avatarOf(agent) : null;
  const [tab, setTab] = useState<Tab>(agent ? (current?.kind === "shape" ? "shape" : "logo") : "upload");
  // Logos you uploaded for any agent, reusable here. One entry per agent that has one.
  const uploaded = agents.filter(a => a.avatar?.kind === "photo" && !a.revokedAt);
  const [shape, setShape] = useState(current?.kind === "shape" ? current.shape : "pebble");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const key = agent ? agent.id : "owner";

  const save = async (avatar: AgentAvatar) => {
    if (!agent) return;
    setError(null);
    try { await api.patch("/agents/" + agent.id, { avatar }); changed(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true); setError(null);
    try { await api.post("/photos/" + key, await prepareImage(f)); changed(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); if (file.current) file.current.value = ""; }
  };
  const remove = async () => {
    setError(null);
    try {
      if (current?.kind === "photo" || !agent) await api.post("/photos/" + key + "/delete", {});
      else await save({ kind: "none" });
      changed();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const tabs = agent ? [{ value: "logo", label: "Logo" }, { value: "shape", label: "Shape" }, { value: "upload", label: "Upload" }] : [{ value: "upload", label: "Upload" }];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={agent ? agent.name + "’s avatar" : "Your photo"} description={agent ? "Pick an official mark, a shape, or upload an image." : "Shown next to your name."} className={styles.dialog}>
        <div className={styles.body}>
          {agent && <SegmentedControl label="Avatar type" variant="tabs" value={tab} onValueChange={v => setTab(v as Tab)} options={tabs} />}

          {tab === "logo" && (
            <div className={styles.logos}>
              {(Object.keys(LOGOS) as (keyof typeof LOGOS)[]).map(id => (
                <button key={id} type="button" className={styles.pick} aria-pressed={current?.kind === "logo" && current.id === id} onClick={() => void save({ kind: "logo", id })}>
                  <LogoMark id={id} size={48} /><span>{LOGOS[id].label}</span>
                </button>
              ))}
              {uploaded.map(a => (
                <button key={a.id} type="button" className={styles.pick} aria-pressed={a.id === agent?.id}
                  onClick={() => { if (a.id !== agent?.id) void api.post("/photos/" + key + "/copy", { from: a.id }).then(changed, e => setError(e instanceof Error ? e.message : String(e))); }}>
                  <AgentMark agent={a} size={48} /><span>{a.id === agent?.id ? "Current" : a.name}</span>
                </button>
              ))}
              <p className={styles.note}>Built-in marks and the logos you uploaded. To add another, use Upload.</p>
            </div>
          )}

          {tab === "shape" && (
            <>
              <div className={styles.shapes} role="radiogroup" aria-label="Shape">
                {Object.keys(SHAPES).map(s => (
                  <button key={s} type="button" role="radio" aria-label={s} aria-checked={shape === s} className={styles.pick}
                    onClick={() => { setShape(s); void save({ kind: "shape", shape: s, color: current?.kind === "shape" ? current.color : COLORS[9]! }); }}>
                    <ShapeMark shape={s} color={current?.kind === "shape" ? current.color : COLORS[9]!} size={44} />
                  </button>
                ))}
              </div>
              <div className={styles.colors} role="radiogroup" aria-label="Colour">
                {COLORS.map(c => (
                  <button key={c} type="button" role="radio" aria-label={c} aria-checked={current?.kind === "shape" && current.color === c} className={styles.swatch} style={{ background: c }}
                    onClick={() => void save({ kind: "shape", shape, color: c })} />
                ))}
              </div>
            </>
          )}

          {tab === "upload" && (
            <div className={styles.upload}>
              <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => void upload(e.target.files?.[0])} />
              <Button variant="secondary" loading={busy} onClick={() => file.current?.click()}>Choose an image</Button>
              <p className={styles.note}>PNG, JPEG or WebP. Cropped square and stored on this machine.</p>
            </div>
          )}

          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.footer}>
            <button type="button" className={styles.remove} onClick={() => void remove()}>Remove</button>
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
