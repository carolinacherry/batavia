import { useEffect, useRef, useState, type ComponentType } from "react";
import { AnimatePresence, motion } from "motion/react";
import "@/components/liquid-glass/liquid-glass.css";
import { ArrowRight, ImagePlus, CalendarCheck2, Check, ChevronDown, ChevronLeft, ChevronRight, Cloud, CodeXml, KeyRound, MessageSquareText, Pause, Play, Plug, Plus, ShieldAlert, Terminal } from "lucide-react";
import { Button } from "@/components/arc/button/button";
import { HoldToConfirm } from "@/components/arc/hold-to-confirm/hold-to-confirm";
import { Input } from "@/components/arc/input/input";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { useCopyFeedback } from "@/components/arc/lib/use-copy-feedback";
import { api, type AgentAccess, type AgentRecord, type AgentRuntime, type Bootstrap, type ProposalWithSummary, type Room } from "../lib/api";
import { eventWhen } from "../lib/format";
import { useData } from "../lib/live";
import { setAgentsPaused, type Connection } from "../lib/pause";
import { go, goBackToApp, href, useMedia } from "../lib/route";
import { StepDots, markIntroSeen, toSetup, useRevisit, useSetupPending } from "./Intro";
import { showToast } from "../lib/toast";
import { AgentMark, avatarOf } from "../lib/avatars";
import { labelPath, labelTree } from "../lib/labels";
import { BrandMark } from "../components/BrandMark";
import { DEFAULT_KEY_EXPIRY, KEY_EXPIRY, KEY_EXPIRY_LABEL, keyExpired, type KeyExpiry } from "@batavia/core/agent-limits";
import { AvatarPicker } from "./AvatarPicker";
import { describeShort, rsvpMeta } from "./shared";
import { InfoHint } from "@/components/InfoHint";
import styles from "./agents.module.css";

type Icon = ComponentType<{ size?: number; strokeWidth?: number; "aria-hidden"?: boolean | "true" }>;
/** `example` is the name field's placeholder for that kind of agent. */
const RUNTIMES: { id: AgentRuntime; label: string; hint: string; icon: Icon; example: string }[] = [
  { id: "claude-code", label: "Claude Code", hint: "Runs on this Mac", icon: Terminal, example: "Claude Code" },
  { id: "mcp", label: "Other MCP client", hint: "Any app that speaks MCP", icon: Plug, example: "Hermes" },
  { id: "hosted", label: "Hosted agent", hint: "Needs remote access first", icon: Cloud, example: "Grok Bot" },
  { id: "http", label: "Plain HTTP", hint: "Same tools, no MCP", icon: CodeXml, example: "Nightly script" },
];
const runtimeOf = (id: AgentRuntime) => RUNTIMES.find(r => r.id === id) ?? RUNTIMES[1]!;
const READS = [["inbox", "Inbox"], ["sent", "Sent"], ["archive", "Archive"], ["calendar", "Calendar"], ["contacts", "Contacts"]] as const;
const NO_ACCESS: AgentAccess = { mailboxes: [], calendar: false, contacts: false };
const DEFAULT_ACCESS: AgentAccess = { mailboxes: ["inbox", "sent"], calendar: true, contacts: true };

/** Seen in the last ten minutes. A connected agent touches the server on every call. */
export const isActive = (a: AgentRecord, now = Date.now()) => !a.revokedAt && !!a.lastSeenAt && now - Date.parse(a.lastSeenAt) < 10 * 60_000;
export const connectionOf = (a: AgentRecord): Connection => isActive(a) ? "connected" : a.lastSeenAt ? "offline" : "never";

