export * from "./types";
export * from "./ports";
export * from "./search-query";
export * from "./policy";
export * from "./pipeline";
export * from "./injection";

/** Fixed clock for fixtures, so every screen renders the same on every machine. */
export const FIXTURE_NOW = "2026-12-16T18:00:00.000Z";
/** The owner's time zone: the one the machine running the server is set to, read when the server starts. */
export const OWNER_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
export * from "./inbound";
export * from "./threading";
export * from "./html-text";
export * from "./outgoing-html";
export * from "./recurrence";
export * from "./timezone";
export * from "./when";
export * from "./filters";
export * from "./auth-results";
export * from "./calendar-reply";
export * from "./brand";
export * from "./ics";
export * from "./invite-mail";
export * from "./invitation";
export * from "./resend-events";
export * from "./phishing";
export * from "./agent-limits";
export * from "./owner";
export * from "./autopilot";
export * from "./quote";
