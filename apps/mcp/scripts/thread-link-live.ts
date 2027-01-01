// Live check of reply threading through the real receiving endpoint: sends one signed reply that points at a Resend
// Message-ID and reports whether it joined the conversation it answers. Run: tsx scripts/thread-link-live.ts "<subject>" <from> <your address>
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { INBOUND_HEADERS, signInbound, signInboundHead } from "@batavia/core";
import { INGEST_PORT } from "../src/ingest";

const [subject, from, to] = process.argv.slice(2);
if (!subject || !from || !to) { console.log("Usage: tsx scripts/thread-link-live.ts \"<original subject>\" <reply from> <your address>"); process.exit(1); }
const secret = execFileSync("security", ["find-generic-password", "-s", "batavia-ingest", "-w"]).toString().trim();
const id = "threadcheck-" + randomUUID().slice(0, 8);
const raw = new TextEncoder().encode([
  "From: <" + from + ">", "To: <" + to + ">", "Subject: Re: " + subject,
  "Message-ID: <" + id + "@example.test>",
  "In-Reply-To: <" + id + "-0000@email.amazonses.com>", "References: <" + id + "-0000@email.amazonses.com>",
  "Date: " + new Date().toUTCString(), "Content-Type: text/plain; charset=utf-8", "",
  "Threading check (" + id + "). Safe to delete.", "",
].join("\r\n"));
const env = { id, from, to, timestamp: Math.floor(Date.now() / 1000) };
const res = await fetch("http://127.0.0.1:" + INGEST_PORT + "/ingest", { method: "POST", body: raw, headers: {
  [INBOUND_HEADERS.id]: env.id, [INBOUND_HEADERS.from]: env.from, [INBOUND_HEADERS.to]: env.to,
  [INBOUND_HEADERS.timestamp]: String(env.timestamp), [INBOUND_HEADERS.signature]: await signInbound(secret, env, raw),
  [INBOUND_HEADERS.length]: String(raw.byteLength), [INBOUND_HEADERS.head]: await signInboundHead(secret, env, raw.byteLength) } });
console.log("ingest: " + res.status + " " + await res.text());
console.log("marker: " + id);