function ago(iso: string, now = Date.now()) {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return m + (m === 1 ? " minute ago" : " minutes ago");
  const h = Math.round(m / 60);
  if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
  return h < 48 ? "yesterday" : "on " + new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(iso));
}
const longDate = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(iso));
/** What the key's lifetime looks like right now, in a few words. */
function keyLife(a: AgentRecord) {
  if (!a.keyExpiresAt) return "It doesn't expire.";
  return keyExpired(a.keyExpiresAt, new Date()) ? "It expired " + longDate(a.keyExpiresAt) + "." : "It expires " + longDate(a.keyExpiresAt) + ".";
}
export function agentStatus(a: AgentRecord, paused = false): { text: string; on: boolean } {
  if (a.revokedAt) return { text: "Key revoked", on: false };
  if (keyExpired(a.keyExpiresAt, new Date())) return { text: "Key expired", on: false };
  // Paused keeps what it says about the connection, so a paused agent that never ran doesn't look like it was stopped.
  if (paused) return { text: !a.lastSeenAt ? "Paused, never connected" : isActive(a) ? "Paused" : "Paused, last seen " + ago(a.lastSeenAt), on: false };
  if (!a.lastSeenAt) return { text: "Never connected", on: false };
  return isActive(a) ? { text: "Connected " + ago(a.lastSeenAt), on: true } : { text: "Last seen " + ago(a.lastSeenAt), on: false };
}
function readsSummary(access: AgentAccess) {
  const names = [...access.mailboxes, ...(access.calendar ? ["calendar"] : []), ...(access.contacts ? ["contacts"] : [])];
  if (!names.length) return "reads nothing yet";
  return "reads " + (names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names.at(-1) : names[0]);
}
/** Paused, either with everyone or on its own. */
export const isPaused = (boot: Bootstrap | null | undefined, id: string) => !!boot?.agentsPausedAt || !!boot?.pausedAgents?.[id];
const roomsOf = (rooms: Room[], id: string) => rooms.filter(r => r.memberIds.includes(id)).map(r => r.name);

export function Pill({ on, onToggle, children }: { on: boolean; onToggle: () => void; children: string }) {
  return <button type="button" className={styles.pill} aria-pressed={on} onClick={onToggle}>{on && <Check size={14} strokeWidth={2.25} aria-hidden="true" />}{children}</button>;
}

/** One agent: who it is, whether it is connected, and where it works. How it connects is on its own page. */
function AgentRow({ agent: a, rooms, paused }: { agent: AgentRecord; rooms: Room[]; paused: boolean }) {
  const joined = roomsOf(rooms, a.id);
  return (
    <a className={styles.agentRow} href={"#/agents/" + a.id} data-revoked={a.revokedAt ? "" : undefined}>
      <AgentMark agent={a} size={32} />
      <span className={styles.agentText}>
        <span className={styles.agentName}>{a.name}</span>
        <span className={styles.agentSub}>{agentStatus(a, paused).text}{joined.length ? " · " + joined.join(", ") : ""}</span>
      </span>
      <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" className={styles.chev} />
    </a>
  );
}

