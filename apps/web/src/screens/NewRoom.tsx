import { useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { api, type AgentRecord, type Room } from "../lib/api";
import { changed } from "../lib/live";
import { go } from "../lib/route";
import { Pill } from "./Agents";
import styles from "./agents.module.css";

/** Creates a room: a name, an optional topic, and the agents that join it. Opens the new room when it is made. */
export function NewRoomDialog({ open, onOpenChange, agents, room }: { open: boolean; onOpenChange: (open: boolean) => void; agents: AgentRecord[]; room?: Room }) {
  const [name, setName] = useState(room?.name ?? "");
  const [topic, setTopic] = useState(room?.topic ?? "");
  const [members, setMembers] = useState<string[]>(room ? room.memberIds.filter(id => id !== "owner") : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = agents.filter(a => !a.revokedAt);
  const toggle = (id: string) => setMembers(m => m.includes(id) ? m.filter(x => x !== id) : [...m, id]);
  // Closing resets to the room being edited, or to empty for a new one.
  const close = (next: boolean) => { onOpenChange(next); if (!next) { setName(room?.name ?? ""); setTopic(room?.topic ?? ""); setMembers(room ? room.memberIds.filter(id => id !== "owner") : []); setError(null); } };
  const create = async () => {
    if (!name.trim()) { setError("Give the room a name."); return; }
    setBusy(true); setError(null);
    try {
      const body = { name: name.trim(), topic: topic.trim(), agentIds: members };
      const saved = room ? await api.patch<Room>("/rooms/" + room.id, body) : await api.post<Room>("/rooms", body);
      changed();
      close(false);
      if (!room) go({ screen: "room", roomId: saved.id });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent title={room ? "Edit room" : "New room"} className={styles.roomDialog}>
        <form className={styles.roomForm} onSubmit={e => { e.preventDefault(); void create(); }}>
          <Input label="Name" value={name} placeholder="Travel" maxLength={40} onChange={e => setName(e.target.value)} autoFocus />
          <Input label="What it's for" description="Optional. Shown under the name, and agents read it to know what belongs here." value={topic} placeholder="Flights, hotels and the calendar around them" maxLength={140} onChange={e => setTopic(e.target.value)} />
          <div>
            <p id="room-agents" className={styles.label}>Agents in the room</p>
            {active.length ? (
              <div className={styles.pills} role="group" aria-labelledby="room-agents">
                {active.map(a => <Pill key={a.id} on={members.includes(a.id)} onToggle={() => toggle(a.id)}>{a.name}</Pill>)}
              </div>
            ) : <p className={styles.infoText}>No agents yet. You can add them from an agent&apos;s page later.</p>}
          </div>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.roomActions}>
            <Button type="button" variant="secondary" onClick={() => close(false)}>Cancel</Button>
            <Button type="submit" loading={busy}>{room ? "Save" : "Create room"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
