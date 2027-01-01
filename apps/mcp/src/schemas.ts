import { z } from "zod";
import { isTimeZone, KEY_EXPIRY } from "@batavia/core";

/**
 * Input shapes shared by the MCP tools, the agent REST mirror and the owner API, so every
 * entry point validates the same way. Fields that end up in mail or iCalendar headers reject
 * CR and LF: a line break there would let the sender inject extra headers.
 */
const headerSafe = z.string().regex(/^[^\r\n]*$/, "must not contain line breaks");

export const addr = z.object({ name: headerSafe.optional(), email: z.string().email() });

/**
 * Numbers and choices the read tools take. The REST mirror reads the same values from a query string, where
 * "-Infinity" and "abc" are also numbers to Number(), so both doors check them here.
 */
export const searchLimit = z.number().int().min(1).max(50).optional();
export const roomLimit = z.number().int().min(1).max(200).optional();
export const meetingMinutes = z.number().int().min(15).max(240);
export const waitSeconds = z.number().int().min(1).max(50).optional();
export const proposalStatus = z.enum(["pending", "held", "approved", "rejected", "executed", "failed"]).optional();

/** A local date-time that is a real moment: the pattern alone lets 2026-99-99T99:99 through, which fails only once approved. */
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, "must be a local date-time like 2026-12-22T14:00:00")
  .refine(v => { const d = new Date((v.length === 16 ? v + ":00" : v) + "Z"); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 19) === (v.length === 16 ? v + ":00" : v); }, "is not a real date and time");

// Sizes are bounded so one proposal can't fill the approval queue's screen or the database.
export const proposeSendShape = {
  to: z.array(addr).min(1).max(50),
  cc: z.array(addr).max(50).optional(),
  subject: headerSafe.min(1).max(998),
  body: z.string().min(1).max(500_000),
  threadId: z.string().max(200).optional().describe("Thread this replies to"),
  rationale: z.string().max(1000).optional().describe("One line for the owner: why this message"),
};

export const proposeEventShape = {
  title: headerSafe.min(1).max(200),
  start: localDateTime.describe("Local date-time, e.g. 2026-12-22T14:00:00"),
  durationMinutes: z.number().int().min(5).max(480),
  // An unknown zone is refused here: stored with the proposal, it fails on approval and breaks the calendar's week view.
  timeZone: headerSafe.max(64).refine(isTimeZone, "is not a known time zone").optional(),
  attendees: z.array(addr).max(50),
  description: z.string().max(5000).optional(),
  addVideoLink: z.boolean().optional(),
  threadId: z.string().max(200).optional(),
  rationale: z.string().max(1000).optional(),
};

export const proposeRsvpShape = {
  threadId: z.string().max(200).describe("Thread with the invitation"),
  emailId: z.string().regex(/^[\w-]{1,80}$/).describe("The message that carries the invitation: get_thread shows an invitation on it"),
  answer: z.enum(["accepted", "tentative", "declined"]).describe("accepted = Yes, tentative = Maybe, declined = No"),
  rationale: z.string().max(1000).optional().describe("One line for the owner: why this answer"),
};

/**
 * For one occurrence of a repeating event, as Google Calendar asks: change it alone ("this"), it and the later ones
 * ("following") or the whole series ("all", the default). occurrence is its recurrence id, its start on the series' clock.
 */
