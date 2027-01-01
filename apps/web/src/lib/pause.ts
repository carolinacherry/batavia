import { api } from "./api";
import { changed } from "./live";
import { showToast } from "./toast";

/** Whether an agent is running now, ran before, or never has: what a pause means for it depends on that. */
export type Connection = "connected" | "offline" | "never";
export interface PauseTarget { id: string; name: string; connection: Connection }

const pausedOne: Record<Connection, string> = {
  connected: "It can't read or propose until you resume it. Its key still works.",
  offline: "Not connected. If it reconnects, it stays paused.",
  never: "Hasn't connected yet. If it does, it stays paused.",
};

/**
 * Pauses or resumes every agent, or one. Takes effect at once, with no confirm step: it is the emergency stop, and Undo in the
 * toast takes it back. The toast says what the pause means for agents that aren't running, and on Resume the one thing that
 * may surprise: messages from the pause won't wake them.
 */
export async function setAgentsPaused(on: boolean, o: { agent?: PauseTarget; anyConnected?: boolean; quiet?: boolean } = {}) {
  const { agent } = o;
  await api.post("/settings/pause", { paused: on, ...(agent ? { agentId: agent.id } : {}) });
  changed();
  if (o.quiet) return;
  if (on) showToast({
    title: (agent ? agent.name : "All agents") + " paused",
    description: agent ? pausedOne[agent.connection]
      : o.anyConnected === false ? "None are connected right now. Any that connect can't read or propose until you resume them."
      : "They can't read or propose until you resume them.",
    action: { label: "Undo", onClick: () => void setAgentsPaused(false, { agent, quiet: true }) },
  });
  else showToast({ title: agent ? agent.name + " resumed" : "Agents resumed", description: "Messages posted while paused won't wake " + (agent ? "it" : "them") + "." });
}
