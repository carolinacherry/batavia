import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Actor, AgentRecord, AgentStore, Decider, EventKind, StoredEvent, AuditAction, AuditEntry, Email, Proposal, ProposalAutopilot, ProposalStatus, Room, RoomMessage } from "@batavia/core";

type Row = Record<string, unknown>;
const EVENTS_KEPT_MS = 7 * 24 * 3600 * 1000;
/** How stale an agent's last-seen time gets before a call tells open pages again; well inside the 10-minute "connected" window. */
const TOUCH_EVENT_MS = 2 * 60_000;
/** How long a deleted room message can still be restored. The app's undo lasts seconds; this leaves room for a slow click. */
const DELETED_KEPT_MS = 10 * 60 * 1000;

/** SQLite via node:sqlite (no native build). WAL mode so the stdio and HTTP processes can share one file. */
export class SqliteStore implements AgentStore {
  readonly db: DatabaseSync;
  /** Where agents and photos live: the workspace database when there is one, else this mailbox's own. */
  private readonly agents: string;
  private readonly photos: string;
  /**
   * path: this mailbox's records (proposals, audit, rooms, drafts state). workspacePath: agents and photos, shared by
   * every mailbox the workspace reads, so pointing the app at another mailbox keeps them. Without it (demo, checks)
   * they stay in the mailbox's file.
   */
  constructor(path: string, workspacePath?: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS proposals (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, intent TEXT NOT NULL, status TEXT NOT NULL, risk TEXT NOT NULL,
        created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT, reason TEXT, result TEXT, thread_id TEXT);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL,
        action TEXT NOT NULL, proposal_id TEXT, thread_id TEXT, summary TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, name TEXT NOT NULL, topic TEXT NOT NULL, member_ids TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS room_messages (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, author_kind TEXT NOT NULL, author_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
      -- One row per change, append-only and numbered.
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL);
      -- Agent keys are stored only as SHA-256 hashes; the key itself is shown to the owner once.
      CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, runtime TEXT NOT NULL, access TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE, key_hint TEXT NOT NULL, created_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT);
      INSERT OR IGNORE INTO meta (k, v) VALUES ('version', 0);
      -- The audit log is append-only.
      CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
    `);
    // A database without the archived column gets it on first start.
    const roomColumns = (this.db.prepare("PRAGMA table_info(rooms)").all() as Row[]).map(c => String(c.name));
    if (!roomColumns.includes("archived_at")) this.db.exec("ALTER TABLE rooms ADD COLUMN archived_at TEXT");
    // Room messages can be edited, and deleted with a short undo: a deleted message is hidden at once and purged a few minutes later.
    const messageColumns = (this.db.prepare("PRAGMA table_info(room_messages)").all() as Row[]).map(c => String(c.name));
    if (!messageColumns.includes("edited_at")) this.db.exec("ALTER TABLE room_messages ADD COLUMN edited_at TEXT");
    if (!messageColumns.includes("deleted_at")) this.db.exec("ALTER TABLE room_messages ADD COLUMN deleted_at TEXT");
    // Who a message @mentions, as agent ids (JSON). Worked out by the server from the text, never taken from the sender.
    if (!messageColumns.includes("mentions")) this.db.exec("ALTER TABLE room_messages ADD COLUMN mentions TEXT");
    // The last edit that mentioned someone new, as { at, ids } (JSON), so those agents hear the message again.
    if (!messageColumns.includes("mention_added")) this.db.exec("ALTER TABLE room_messages ADD COLUMN mention_added TEXT");
    if (!messageColumns.includes("mention_added_at")) this.db.exec("ALTER TABLE room_messages ADD COLUMN mention_added_at TEXT");
    // Proposals an agent's message is about (JSON ids), so the room can link straight to the draft.
    if (!messageColumns.includes("proposal_ids")) this.db.exec("ALTER TABLE room_messages ADD COLUMN proposal_ids TEXT");
    // The message this one answers, in the same room.
    if (!messageColumns.includes("reply_to")) this.db.exec("ALTER TABLE room_messages ADD COLUMN reply_to TEXT");
    if (!messageColumns.includes("thread_id")) this.db.exec("ALTER TABLE room_messages ADD COLUMN thread_id TEXT");
    this.db.exec("CREATE TABLE IF NOT EXISTS room_reactions (message_id TEXT NOT NULL, emoji TEXT NOT NULL, author_kind TEXT NOT NULL, author_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (message_id, emoji, author_kind, author_id))");
    const agentColumns = (this.db.prepare("PRAGMA table_info(agents)").all() as Row[]).map(c => String(c.name));
    if (!agentColumns.includes("avatar")) this.db.exec("ALTER TABLE agents ADD COLUMN avatar TEXT");
    // A missing date means the key never expires.
    if (!agentColumns.includes("key_expires_at")) this.db.exec("ALTER TABLE agents ADD COLUMN key_expires_at TEXT");
    // Autopilot's checks on a send, its hold, and why it went back to waiting (JSON). Absent while Autopilot was off.
    const proposalColumns = (this.db.prepare("PRAGMA table_info(proposals)").all() as Row[]).map(c => String(c.name));
    if (!proposalColumns.includes("autopilot")) this.db.exec("ALTER TABLE proposals ADD COLUMN autopilot TEXT");
    // Inbound deliveries already handed to the mail server, so a retried delivery is not delivered twice.
    this.db.exec("CREATE TABLE IF NOT EXISTS ingested (id TEXT PRIMARY KEY, at TEXT NOT NULL)");
    // Snoozed threads: out of the Inbox until "until", then back on top, unread.
    this.db.exec("CREATE TABLE IF NOT EXISTS snoozes (thread_id TEXT PRIMARY KEY, until TEXT NOT NULL)");
    // One row per outgoing Message-ID: written before the send goes out and completed after, so a retry never resends.
    this.db.exec("CREATE TABLE IF NOT EXISTS outbox (message_id TEXT PRIMARY KEY, email TEXT, created_at TEXT NOT NULL)");
    // Uploaded photos for the owner ("owner") and agents (their id), already resized and re-encoded by the app.
    this.db.exec("CREATE TABLE IF NOT EXISTS photos (key TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL, updated_at TEXT NOT NULL)");
    this.pruneEvents();
    this.agents = "main.agents"; this.photos = "main.photos";
    if (workspacePath) {
      mkdirSync(dirname(workspacePath), { recursive: true });
      this.db.prepare("ATTACH DATABASE ? AS ws").run(workspacePath);
      this.db.exec(`
        PRAGMA ws.journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS ws.agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, runtime TEXT NOT NULL, access TEXT NOT NULL,
          key_hash TEXT NOT NULL UNIQUE, key_hint TEXT NOT NULL, created_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT, avatar TEXT, key_expires_at TEXT);
        CREATE TABLE IF NOT EXISTS ws.photos (key TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS ws.meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      `);
      // The first mailbox to open a new workspace brings its agents and photos along, once. The mailbox's own copies
      // stay where they were, unused, so going back to a build without workspaces loses nothing.
      if (!this.db.prepare("SELECT 1 FROM ws.meta WHERE k = 'seeded_from'").get()) {
        this.db.exec(`
          INSERT OR IGNORE INTO ws.agents (id, name, description, runtime, access, key_hash, key_hint, created_at, last_seen_at, revoked_at, avatar, key_expires_at)
            SELECT id, name, description, runtime, access, key_hash, key_hint, created_at, last_seen_at, revoked_at, avatar, key_expires_at FROM main.agents;
          INSERT OR IGNORE INTO ws.photos (key, mime, data, updated_at) SELECT key, mime, data, updated_at FROM main.photos;
        `);
        this.db.prepare("INSERT INTO ws.meta (k, v) VALUES ('seeded_from', ?)").run(path);
      }
      this.agents = "ws.agents"; this.photos = "ws.photos";
    }
  }
  /** Every change appends one event: what kind of record changed and which one. Kept a week; open screens read it. */
  private bump(kind: EventKind, subject: string) {
    const r = this.db.prepare("INSERT INTO events (at, kind, subject) VALUES (?, ?, ?)").run(new Date().toISOString(), kind, subject);
    if (Number(r.lastInsertRowid) % 1000 === 0) this.pruneEvents();
  }
  private pruneEvents() { this.db.prepare("DELETE FROM events WHERE at < ?").run(new Date(Date.now() - EVENTS_KEPT_MS).toISOString()); }
  /** The newest event's number; 0 before the first. */
  version(): number { return Number((this.db.prepare("SELECT MAX(seq) AS v FROM events").get() as Row).v ?? 0); }
  /** Events after seq, oldest first. gap: older events were already trimmed, so a reader should reload everything. */
  eventsSince(seq: number, limit = 500): { events: StoredEvent[]; gap: boolean } {
    const rows = (this.db.prepare("SELECT seq, at, kind, subject FROM events WHERE seq > ? ORDER BY seq LIMIT ?").all(seq, limit) as Row[])
      .map(r => ({ seq: Number(r.seq), at: String(r.at), kind: r.kind as EventKind, subject: String(r.subject) }));
    const oldest = Number((this.db.prepare("SELECT MIN(seq) AS s FROM events").get() as Row).s ?? 0);
    return { events: rows, gap: rows.length === limit || (seq > 0 && oldest > seq + 1) };
  }

  get(key: string): string | null { const r = this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as Row | undefined; return r ? String(r.value) : null; }
  set(key: string, value: string) { this.db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value); this.bump("setting", key); }

  insertProposal(p: Proposal) {
    this.db.prepare("INSERT INTO proposals (id, agent_id, intent, status, risk, created_at, thread_id, autopilot) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(p.id, p.agentId, JSON.stringify(p.intent), p.status, JSON.stringify(p.risk), p.createdAt, p.intent.threadId ?? null, p.autopilot ? JSON.stringify(p.autopilot) : null);
    this.bump("proposal", p.id);
  }
  updateProposal(id: string, patch: Partial<Pick<Proposal, "status" | "decidedAt" | "decidedBy" | "reason" | "result" | "autopilot">>) {
    const cur = this.getProposal(id);
    if (!cur) throw new Error("No proposal " + id);
    const next = { ...cur, ...patch };
    this.db.prepare("UPDATE proposals SET status = ?, decided_at = ?, decided_by = ?, reason = ?, result = ?, autopilot = ? WHERE id = ?")
      .run(next.status, next.decidedAt ?? null, next.decidedBy ? JSON.stringify(next.decidedBy) : null, next.reason ?? null, next.result ? JSON.stringify(next.result) : null, next.autopilot ? JSON.stringify(next.autopilot) : null, id);
    this.bump("proposal", id);
  }
  private toProposal(r: Row): Proposal {
    return {
      id: String(r.id), agentId: String(r.agent_id), intent: JSON.parse(String(r.intent)), status: r.status as ProposalStatus, risk: JSON.parse(String(r.risk)),
      createdAt: String(r.created_at), decidedAt: r.decided_at ? String(r.decided_at) : undefined, decidedBy: r.decided_by ? JSON.parse(String(r.decided_by)) as Decider : undefined,
      reason: r.reason ? String(r.reason) : undefined, result: r.result ? JSON.parse(String(r.result)) : undefined,
      ...(r.autopilot ? { autopilot: JSON.parse(String(r.autopilot)) as ProposalAutopilot } : {}),
    };
  }
  getProposal(id: string) { const r = this.db.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as Row | undefined; return r ? this.toProposal(r) : null; }
  listProposals(f: { agentId?: string; status?: ProposalStatus[]; threadId?: string } = {}) {
    return (this.db.prepare("SELECT * FROM proposals ORDER BY created_at DESC").all() as Row[]).map(r => this.toProposal(r))
      .filter(p => (!f.agentId || p.agentId === f.agentId) && (!f.status || f.status.includes(p.status)) && (!f.threadId || p.intent.threadId === f.threadId));
  }
  countProposalsSince(agentId: string, since: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM proposals WHERE agent_id = ? AND created_at >= ?").get(agentId, since) as { n: number }).n);
  }
  appendAudit(e: { at: string; actor: Actor; action: AuditAction; proposalId?: string; threadId?: string; summary: string }): AuditEntry {
    const r = this.db.prepare("INSERT INTO audit (at, actor_kind, actor_id, action, proposal_id, thread_id, summary) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(e.at, e.actor.kind, e.actor.id, e.action, e.proposalId ?? null, e.threadId ?? null, e.summary);
    this.bump("audit", e.threadId ?? e.proposalId ?? "");
    return { id: Number(r.lastInsertRowid), ...e };
  }
  /**
   * Newest first. A proposal's trail is asked for by its ID, so no amount of later activity can push it out of view. A
   * thread's history keeps only each agent's latest read of it: an agent can read a thread 120 times a minute, and
   * every read would otherwise take one of the 50 places the decisions on that thread also need.
   */
  listAudit(f: { threadId?: string; proposalId?: string; limit?: number } = {}): AuditEntry[] {
    const limit = Number.isFinite(f.limit) ? Math.min(Math.max(Math.trunc(f.limit!), 1), 1000) : 200;
    const rows = (f.proposalId
      ? this.db.prepare("SELECT * FROM audit WHERE proposal_id = ? ORDER BY id DESC LIMIT ?").all(f.proposalId, limit)
      : f.threadId
      ? this.db.prepare("SELECT * FROM audit WHERE thread_id = ? AND (action != 'tool.called' OR id IN (SELECT MAX(id) FROM audit WHERE thread_id = ? AND action = 'tool.called' GROUP BY actor_kind, actor_id)) ORDER BY id DESC LIMIT ?").all(f.threadId, f.threadId, limit)
      : this.db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT ?").all(limit)) as Row[];
    return rows.map(r => ({ id: Number(r.id), at: String(r.at), actor: { kind: r.actor_kind as Actor["kind"], id: String(r.actor_id) }, action: r.action as AuditAction,
      proposalId: r.proposal_id ? String(r.proposal_id) : undefined, threadId: r.thread_id ? String(r.thread_id) : undefined, summary: String(r.summary) }));
  }
  upsertRoom(room: Room) { this.db.prepare("INSERT OR REPLACE INTO rooms (id, name, topic, member_ids, archived_at) VALUES (?, ?, ?, ?, ?)").run(room.id, room.name, room.topic, JSON.stringify(room.memberIds), room.archivedAt ?? null); this.bump("room", room.id); }
  listRooms(): Room[] {
    return (this.db.prepare("SELECT * FROM rooms ORDER BY rowid").all() as Row[])
      .map(r => ({ id: String(r.id), name: String(r.name), topic: String(r.topic), memberIds: JSON.parse(String(r.member_ids)), ...(r.archived_at ? { archivedAt: String(r.archived_at) } : {}) }));
  }
  setRoomArchived(id: string, at: string | null) { this.db.prepare("UPDATE rooms SET archived_at = ? WHERE id = ?").run(at, id); this.bump("room", id); }
  /** The room and its messages. The audit keeps the record that it existed. */
  deleteRoom(id: string) {
    this.db.prepare("DELETE FROM room_reactions WHERE message_id IN (SELECT id FROM room_messages WHERE room_id = ?)").run(id);
    this.db.prepare("DELETE FROM room_messages WHERE room_id = ?").run(id);
    this.db.prepare("DELETE FROM rooms WHERE id = ?").run(id);
    this.bump("room", id);
  }
  getRoom(id: string) { return this.listRooms().find(r => r.id === id) ?? null; }
  listRoomMessages(roomId: string, limit = 200): RoomMessage[] {
    this.purgeDeletedMessages(roomId);
    const rows = (this.db.prepare("SELECT * FROM (SELECT * FROM room_messages WHERE room_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ?) ORDER BY created_at ASC").all(roomId, limit) as Row[]).map(r => this.toRoomMessage(r));
    if (!rows.length) return rows;
    const reactions = new Map<string, Map<string, Actor[]>>();
    const ids = rows.map(m => m.id);
    for (const r of this.db.prepare("SELECT * FROM room_reactions WHERE message_id IN (" + ids.map(() => "?").join(",") + ") ORDER BY created_at, rowid").all(...ids) as Row[]) {
      const byEmoji = reactions.get(String(r.message_id)) ?? new Map<string, Actor[]>();
      byEmoji.set(String(r.emoji), [...(byEmoji.get(String(r.emoji)) ?? []), { kind: r.author_kind as Actor["kind"], id: String(r.author_id) }]);
      reactions.set(String(r.message_id), byEmoji);
    }
    return rows.map(m => { const r = reactions.get(m.id); return r ? { ...m, reactions: [...r].map(([emoji, by]) => ({ emoji, by })) } : m; });
  }
  /** A message by id, also while it waits out its undo window (deletedAt set). */
  getRoomMessage(id: string): (RoomMessage & { deletedAt?: string }) | null {
    const r = this.db.prepare("SELECT * FROM room_messages WHERE id = ?").get(id) as Row | undefined;
    return r ? { ...this.toRoomMessage(r), ...(r.deleted_at ? { deletedAt: String(r.deleted_at) } : {}) } : null;
  }
  editRoomMessage(id: string, text: string, at: string, mentions: string[] = [], added: string[] = []) {
    const m = this.getRoomMessage(id);
    if (!m) return;
    this.db.prepare("UPDATE room_messages SET text = ?, edited_at = ?, mentions = ? WHERE id = ?").run(text, at, mentions.length ? JSON.stringify(mentions) : null, id);
    if (added.length) this.db.prepare("UPDATE room_messages SET mention_added = ?, mention_added_at = ? WHERE id = ?").run(JSON.stringify(added), at, id);
    this.bump("room", m.roomId);
  }
  /** at hides the message (deleted, still undoable); null brings it back. */
  setRoomMessageDeleted(id: string, at: string | null) {
    const m = this.getRoomMessage(id);
    if (!m) return;
    this.db.prepare("UPDATE room_messages SET deleted_at = ? WHERE id = ?").run(at, id);
    this.bump("room", m.roomId);
  }
  /** Adds the reaction, or takes it back if this person already reacted with it. Returns whether it is now on. */
  toggleRoomReaction(messageId: string, emoji: string, by: Actor, at: string) {
    const m = this.getRoomMessage(messageId);
    if (!m) return false;
    const gone = this.db.prepare("DELETE FROM room_reactions WHERE message_id = ? AND emoji = ? AND author_kind = ? AND author_id = ?").run(messageId, emoji, by.kind, by.id);
    if (!Number(gone.changes)) this.db.prepare("INSERT INTO room_reactions (message_id, emoji, author_kind, author_id, created_at) VALUES (?, ?, ?, ?, ?)").run(messageId, emoji, by.kind, by.id, at);
    this.bump("room", m.roomId);
    return !Number(gone.changes);
  }
  roomMessageLinking(proposalId: string): RoomMessage | null {
    const r = this.db.prepare("SELECT * FROM room_messages WHERE proposal_ids LIKE ? AND deleted_at IS NULL ORDER BY created_at LIMIT 1").get("%" + JSON.stringify(proposalId) + "%") as Row | undefined;
    return r ? this.toRoomMessage(r) : null;
  }

  roomMessagesAbout(threadId: string, limit = 50): RoomMessage[] {
    return (this.db.prepare("SELECT * FROM (SELECT * FROM room_messages WHERE thread_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ?) ORDER BY created_at ASC").all(threadId, limit) as Row[]).map(r => this.toRoomMessage(r));
  }

  /**
   * Messages posted in these rooms after a time, or edited after it to mention someone new, oldest first, without deleted
   * ones: what an agent waiting on its rooms hasn't heard.
   */
  roomMessagesAfter(roomIds: string[], after: string, limit = 50): RoomMessage[] {
    if (!roomIds.length) return [];
    return (this.db.prepare("SELECT * FROM room_messages WHERE room_id IN (" + roomIds.map(() => "?").join(",") + ") AND (created_at > ? OR mention_added_at > ?) AND deleted_at IS NULL ORDER BY COALESCE(mention_added_at, created_at) ASC LIMIT ?").all(...roomIds, after, after, limit) as Row[]).map(r => this.toRoomMessage(r));
  }
  /** Tells open screens something in the room changed that isn't stored, such as an agent typing. */
  touchRoom(roomId: string) { this.bump("room", roomId); }
  /** Deleted messages past the undo window go for good, with their reactions. */
  private purgeDeletedMessages(roomId: string) {
    const before = new Date(Date.now() - DELETED_KEPT_MS).toISOString();
    this.db.prepare("DELETE FROM room_reactions WHERE message_id IN (SELECT id FROM room_messages WHERE room_id = ? AND deleted_at < ?)").run(roomId, before);
    this.db.prepare("DELETE FROM room_messages WHERE room_id = ? AND deleted_at < ?").run(roomId, before);
  }
  private toRoomMessage(r: Row): RoomMessage {
    return { id: String(r.id), roomId: String(r.room_id), author: { kind: r.author_kind as Actor["kind"], id: String(r.author_id) }, text: String(r.text), createdAt: String(r.created_at),
      ...(r.edited_at ? { editedAt: String(r.edited_at) } : {}), ...(r.mentions ? { mentions: JSON.parse(String(r.mentions)) as string[] } : {}),
      ...(r.mention_added && r.mention_added_at ? { mentionAdded: { at: String(r.mention_added_at), ids: JSON.parse(String(r.mention_added)) as string[] } } : {}),
      ...(r.proposal_ids ? { proposalIds: JSON.parse(String(r.proposal_ids)) as string[] } : {}),
      ...(r.reply_to ? { replyTo: String(r.reply_to) } : {}), ...(r.thread_id ? { threadId: String(r.thread_id) } : {}) };
  }
  insertRoomMessage(m: RoomMessage) {
    this.db.prepare("INSERT INTO room_messages (id, room_id, author_kind, author_id, text, created_at, mentions, proposal_ids, reply_to, thread_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(m.id, m.roomId, m.author.kind, m.author.id, m.text, m.createdAt, m.mentions?.length ? JSON.stringify(m.mentions) : null, m.proposalIds?.length ? JSON.stringify(m.proposalIds) : null, m.replyTo ?? null, m.threadId ?? null);
    this.bump("room", m.roomId);
  }
  private toAgent(r: Row): AgentRecord {
    return { id: String(r.id), name: String(r.name), description: String(r.description), runtime: r.runtime as AgentRecord["runtime"], access: JSON.parse(String(r.access)),
      keyHint: String(r.key_hint), createdAt: String(r.created_at), lastSeenAt: r.last_seen_at ? String(r.last_seen_at) : undefined, revokedAt: r.revoked_at ? String(r.revoked_at) : undefined,
      ...(r.key_expires_at ? { keyExpiresAt: String(r.key_expires_at) } : {}),
      ...(r.avatar ? { avatar: JSON.parse(String(r.avatar)) } : {}) };
  }
  /** null: never tried. email null: a send started but did not record its result (a crash, or still in flight). */
  outboxEntry(messageId: string): { email: Email | null; startedAt: string } | null {
    const r = this.db.prepare("SELECT email, created_at FROM outbox WHERE message_id = ?").get(messageId) as Row | undefined;
    return r ? { email: r.email == null ? null : JSON.parse(String(r.email)) as Email, startedAt: String(r.created_at) } : null;
  }
  outboxStart(messageId: string, at: string) { this.db.prepare("INSERT OR IGNORE INTO outbox (message_id, created_at) VALUES (?, ?)").run(messageId, at); }
  outboxDone(messageId: string, email: Email) { this.db.prepare("UPDATE outbox SET email = ? WHERE message_id = ?").run(JSON.stringify(email), messageId); }
  snooze(threadId: string, until: string) { this.db.prepare("INSERT INTO snoozes (thread_id, until) VALUES (?, ?) ON CONFLICT(thread_id) DO UPDATE SET until = excluded.until").run(threadId, until); this.bump("mail", threadId); }
  unsnooze(threadId: string) { this.db.prepare("DELETE FROM snoozes WHERE thread_id = ?").run(threadId); this.bump("mail", threadId); }
  snoozes(): Map<string, string> { return new Map((this.db.prepare("SELECT thread_id, until FROM snoozes").all() as Row[]).map(r => [String(r.thread_id), String(r.until)])); }
  dueSnoozes(now: string): string[] { return (this.db.prepare("SELECT thread_id FROM snoozes WHERE until <= ?").all(now) as Row[]).map(r => String(r.thread_id)); }
  lastIngestedAt(): string | null { return (this.db.prepare("SELECT MAX(at) AS at FROM ingested").get() as { at: string | null }).at; }
  /** Sends made with a retry key are in the outbox; the owner's own sends without one (setup's test) are only in the audit log. */
  lastSentAt(): string | null {
    return (this.db.prepare("SELECT MAX(at) AS at FROM (SELECT created_at AS at FROM outbox WHERE email IS NOT NULL UNION ALL SELECT at FROM audit WHERE action = 'mail.sent')").get() as { at: string | null }).at;
  }
  wasIngested(id: string) { return !!this.db.prepare("SELECT 1 FROM ingested WHERE id = ?").get(id); }
  /** Also bumps the version: the mail itself lands in Stalwart, so this is how open screens learn it arrived. */
  markIngested(id: string) { this.db.prepare("INSERT OR IGNORE INTO ingested (id, at) VALUES (?, ?)").run(id, new Date().toISOString()); this.bump("mail", id); }
  setPhoto(key: string, mime: string, data: Uint8Array) {
    this.db.prepare("INSERT INTO " + this.photos + " (key, mime, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at")
      .run(key, mime, data, new Date().toISOString());
    this.bump("photo", key);
  }
  getPhoto(key: string): { mime: string; data: Uint8Array; updatedAt: string } | null {
    const r = this.db.prepare("SELECT * FROM " + this.photos + " WHERE key = ?").get(key) as Row | undefined;
    return r ? { mime: String(r.mime), data: r.data as Uint8Array, updatedAt: String(r.updated_at) } : null;
  }
  deletePhoto(key: string) { this.db.prepare("DELETE FROM " + this.photos + " WHERE key = ?").run(key); this.bump("photo", key); }
  listAgents(): AgentRecord[] { return (this.db.prepare("SELECT * FROM " + this.agents + " ORDER BY created_at, rowid").all() as Row[]).map(r => this.toAgent(r)); }
  getAgent(id: string) { const r = this.db.prepare("SELECT * FROM " + this.agents + " WHERE id = ?").get(id) as Row | undefined; return r ? this.toAgent(r) : null; }
  insertAgent(a: AgentRecord, keyHash: string) {
    this.db.prepare("INSERT INTO " + this.agents + " (id, name, description, runtime, access, key_hash, key_hint, created_at, key_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(a.id, a.name, a.description, a.runtime, JSON.stringify(a.access), keyHash, a.keyHint, a.createdAt, a.keyExpiresAt ?? null);
    this.bump("agent", a.id);
  }
  /** keyExpiresAt is set only together with keyHash: a new key brings its own expiry (null for never). */
  updateAgent(id: string, p: Partial<Pick<AgentRecord, "name" | "description" | "runtime" | "access" | "keyHint" | "revokedAt" | "avatar">> & { keyHash?: string; keyExpiresAt?: string | null }) {
    const cur = this.getAgent(id);
    if (!cur) throw new Error("No agent " + id);
    const n = { ...cur, ...p };
    this.db.prepare("UPDATE " + this.agents + " SET name = ?, description = ?, runtime = ?, access = ?, key_hint = ?, revoked_at = ?, avatar = ? WHERE id = ?")
      .run(n.name, n.description, n.runtime, JSON.stringify(n.access), n.keyHint, n.revokedAt ?? null, n.avatar ? JSON.stringify(n.avatar) : null, id);
    // A new key starts unseen, so the owner can watch it connect.
    if (p.keyHash) this.db.prepare("UPDATE " + this.agents + " SET key_hash = ?, key_expires_at = ?, last_seen_at = NULL WHERE id = ?").run(p.keyHash, p.keyExpiresAt ?? null, id);
    this.bump("agent", id);
  }
  agentForKeyHash(keyHash: string) {
    const r = this.db.prepare("SELECT * FROM " + this.agents + " WHERE key_hash = ? AND revoked_at IS NULL").get(keyHash) as Row | undefined;
    return r ? this.toAgent(r) : null;
  }
  /** When open pages were last told each agent's last-seen time. An agent polling every few seconds is never 2 minutes stale, so this can't come from last_seen_at. */
  private agentToldAt = new Map<string, number>();
  /** Pages learn of a first connection, a return, and every couple of minutes while connected, not of each call. */
  touchAgent(id: string, at: string) {
    this.db.prepare("UPDATE " + this.agents + " SET last_seen_at = ? WHERE id = ?").run(at, id);
    const t = Date.parse(at), told = this.agentToldAt.get(id);
    if (told !== undefined && t - told < TOUCH_EVENT_MS) return;
    this.agentToldAt.set(id, t);
    this.bump("agent", id);
  }
  deleteAgent(id: string) { this.db.prepare("DELETE FROM " + this.agents + " WHERE id = ?").run(id); this.bump("agent", id); }
  setRoomMembers(roomId: string, memberIds: string[]) {
    this.db.prepare("UPDATE rooms SET member_ids = ? WHERE id = ?").run(JSON.stringify(memberIds), roomId);
    this.bump("room", roomId);
  }
  isEmpty() { return Number((this.db.prepare("SELECT COUNT(*) AS n FROM rooms").get() as Row).n) === 0; }
}