export const seriesScope = {
  scope: z.enum(["this", "following", "all"]).optional(),
  occurrence: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/).optional(),
};
export const ownerEventShape = {
  title: headerSafe.trim().min(1).max(200),
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/),
  durationMinutes: z.number().int().min(5).max(24 * 60),
  timeZone: headerSafe.min(1).max(64).refine(isTimeZone, "is not a known time zone"),
  location: z.string().trim().max(300).optional(),
  description: z.string().max(5000).optional(),
  /** All day: start is the day at midnight and durationMinutes is ignored (one day). */
  allDay: z.boolean().optional(),
  /** A Jitsi video call on the event; an existing link is kept when it stays on. */
  video: z.boolean().optional(),
  /** A repeat from the menu; left out on an edit, the series keeps the rule it has (a custom one included). */
  repeat: z.enum(["none", "daily", "weekly", "monthly", "yearly", "weekdays"]).optional(),
  /** Guests by address; they get an invitation by email. Left out on an edit, the guests stay as they are. */
  guests: z.array(z.string().trim().toLowerCase().email().max(254)).max(50).optional(),
  /** Reminders, in minutes before the start (Google's Notification rows); left out on an edit, the event keeps its own. */
  notify: z.array(z.number().int().min(0).max(4 * 7 * 24 * 60)).max(5).optional(),
  /** Google Calendar's Custom repeat; wins over repeat when both are sent. */
  customRepeat: z.object({
    frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
    interval: z.number().int().min(1).max(99),
    days: z.array(z.enum(["mo", "tu", "we", "th", "fr", "sa", "su"])).max(7).optional(),
    monthly: z.enum(["day", "nth"]).optional(),
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    count: z.number().int().min(1).max(999).optional(),
  }).optional(),
  ...seriesScope,
};

export const ownerSendShape = {
  threadId: z.string().optional(),
  to: z.array(addr).min(1),
  cc: z.array(addr).optional(),
  bcc: z.array(addr).optional(),
  subject: headerSafe,
  body: z.string().max(1_000_000),
  /** The message as the compose editor's HTML; rebuilt from an allowlist into the HTML part. */
  html: z.string().max(500_000).optional(),
  /** One per compose window or reply, kept across retries: the same key never sends twice. */
  idempotencyKey: z.string().uuid().optional(),
  /** Files already uploaded with POST /uploads. */
  attachments: z.array(z.object({ blobId: z.string().regex(/^[\w-]{1,100}$/), name: z.string().min(1).max(255), type: z.string().max(200) })).max(20).optional(),
  /** The draft this message was written in; it is deleted once the message is sent. */
  draftId: z.string().regex(/^[\w-]{1,100}$/).optional(),
};

/** The owner's unsent message, saved as they write. Recipients may be partial or empty. */
export const draftShape = {
  replaceId: z.string().regex(/^[\w-]{1,100}$/).optional(),
  threadId: z.string().regex(/^[\w-]{1,100}$/).optional(),
  to: z.array(z.string().trim().max(320)).max(100).default([]),
  cc: z.array(z.string().trim().max(320)).max(100).default([]),
  bcc: z.array(z.string().trim().max(320)).max(100).default([]),
  subject: z.string().max(998).default(""),
  html: z.string().max(500_000).default(""),
  attachments: z.array(z.object({ blobId: z.string().regex(/^[\w-]{1,100}$/), name: z.string().min(1).max(255), type: z.string().max(200) })).max(20).optional(),
};