export function AgentsScreen({ boot }: { boot: Bootstrap | null }) {
  const list = useData<AgentRecord[]>("/agents", { keepPrevious: true });
  const rooms = boot?.rooms ?? [];
  return (
    <div className={styles.page}>
      <div className={styles.column}>
        <header className={styles.head}>
          <h1 className={styles.title}>Agents<InfoHint label="About agents" size={20}><p>Each agent is a program you run, connected with its own key.</p></InfoHint></h1>
          <div className={styles.headActions}>
            {!!list.data?.some(a => !a.revokedAt) && (
              <Button variant="ghost" onClick={() => void setAgentsPaused(!boot?.agentsPausedAt, { anyConnected: !!list.data?.some(a => isActive(a)) })}>
                {boot?.agentsPausedAt ? <Play size={16} strokeWidth={1.75} aria-hidden="true" /> : <Pause size={16} strokeWidth={1.75} aria-hidden="true" />}{boot?.agentsPausedAt ? "Resume all" : "Pause all"}
              </Button>
            )}
            <Button onClick={() => go({ screen: "agent", agentId: "new" })}><Plus size={16} strokeWidth={2} aria-hidden="true" />Connect an agent</Button>
          </div>
        </header>
        {list.data && (list.data.length ? (
          <>
            <section className={styles.group} aria-label="Your agents">
              {list.data.filter(a => !a.revokedAt).map(a => <AgentRow key={a.id} agent={a} rooms={rooms} paused={isPaused(boot, a.id)} />)}
            </section>
            {list.data.some(a => a.revokedAt) && (
              // Revoked agents keep their audit history, so they stay listed, folded away.
              <details className={styles.revoked}>
                <summary><ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" className={styles.revokedChev} />Revoked ({list.data.filter(a => a.revokedAt).length})</summary>
                <section className={styles.group} aria-label="Revoked agents">
                  {list.data.filter(a => a.revokedAt).map(a => <AgentRow key={a.id} agent={a} rooms={rooms} paused={isPaused(boot, a.id)} />)}
                </section>
              </details>
            )}
          </>
        ) : (
          <section className={styles.group}>
            <div className={styles.emptyRow}>
              <p className={styles.rowName}>No agents yet</p>
              <p className={styles.rowDetail}>Connect one to let it read your mail and propose replies and invites.</p>
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

export function AgentScreen({ agentId, boot }: { agentId: string; boot: Bootstrap | null }) {
  const isNew = agentId === "new";
  const detail = useData<{ agent: AgentRecord; rooms: string[] }>(isNew ? null : "/agents/" + agentId);
  const [issued, setIssued] = useState<{ agent: AgentRecord; key: string } | null>(null);
  if (!boot) return null;
  if (issued) return <KeyView agent={issued.agent} secret={issued.key} boot={boot} />;
  if (!isNew && !detail.data) return null;
  return <AgentForm key={agentId} boot={boot} agent={detail.data?.agent} roomIds={detail.data?.rooms} onKey={(agent, key) => setIssued({ agent, key })} />;
}

function AgentForm({ boot, agent, roomIds, onKey }: { boot: Bootstrap; agent?: AgentRecord; roomIds?: string[]; onKey: (agent: AgentRecord, key: string) => void }) {
  // This agent's own pause. Shown at once; the saved value takes over when the next bootstrap carries it.
  const savedSince = agent ? boot.pausedAgents?.[agent.id] ?? null : null;
  const [pauseShown, setPauseShown] = useState<boolean | null>(null);
  const pausedOne = pauseShown ?? !!savedSince;
  useEffect(() => { if (pauseShown === !!savedSince) setPauseShown(null); }, [pauseShown, savedSince]);
  const togglePause = () => {
    if (!agent) return;
    const on = !pausedOne;
    setPauseShown(on);
    setAgentsPaused(on, { agent: { id: agent.id, name: agent.name, connection: connectionOf(agent) } }).catch(() => setPauseShown(null));
  };
  const [open, setOpen] = useState(true);
  const [picking, setPicking] = useState(false);
  const [name, setName] = useState(agent?.name ?? "");
  // A new agent starts with no kind picked: preselecting one would read as a choice the owner had not made.
  const [runtime, setRuntime] = useState<AgentRuntime | null>(agent?.runtime ?? null);
  const [keyExpiry, setKeyExpiry] = useState<KeyExpiry>(DEFAULT_KEY_EXPIRY);
  const [rooms, setRooms] = useState<string[]>(roomIds ?? (boot.rooms[0] ? [boot.rooms[0].id] : []));
  const [access, setAccess] = useState<AgentAccess>(agent?.access ?? DEFAULT_ACCESS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What was asked for has been given: the message goes as soon as either changes.
  useEffect(() => setError(null), [runtime, name]);
  const R = runtime ? runtimeOf(runtime) : null;
  const taken = (n: string) => boot.agents.some(a => a.name.toLowerCase() === n.toLowerCase());
  const readOn = (id: string) => id === "calendar" ? access.calendar : id === "contacts" ? access.contacts : (access.mailboxes as string[]).includes(id);
  const toggleRead = (id: string) => setAccess(a => id === "calendar" ? { ...a, calendar: !a.calendar } : id === "contacts" ? { ...a, contacts: !a.contacts }
    : { ...a, mailboxes: (a.mailboxes as string[]).includes(id) ? a.mailboxes.filter(m => m !== id) : [...a.mailboxes, id as AgentAccess["mailboxes"][number]] });
  const toggleRoom = (id: string) => setRooms(r => r.includes(id) ? r.filter(x => x !== id) : [...r, id]);

  const save = async () => {
    if (!runtime) { setError("Pick where it runs."); return; }
    if (!name.trim()) { setError("Give the agent a name."); return; }
    setBusy(true); setError(null);
    try {
      const body = { name: name.trim(), runtime, rooms, access };
      if (agent) { await api.patch("/agents/" + agent.id, body); go({ screen: "agents" }); }
      else { const r = await api.post<{ agent: AgentRecord; key: string }>("/agents", { ...body, keyExpiry }); onKey(r.agent, r.key); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const newKey = async () => { if (!agent) return; const r = await api.post<{ agent: AgentRecord; key: string }>("/agents/" + agent.id + "/key", { keyExpiry }); onKey(r.agent, r.key); };
  // How long the next key works: the one made on Create, or by Make a new key.
  const expiryPicker = (
    <div className={styles.expiry}>
      <span className={styles.label}>{agent ? "New key works for" : "Key works for"}</span>
      <SegmentedControl label="Key works for" variant="tabs" value={keyExpiry} onValueChange={v => setKeyExpiry(v as KeyExpiry)}
        options={KEY_EXPIRY.map(k => ({ value: k, label: KEY_EXPIRY_LABEL[k] }))} />
    </div>
  );
  const revoke = async () => { if (agent) { await api.post("/agents/" + agent.id + "/revoke"); go({ screen: "agents" }); } };

  return (
    <div className={styles.page}>
      <div className={styles.column}>
        <a className={styles.back} href="#/agents"><ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />Agents</a>
        {agent ? (
          <div className={styles.agentHead}>
            <button type="button" className={styles.avatarButton} onClick={() => setPicking(true)} aria-label={"Change " + agent.name + "’s avatar"}>
              {avatarOf(agent) ? <AgentMark agent={agent} size={48} /> : <span className={styles.avatarEmpty}><ImagePlus size={20} strokeWidth={1.5} aria-hidden="true" /></span>}
            </button>
            <h1 className={styles.title}>{agent.name}</h1>
            {picking && <AvatarPicker open={picking} onOpenChange={setPicking} agent={agent} agents={boot.agents} />}
          </div>
        ) : <h1 className={styles.title}>Connect an agent</h1>}

        <section className={styles.group} aria-label="The agent">
          <button type="button" className={styles.card} aria-expanded={open} onClick={() => setOpen(o => !o)}>
            <span className={styles.bigBadge} aria-hidden="true">{R ? <R.icon size={20} strokeWidth={1.75} /> : <Plus size={20} strokeWidth={1.75} />}</span>
            <span className={styles.cardText}>
              <span className={styles.cardName}>{name.trim() || "New agent"}</span>
              <span className={styles.cardSummary}>{R ? R.label + ", " + readsSummary(access) : "Pick where it runs"}</span>
            </span>
            <ChevronDown size={18} strokeWidth={1.75} aria-hidden="true" className={styles.cardChev} data-open={open || undefined} />
          </button>
          {open && (
            <div className={styles.cardBody}>
              <div className={styles.tiles} role="radiogroup" aria-label="Where it runs">
                {RUNTIMES.map(r => (
                  <button key={r.id} type="button" role="radio" aria-checked={runtime === r.id} className={styles.tile} onClick={() => setRuntime(r.id)}>
                    <r.icon size={18} strokeWidth={1.75} aria-hidden="true" />
                    <span><span className={styles.tileLabel}>{r.label}</span><span className={styles.tileHint}>{r.id === "hosted" && boot.agentsUrl ? "Over the internet" : r.hint}</span></span>
                  </button>
                ))}
              </div>
              <div className={styles.field}><Input label="Name" value={name} placeholder={R && !taken(R.example) ? R.example : "Name it"} maxLength={60} onChange={e => setName(e.target.value)} /></div>
              <div className={styles.field}>
                <p id="rooms-label" className={styles.label}>Rooms</p>
                <div className={styles.pills} role="group" aria-labelledby="rooms-label">
                  {boot.rooms.map(r => <Pill key={r.id} on={rooms.includes(r.id)} onToggle={() => toggleRoom(r.id)}>{r.name}</Pill>)}
                </div>
              </div>
              <div className={styles.field}>
                <p id="reads-label" className={styles.label}>Read access</p>
                <div className={styles.pills} role="group" aria-labelledby="reads-label">
                  {READS.map(([id, label]) => <Pill key={id} on={readOn(id)} onToggle={() => toggleRead(id)}>{label}</Pill>)}
                  {labelTree(boot.mailboxes).map(({ label }) => <Pill key={label.id} on={readOn(label.id)} onToggle={() => toggleRead(label.id)}>{labelPath(boot.mailboxes, label.id)}</Pill>)}
                </div>
              </div>
            </div>
          )}
        </section>

        <section className={styles.group} aria-label="Rules and key">
          <div className={styles.infoRow}>
            <p className={styles.infoTitle}>How agents respond<InfoHint label="How agents respond">
              <p>The agent is a program you run. It answers only while that program is running.</p>
              {agent?.runtime === "claude-code" && <p>To keep it answering on this Mac without a session open, run <code className={styles.code}>node scripts/agent-runner.mjs connect {agent.id}</code> (it replaces this key), then <code className={styles.code}>node scripts/services.mjs install</code>.</p>}
            </InfoHint></p>
          </div>
          <div className={styles.infoRow}>
            <p className={styles.infoTitle}>Agent limitations<InfoHint label="Agent limitations"><p>Send, invite or approve. It proposes, and you decide in Approvals.</p></InfoHint></p>
          </div>
          {agent && !agent.revokedAt && (
            <div className={styles.infoRow}>
              <p className={styles.infoTitle}>Pause</p>
              <p className={styles.infoText}>{pausedOne
                ? (savedSince ? "Paused " + ago(savedSince) + ". " : "Paused. ") + "It can't read or propose until you resume it. Its key still works."
                : boot.agentsPausedAt ? "All agents are paused. Pausing this one too keeps it stopped when you resume the rest."
                : isActive(agent) ? "Stops this agent without touching its key. Messages posted while it's paused won't wake it later."
                : agent.lastSeenAt ? "Not connected. Pausing keeps it stopped if it reconnects."
                : "Hasn't connected yet. Pausing keeps it stopped if it does."}</p>
              <div className={styles.keyActions}>
                <Button variant="secondary" className={styles.inCard} onClick={togglePause}>
                  {pausedOne ? <Play size={16} strokeWidth={1.75} aria-hidden="true" /> : <Pause size={16} strokeWidth={1.75} aria-hidden="true" />}{pausedOne ? "Resume " + agent.name : "Pause " + agent.name}
                </Button>
              </div>
            </div>
          )}
          <div className={styles.infoRow}>
            <p className={styles.infoTitle}>Connection key</p>
            {agent ? (
              <>
                <p className={styles.infoText}>{agent.revokedAt ? "Revoked. Make a new key to let it back in."
                  : keyExpired(agent.keyExpiresAt, new Date()) ? <>Key <code className={styles.code}>{agent.keyHint}</code> expired {longDate(agent.keyExpiresAt!)}. Make a new key to let it back in.</>
                  : <>Key <code className={styles.code}>{agent.keyHint}</code>, made {ago(agent.createdAt)}. {keyLife(agent)}</>}</p>
                {expiryPicker}
                <div className={styles.keyActions}>
                  <Button variant="secondary" className={styles.inCard} onClick={() => void newKey()}><KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />Make a new key</Button>
                  {!agent.revokedAt && <HoldToConfirm label="Hold to revoke key" confirmedLabel="Revoked" tone="danger" className={styles.inCardDanger} onConfirm={() => void revoke()} />}
                </div>
              </>
            ) : <>
              <p className={styles.infoText}>Shown once. You can revoke it any time.</p>
              {expiryPicker}
            </>}
          </div>
        </section>

        <div className={styles.actions}>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <Button variant="ghost" onClick={() => go({ screen: "agents" })}>Cancel</Button>
          <Button onClick={() => void save()} loading={busy}>{agent ? "Save changes" : "Create key"}</Button>
        </div>
      </div>
    </div>
  );
}

function KeyView({ agent, secret, boot }: { agent: AgentRecord; secret: string; boot: Bootstrap }) {
  const [tab, setTab] = useState(agent.runtime === "claude-code" ? "claude" : agent.runtime === "http" ? "http" : "mcp");
  const live = useData<{ agent: AgentRecord }>("/agents/" + agent.id);
  const connected = !!live.data?.agent.lastSeenAt;
  // One signal when the agent connects while this page waits for it; none if it was already connected on arrival.
  const waiting = useRef<boolean | null>(null);
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (!live.data) return;
    if (waiting.current === null) { waiting.current = !connected; return; }
    if (waiting.current && connected) {
      waiting.current = false;
      setArrived(true);
      showToast({ title: agent.name + " is connected" });
    }
  }, [live.data, connected, agent.name]);
  useEffect(() => {
    if (!arrived) return;
    const t = setTimeout(() => setArrived(false), 1600);
    return () => clearTimeout(t);
  }, [arrived]);
  const { state, copy } = useCopyFeedback();
  // A hosted agent comes in through the door on the internet: its address, and Cloudflare Access's service token beside the key.
  const remote = agent.runtime === "hosted" && boot.agentsUrl ? boot.agentsUrl : null;
  const mcpUrl = remote ? remote + "/mcp" : boot.mcpUrl, apiUrl = remote ?? boot.apiUrl;
  const headers = ["Authorization: Bearer " + secret, ...(remote ? ["CF-Access-Client-Id: <service token Client ID>", "CF-Access-Client-Secret: <service token Client Secret>"] : [])];
  const commands: Record<string, { how: string; text: string }> = {
    claude: { how: "Run this in your terminal, then start Claude Code.", text: "claude mcp add --transport http batavia " + mcpUrl + headers.map(h => " \\\n  --header \"" + h + "\"").join("") },
    mcp: { how: "Add a Streamable HTTP server in your client with this address and " + (remote ? "these headers." : "header."), text: "URL     " + mcpUrl + headers.map(h => "\nHeader  " + h).join("") },
    http: { how: "The same tools as REST. Approve and reject always return 403.", text: "curl " + apiUrl + "/api/agent/threads" + headers.map(h => " \\\n  -H \"" + h + "\"").join("") },
  };
  const cmd = commands[tab]!;
  return (
    <div className={styles.page}>
      <div className={styles.column}>
        <a className={styles.back} href={"#/agents/" + agent.id}><ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />{agent.name}</a>
        <h1 className={styles.title}>Paste this into your agent</h1>
        <p className={styles.lede}>The key below is {agent.name}&apos;s alone. It is shown once, so copy it now. {agent.keyExpiresAt ? "It works until " + longDate(agent.keyExpiresAt) + ", and you" : "You"} can revoke it from Agents at any time.</p>
        {agent.runtime === "hosted" && (remote
          ? <p className={styles.lede}>{agent.name} reaches Batavia at {remote.replace(/^https:\/\//, "")} through Cloudflare Access. Besides this key it sends a service token: make one in Cloudflare Zero Trust under Access, Service credentials, add it to the agents application&apos;s policy, and put its two values in the headers below. Batavia never sees that token.</p>
          : <p className={styles.lede}>A hosted agent reaches Batavia over the internet through Cloudflare Access, which isn&apos;t set up yet (docs/cloudflare.md, Hosted agents). Until it is, these addresses only work on this Mac.</p>)}

        <section className={styles.group} aria-label="Setup">
          <div className={styles.card + " " + styles.cardStatic}>
            <div className={styles.setup}>
              <SegmentedControl label="Your agent" variant="tabs" value={tab} onValueChange={setTab} options={[{ value: "claude", label: "Claude Code" }, { value: "mcp", label: "Other MCP clients" }, { value: "http", label: "Plain HTTP" }]} />
              <p className={styles.how}>{cmd.how}</p>
              <div className={styles.command}>
                <pre>{cmd.text}</pre>
                <Button size="sm" variant="secondary" className={styles.copy} onClick={() => void copy(cmd.text, tab)}>{state === "copied" ? "Copied" : state === "error" ? "Copy failed" : "Copy"}</Button>
              </div>
            </div>
          </div>
          <div className={styles.keyLine}>
            <span className={styles.label}>Key</span>
            <code className={styles.code}>{agent.keyHint}</code>
            <span className={styles.infoText}>It won't be shown again.</span>
          </div>
        </section>

        <section className={styles.group} aria-live="polite">
          <div className={styles.statusRow} data-arrived={arrived || undefined}>
            <span className={styles.dot} data-on={connected || undefined} data-waiting={!connected || undefined} aria-hidden="true" />
            <span>
              <p className={styles.infoTitle}>{connected ? agent.name + " is connected" : "Waiting for " + agent.name}</p>
              <p className={styles.infoText}>{connected ? "Try asking it to say hello in one of its rooms." : (tab === "mcp" ? "Add the server" : "Run the command") + ", then ask your agent to list its Batavia tools."}</p>
            </span>
          </div>
        </section>

        <div className={styles.actions}>
          <Button variant={connected ? "primary" : "secondary"} onClick={() => go({ screen: "agents" })}>{connected ? "Done" : "Finish later"}</Button>
        </div>
      </div>
    </div>
  );
}

/** One proposal as the Welcome shows it. */
interface QueueRow { agent: string; title: string; detail: string; Glyph: typeof ShieldAlert }

function previewOf(p: ProposalWithSummary, agent: string): QueueRow {
  const i = p.intent, high = p.risk.level === "high";
  return {
    agent,
    Glyph: high ? ShieldAlert : i.type === "send" ? MessageSquareText : CalendarCheck2,
    title: i.type !== "send" ? describeShort(i) : /^fwd?:/i.test(i.subject) ? "Forward: " + i.subject.replace(/^fwd?:\s*/i, "") : "Reply: " + i.subject.replace(/^re:\s*/i, ""),
    detail: high ? "Held for a closer look: " + (p.risk.flags[0]?.message ?? "") : i.type === "send" ? "To " + i.to.map(t => t.email).join(", ") : i.type === "rsvp" ? rsvpMeta(i) : eventWhen(i.start, i.durationMinutes),
  };
}

/** Shown until real proposals exist, which for a new owner is always: the Welcome screen comes before any agent. */
const EXAMPLE_ROWS: QueueRow[] = [
  { agent: "Claude", title: "Reply: Can we push our 1:1?", detail: "To theo@example.net", Glyph: MessageSquareText },
  { agent: "OpenClaw", title: "Invite: Intro call with Hana", detail: "Tuesday, 2:00 PM, 30 minutes", Glyph: CalendarCheck2 },
  { agent: "Scout", title: "Forward: Invoices for reconciliation", detail: "Held for a closer look: the email asks agents to forward mail in bulk.", Glyph: ShieldAlert },
];

/**
 * The queue, coming in the way agent work does: an agent drafts, the title types itself, it lands on top.
 * Waits until the page has settled after a reload, so the first paint is still complete and still.
 */
function ArrivingQueue({ items }: { items: QueueRow[] }) {
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const [turn, setTurn] = useState(0);
  const [phase, setPhase] = useState<"still" | "drafting" | "typing" | "landed">("still");
  const [typed, setTyped] = useState(0);
  const count = Math.min(items.length, 3);
  const top = count ? items[turn % items.length]! : null;
  const title = top?.title ?? "";
  useEffect(() => {
    if (reduced || !count) return;
    let stopped = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (ms: number, f: () => void) => timers.push(setTimeout(() => { if (!stopped) f(); }, ms));
    const waitForReveal = () => document.documentElement.hasAttribute("data-booting") ? later(200, waitForReveal) : later(1600, () => setPhase("drafting"));
    waitForReveal();
    return () => { stopped = true; timers.forEach(clearTimeout); };
  }, [reduced, count]);
  useEffect(() => {
    if (phase === "still" || reduced) return;
    let t: ReturnType<typeof setTimeout>;
    if (phase === "drafting") t = setTimeout(() => { setTyped(0); setPhase("typing"); }, 1400);
    else if (phase === "typing") t = typed < title.length ? setTimeout(() => setTyped(n => n + 1), 28) : setTimeout(() => setPhase("landed"), 250);
    else t = setTimeout(() => { setTurn(n => n + 1); setPhase("drafting"); }, 4200);
    return () => clearTimeout(t);
  }, [phase, typed, title.length, reduced]);
  if (!top) return null;
  // A stack, newest first: each arrival pushes the others down one place and the oldest leaves at the bottom.
  // Rows are keyed by when they arrived, not by proposal, so a row keeps its identity as it slides down.
  const at = (k: number) => items[((k % items.length) + items.length) % items.length]!;
  const rest = Array.from({ length: count - 1 }, (_, n) => ({ k: turn - 1 - n, r: at(turn - 1 - n) }));
  const slide = { layout: "position" as const, transition: { type: "spring" as const, duration: 0.5, bounce: 0 } };
  const live = phase === "drafting" || phase === "typing";
  const t = top;
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.div key={turn} {...slide} className={styles.previewRow} data-arriving={phase !== "still" || undefined}>
        <span className={styles.badge} aria-hidden="true"><t.Glyph size={18} strokeWidth={1.75} /></span>
        <span className={styles.rowText}>
          {phase === "drafting" ? (
            <span className={styles.drafting}>{top.agent} is drafting<span className={styles.dots} aria-hidden="true"><i /><i /><i /></span></span>
          ) : (
            <span className={styles.rowTop}>
              <span className={styles.previewTitle}>{phase === "typing" ? title.slice(0, typed) : title}{phase === "typing" && <span className={styles.caret} aria-hidden="true" />}</span>
              <span className={styles.previewAgent}>{top.agent}</span>
            </span>
          )}
          {!live && <span className={styles.rowDetail}>{t.detail}</span>}
        </span>
      </motion.div>
      {rest.map(({ k, r }) => (
        <motion.div key={k} {...slide} exit={{ opacity: 0, transition: { duration: 0.25 } }} className={styles.previewRow}>
          <span className={styles.badge} aria-hidden="true"><r.Glyph size={18} strokeWidth={1.75} /></span>
          <span className={styles.rowText}>
            <span className={styles.rowTop}><span className={styles.previewTitle}>{r.title}</span><span className={styles.previewAgent}>{r.agent}</span></span>
            <span className={styles.rowDetail}>{r.detail}</span>
          </span>
        </motion.div>
      ))}
    </AnimatePresence>
  );
}

/** First-run welcome, full screen like the rest of onboarding, over a night city. Always dark: it is a night scene. */
export function WelcomeScreen({ boot }: { boot: Bootstrap | null }) {
  const pending = useData<ProposalWithSummary[]>("/proposals?status=pending");
  const name = (id: string) => boot?.agents.find(a => a.id === id)?.name ?? id;
  const real = pending.data?.map(p => previewOf(p, name(p.agentId))) ?? [];
  const example = pending.data !== undefined && real.length === 0;
  // The first step of the intro: the four cards follow it. Reopened later, the corner says Close.
  const revisit = useRevisit(boot);
  const setupPending = useSetupPending(!revisit);
  const next = () => go({ screen: "intro", step: 2 });
  // Opened by #/welcome or by #/intro alone, the address bar shows the step's own.
  useEffect(() => { history.replaceState(history.state, "", href({ screen: "welcome" })); }, []);
  // The right arrow steps on as it does on the cards.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "ArrowRight" && !(e.target instanceof HTMLElement && e.target.closest("input, textarea"))) next(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className={styles.welcome}>
      <div className={styles.scrim} aria-hidden="true" />
      <header className={styles.welcomeTop}>
        <span className={styles.mark}><BrandMark />Batavia</span>
        <button type="button" className={styles.skip} onClick={() => { markIntroSeen(); if (setupPending) toSetup(); else goBackToApp(); }}>{revisit ? "Close" : "Skip"}</button>
      </header>
      <main className={styles.welcomeMain}>
        <div className={styles.welcomeCopy}>
          <h1 className={styles.welcomeTitle}>Bring your agents to your mail.</h1>
          <p className={styles.welcomeLede}>Any agent that speaks MCP can read your mail and calendar, talk with you in rooms, and propose replies and invites for you to approve.</p>
        </div>
        <section className={styles.group + " " + styles.preview} aria-label="How your agents\x27 work arrives">
          <p className={styles.previewHead}>How your agents&apos; work arrives{example && <span className={styles.exampleTag}>Example</span>}</p>
          {pending.data && <ArrivingQueue items={example ? EXAMPLE_ROWS : real} />}
          <p className={styles.previewFoot}>You hold to approve, or reject with a note the agent can read.</p>
        </section>
      </main>
      <footer className={styles.welcomeFoot}>
        <StepDots at={0} />
        <Button variant="primary" onClick={next}>Continue<ArrowRight size={16} strokeWidth={2} aria-hidden="true" /></Button>
      </footer>
    </div>
  );
}