export const postToRoomShape = { text: z.string().min(1).max(4000), replyTo: z.string().max(80).optional() };
/** The owner's post can say which email conversation it's about (asked from beside it). */
export const ownerPostShape = { ...postToRoomShape, threadId: z.string().max(100).optional() };
/** An agent's room post can link up to five of its own proposals, which the room shows as Review cards. */
export const agentPostShape = { ...postToRoomShape, proposalIds: z.array(z.string().max(80)).max(5).optional() };
/** Exactly one emoji (one grapheme), with any skin tone, flag, family or keycap, and nothing else: no text smuggled in as a reaction. */
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
const isEmoji = (e: string) => [...graphemes.segment(e)].length === 1
  && /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\p{Emoji_Component}|\u200d|\ufe0f|\u20e3)+$/u.test(e)
  && (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(e) || /^[0-9#*]\ufe0f?\u20e3$/u.test(e));
export const reactionShape = { emoji: z.string().min(1).max(16).refine(isEmoji, "Not an emoji") };

/** System mailboxes by role, labels by id ("label-..."). */
const readable = z.union([z.enum(["inbox", "sent", "archive"]), z.string().regex(/^label-[\w-]{1,80}$/) as z.ZodType<`label-${string}`>]);
const access = z.object({ mailboxes: z.array(readable).max(200), calendar: z.boolean(), contacts: z.boolean() });
export const agentShape = {
  name: headerSafe.trim().min(1).max(60),
  description: headerSafe.max(140).optional(),
  runtime: z.enum(["claude-code", "mcp", "hosted", "http"]),
  rooms: z.array(z.string().max(80)).max(50),
  access,
  /** How long the key works. Missing means the default (90 days). */
  keyExpiry: z.enum(KEY_EXPIRY).optional(),
};
/** Making a new key for an existing agent. */
export const agentKeyShape = { keyExpiry: z.enum(KEY_EXPIRY).optional() };
/** A label name, or a path like "Clients/Acme" (up to three levels). Line breaks are refused like in every header-bound field. */
const labelName = headerSafe.trim().min(1).max(60).refine(s => s.split("/").length <= 3 && s.split("/").every(p => p.trim().length > 0), "Use a name like Clients or Clients/Acme");
export const labelShape = { name: labelName };
export const labelRenameShape = { name: headerSafe.trim().min(1).max(40).refine(s => !s.includes("/"), "A new name cannot contain /") };
/** A Gmail-style filter: at least one criterion and one action (checked in the route). */
export const filterShape = {
  id: z.string().regex(/^f-[\w-]{1,40}$/).optional(),
  from: z.string().trim().max(200).optional(),
  subject: z.string().trim().max(200).optional(),
  to: z.string().trim().max(200).optional(),
  hasWords: z.string().trim().max(200).optional(),
  doesntHave: z.string().trim().max(200).optional(),
  sizeOver: z.number().int().positive().max(1_000_000_000).optional(),
  sizeUnder: z.number().int().positive().max(1_000_000_000).optional(),
  skipInbox: z.boolean().optional(),
  markRead: z.boolean().optional(),
  star: z.boolean().optional(),
  label: z.string().regex(/^label-[\w-]{1,80}$/).optional(),
  trash: z.boolean().optional(),
  /** Also act on the conversations already in the mailbox that match ("Also apply to matching conversations"). */
  applyExisting: z.boolean().optional(),
};
/** The owner's answer to an invitation in a message they received. */
export const invitationAnswerShape = { emailId: z.string().regex(/^[\w-]{1,80}$/), status: z.enum(["accepted", "tentative", "declined"]) };
export const threadLabelsShape = { add: z.array(z.string().regex(/^label-[\w-]{1,80}$/)).max(50).optional(), remove: z.array(z.string().regex(/^label-[\w-]{1,80}$/)).max(50).optional() };

/** A room the owner creates: where the owner and the chosen agents talk. */
export const roomShape = {
  name: headerSafe.trim().min(1).max(40),
  topic: headerSafe.max(140).optional(),
  agentIds: z.array(z.string().max(80)).max(50),
};

export const roomUpdateShape = {
  name: roomShape.name.optional(),
  topic: roomShape.topic,
  agentIds: roomShape.agentIds.optional(),
};

/** What the owner can set as an agent's look. A photo is set by uploading one, not here. */
export const agentAvatar = z.union([
  z.object({ kind: z.literal("logo"), id: z.literal("claude") }),
  z.object({ kind: z.literal("shape"), shape: z.string().regex(/^[a-z]{2,16}$/), color: z.string().regex(/^#[0-9a-f]{6}$/) }),
  z.object({ kind: z.literal("none") }),
]);
/** An uploaded photo: base64 of an image the app already resized to 256px. PNG, JPEG or WebP only; SVG can carry script. */
export const photoShape = {
  type: z.enum(["image/webp", "image/png", "image/jpeg"]),
  data: z.string().max(700_000),
};

export const agentUpdateShape = {
  // null clears the choice, back to the default for the agent's type.
  avatar: agentAvatar.nullable().optional(),
  name: agentShape.name.optional(),
  description: agentShape.description,
  runtime: agentShape.runtime.optional(),
  rooms: agentShape.rooms.optional(),
  access: access.optional(),
};
