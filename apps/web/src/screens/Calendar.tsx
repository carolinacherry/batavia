import { useEffect, useMemo, useRef, useState } from "react";
import { oneOf, usePersistentState } from "../lib/persist";
import { ChevronLeft, ChevronRight, MapPin, Plus, Video } from "lucide-react";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Calendar } from "@/components/arc/calendar/calendar";
import { Drawer, DrawerContent } from "@/components/arc/drawer/drawer";
import { ScrollArea } from "@/components/arc/scroll-area/scroll-area";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import type { Bootstrap, CalendarEvent, ProposalWithSummary } from "../lib/api";
import { useData } from "../lib/live";
import { EventDialog } from "./EventDialog";
import { durationMinutes, eventWhen, hhmm, localMinutes, nowInZone } from "../lib/format";
import { useMedia } from "../lib/route";
import { describeShort } from "./shared";
import styles from "./calendar.module.css";
import { CopyAddress } from "./CopyAddress";
import { ProposalDecision } from "./Decision";

const START_H = 0, END_H = 24, HOUR = 56;
/** Where the day opens, as in Google Calendar: just before 8 AM, with earlier and later hours a scroll away. */
const OPEN_AT_H = 7.5;
/** Times as Google Calendar writes them: 10am, 10:30am; a range drops the first am/pm when both match. */
const gtime = (m: number) => { m = ((m % 1440) + 1440) % 1440; const h = Math.floor(m / 60), mm = m % 60; return (h % 12 || 12) + (mm ? ":" + String(mm).padStart(2, "0") : "") + (h < 12 ? "am" : "pm"); };
const grange = (s: number, e: number) => { const a = gtime(s), b = gtime(e); return (a.slice(-2) === b.slice(-2) ? a.slice(0, -2) : a) + " – " + b; };
const iso = (d: Date) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
const mondayOf = (d: Date) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

type Block = { id: string; title: string; start: string; minutes: number; video: boolean; where?: string; pending?: ProposalWithSummary; event?: CalendarEvent };

export function CalendarScreen({ boot, mobile }: { boot: Bootstrap | null; mobile: boolean }) {
  const today = nowInZone();
  // The day you are looking at survives a reload of this tab; a new tab opens on today.
  const [day, setDay] = usePersistentState("session", "calendar.day", today.date, v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v));
  const selected = useMemo(() => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))), [day]);
  const setSelected = (d: Date) => setDay(iso(d));
  // The month calendar follows the selected day when the week or day arrows move it into another month; its own arrows
  // still browse other months.
  const [miniMonth, setMiniMonth] = useState(selected);
  const [miniFor, setMiniFor] = useState(day);
  if (miniFor !== day) { setMiniFor(day); setMiniMonth(selected); }
  const monday = mondayOf(selected);
  const narrow = useMedia("(max-width: 760px)");
  const wide = useMedia("(min-width: 600px)");
  const [phoneView, setPhoneView] = usePersistentState("local", "calendar.phoneView", "day", oneOf("day", "three"));
  const span = !narrow ? 7 : phoneView === "three" && wide ? 3 : 1;
  const compact = narrow;
  const first = span === 7 ? monday : span === 3 ? addDays(selected, -1) : selected;
  const days = Array.from({ length: span }, (_, i) => addDays(first, i));
  const from = iso(first) + "T00:00:00", to = iso(addDays(first, span)) + "T00:00:00";
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const step = (dir: number) => setSelected(addDays(selected, dir * span));
  const dayName = (d: Date, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", opts).format(d);
  const events = useData<CalendarEvent[]>("/events?from=" + from + "&to=" + to, { keepPrevious: true });
  const proposals = useData<ProposalWithSummary[]>("/proposals?status=pending");
  const [open, setOpen] = useState<Block | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => { if (viewport.current) viewport.current.scrollTop = OPEN_AT_H * HOUR; }, []);
  const [editing, setEditing] = useState<CalendarEvent | null>(null);
  // The new-event dialog, opened at a day and minute of the day.
  const [creating, setCreating] = useState<{ day: Date; minutes: number; length?: number } | null>(null);
  // Drawing a new event, as in Google Calendar: press on an empty slot and drag; it snaps to 15 minutes and the dialog
  // opens with that time on release. The block stays drawn while the dialog is open.
  const [draft, setDraft] = useState<{ key: string; day: Date; anchor: number; start: number; end: number; moved: boolean } | null>(null);
  const snap = (el: HTMLElement, clientY: number) => Math.min(24 * 60 - 15, Math.max(0, START_H * 60 + Math.floor((clientY - el.getBoundingClientRect().top) / HOUR * 4) * 15));
  const newAtNextHour = () => setCreating({ day: selected, minutes: Math.min(Math.max(START_H, Math.floor(today.minutes / 60) + 1), 23) * 60 });
  const agentName = (id: string) => boot?.agents.find(a => a.id === id)?.name ?? id;

  const pendingEvents = (proposals.data ?? []).filter(p => p.intent.type === "event");
  // Answers to other people's invitations wait too; they open in Approvals, where the answer is shown.
  const pendingAnswers = (proposals.data ?? []).filter(p => p.intent.type === "rsvp");
  // The side list shows the soonest few; the rest open in place, so a long list never pushes the month away.
  const SHOWN = 4;
  const [showAll, setShowAll] = useState(false);
  const pendingSoonest = useMemo(() => [...pendingEvents].sort((a, b) => (a.intent.type === "event" ? a.intent.start : "").localeCompare(b.intent.type === "event" ? b.intent.start : "")), [pendingEvents]);
  const pendingShown = showAll ? pendingSoonest : pendingSoonest.slice(0, SHOWN);
  // "Tue, Dec 22 · 2:00 – 2:30 PM": one short line under the title; the full sentence stays in the review.
  const shortWhen = (start: string, minutes: number) => {
    const s = new Date(start), e = new Date(s.getTime() + minutes * 60_000);
    const t = (d: Date, ampm: boolean) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(ampm ? "" : /\s?[AP]M$/, "");
    const sameHalf = (s.getHours() < 12) === (e.getHours() < 12);
    return s.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) + " · " + t(s, !sameHalf) + " – " + t(e, true);
  };
  const blocks = useMemo(() => {
    const list: Block[] = (events.data ?? []).filter(e => !e.showWithoutTime).map(e => ({ id: e.id, title: e.title, start: e.start, minutes: durationMinutes(e.duration), video: !!e.virtualLocations, where: e.locations ? Object.values(e.locations)[0]?.name : undefined, event: e }));
    for (const p of pendingEvents) if (p.intent.type === "event" && p.intent.start >= from && p.intent.start < to)
      list.push({ id: p.id, title: p.intent.title, start: p.intent.start, minutes: p.intent.durationMinutes, video: p.intent.addVideoLink, pending: p });
    return list;
  }, [events.data, pendingEvents, from, to]);

  const allDay = (events.data ?? []).filter(e => e.showWithoutTime);
  const range = span === 1
    ? dayName(selected, { weekday: "long", month: "long", day: "numeric" })
    : dayName(first, { month: "long", day: "numeric" }) + " to " + dayName(addDays(first, span - 1), { month: "long", day: "numeric", year: "numeric" });

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.heading}>
          <h1 className={styles.title}>Calendar</h1>
          <p className={styles.range}>{range}</p>
        </div>
        <div className={styles.tools}>
          <button type="button" className={styles.newEvent} onClick={newAtNextHour}><Plus size={16} strokeWidth={1.75} aria-hidden="true" />New event</button>
          <Button variant="secondary" size="sm" onClick={() => setSelected(new Date(Number(today.date.slice(0, 4)), Number(today.date.slice(5, 7)) - 1, Number(today.date.slice(8, 10))))}>Today</Button>
          <Button variant="ghost" size="sm" aria-label={span === 7 ? "Previous week" : span === 3 ? "Previous 3 days" : "Previous day"} onClick={() => step(-1)}><ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" /></Button>
          <Button variant="ghost" size="sm" aria-label={span === 7 ? "Next week" : span === 3 ? "Next 3 days" : "Next day"} onClick={() => step(1)}><ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" /></Button>
        </div>
      </header>
      {compact && (
        <div className={styles.phoneBar}>
          <div className={styles.strip} role="group" aria-label="Days this week">
            {weekDays.map(d => (
              <button key={iso(d)} type="button" className={styles.stripDay} aria-pressed={iso(d) === iso(selected)} data-today={iso(d) === today.date || undefined}
                aria-label={dayName(d, { weekday: "long", month: "long", day: "numeric" })} onClick={() => setSelected(d)}>
                <span className={styles.stripDow}>{dayName(d, { weekday: "narrow" })}</span>
                <span className={styles.stripDom}>{d.getDate()}</span>
              </button>
            ))}
          </div>
          {wide && <SegmentedControl label="Days shown" variant="tabs" value={phoneView} onValueChange={setPhoneView} options={[{ value: "day", label: "Day" }, { value: "three", label: "3 days" }]} />}
        </div>
      )}
      <div className={styles.layout}>
        {!mobile && (
          <aside className={styles.side} aria-label="Month and pending invites">
            <Calendar value={selected} onChange={setSelected} month={miniMonth} onMonthChange={setMiniMonth} locale="en-US" />
            <section className={styles.sideSection} aria-labelledby="cal-pending">
              {/* Meetings an agent proposed, not on the calendar until approved. One quiet row each; the row opens the review. */}
              <h2 id="cal-pending" className={styles.sideHeading}>Proposed by agents{pendingEvents.length + pendingAnswers.length > 0 && <span className={styles.count}>{pendingEvents.length + pendingAnswers.length}</span>}</h2>
              {pendingEvents.length + pendingAnswers.length === 0 ? <p className={styles.muted}>Nothing waiting.</p> : (
                <ul className={styles.pendingList}>
                  {pendingAnswers.map(p => (
                    <li key={p.id}>
                      <a className={styles.pendingRow} href={"#/approvals/" + p.id}>
                        <span className={styles.pendingTitle}>{describeShort(p.intent)}</span>
                        <span className={styles.pendingMeta}>{agentName(p.agentId)}</span>
                      </a>
                    </li>
                  ))}
                  {pendingShown.map(p => p.intent.type === "event" && (
                    <li key={p.id}>
                      <button type="button" className={styles.pendingRow} title={eventWhen(p.intent.start, p.intent.durationMinutes)}
                        onClick={() => p.intent.type === "event" && setOpen({ id: p.id, title: p.intent.title, start: p.intent.start, minutes: p.intent.durationMinutes, video: p.intent.addVideoLink, pending: p })}>
                        <span className={styles.pendingTitle}>{p.intent.title}</span>
                        <span className={styles.pendingMeta}>{shortWhen(p.intent.start, p.intent.durationMinutes)} · {agentName(p.agentId)}</span>
                      </button>
                    </li>
                  ))}
                  {pendingSoonest.length > SHOWN && (
                    <li><button type="button" className={styles.pendingMore} onClick={() => setShowAll(v => !v)}>{showAll ? "Show fewer" : "Show " + (pendingSoonest.length - SHOWN) + " more"}</button></li>
                  )}
                </ul>
              )}
            </section>
          </aside>
        )}
        <ScrollArea viewportRef={viewport} className={styles.gridScroll} orientation="both" label={span === 7 ? "Week" : span === 3 ? "3 days" : "Day"}>
          <div className={styles.grid} data-span={span} data-all-day={allDay.length > 0 || undefined} style={{ ["--hour" as string]: HOUR + "px", ["--days" as string]: span }}>
            <div className={styles.corner} />
            {days.map(d => {
              const isToday = iso(d) === today.date;
              return (
                <div key={iso(d)} className={styles.dayHead} data-today={isToday || undefined} hidden={span === 1}>
                  <span className={styles.dow}>{new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(d)}</span>
                  <span className={styles.dom}>{d.getDate()}</span>
                </div>
              );
            })}
            {allDay.length > 0 && <div className={styles.allDayLabel}>All day</div>}
            {allDay.length > 0 && days.map(d => (
              <div key={"all-" + iso(d)} className={styles.allDayCell}>
                {allDay.filter(e => e.start.slice(0, 10) === iso(d)).map(e => (
                  <button key={e.id + e.start} type="button" className={styles.allDayEvent} aria-label={e.title + ", all day"}
                    onClick={() => setEditing(e)}>{e.title}</button>
                ))}
              </div>
            ))}
            <div className={styles.gutter}>
              {Array.from({ length: END_H - START_H }, (_, i) => <span key={i} className={styles.hourLabel} style={{ top: i * HOUR }}>{hhmm((START_H + i) * 60)}</span>)}
            </div>
            {days.map(d => {
              const key = iso(d);
              const dayBlocks = blocks.filter(b => b.start.slice(0, 10) === key);
              return (
                <div key={key} className={styles.dayCol}
                  onPointerDown={e => {
                    // Mouse and pen draw; a finger scrolls, and a tap still lands as a click below.
                    if (e.target !== e.currentTarget || e.button !== 0 || e.pointerType === "touch") return;
                    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the drag still works inside the column */ }
                    const m = snap(e.currentTarget, e.clientY);
                    setDraft({ key, day: d, anchor: m, start: m, end: m + 15, moved: false });
                  }}
                  onPointerMove={e => {
                    if (!draft || draft.key !== key || creating) return;
                    const m = snap(e.currentTarget, e.clientY);
                    setDraft({ ...draft, start: Math.min(draft.anchor, m), end: Math.max(draft.anchor, m) + 15, moved: draft.moved || m !== draft.anchor });
                  }}
                  onPointerUp={() => {
                    if (!draft || draft.key !== key || creating) return;
                    // A drag opens with what was drawn; a click opens an hour from the half hour it landed on.
                    if (draft.moved) setCreating({ day: d, minutes: draft.start, length: draft.end - draft.start });
                    else { const at = Math.floor(draft.anchor / 30) * 30; setDraft({ ...draft, start: at, end: at + 60 }); setCreating({ day: d, minutes: at }); }
                  }}
                  onPointerCancel={() => setDraft(null)}
                  onClick={e => {
                    if (e.target !== e.currentTarget || draft) return;
                    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                    setCreating({ day: d, minutes: START_H * 60 + Math.max(0, Math.floor(y / HOUR * 2)) * 30 });
                  }} aria-label={new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(d)} role="group">
                  {Array.from({ length: END_H - START_H }, (_, i) => <span key={i} className={styles.hourLine} style={{ top: i * HOUR }} />)}
                  {draft?.key === key && (
                    <div className={styles.drawn} style={{ top: (draft.start - START_H * 60) / 60 * HOUR, height: Math.max(14, (draft.end - draft.start) / 60 * HOUR - 2) }} aria-hidden="true">
                      <span>(No title)</span><span>{grange(draft.start, draft.end)}</span>
                    </div>
                  )}
                  {key === today.date && today.minutes >= START_H * 60 && today.minutes <= END_H * 60 && <span className={styles.now} style={{ top: (today.minutes - START_H * 60) / 60 * HOUR }} aria-hidden="true" />}
                  {dayBlocks.map(b => {
                    const top = (localMinutes(b.start) - START_H * 60) / 60 * HOUR;
                    const height = Math.max(22, b.minutes / 60 * HOUR - 2);
                    // Two rows (title plus time) need about 46px inside the block; anything shorter shows the title alone so no line is cut in half.
                    const compact = height < 46;
                    // Events already over fade, as in Google Calendar.
                    const past = b.start.slice(0, 10) < today.date || (b.start.slice(0, 10) === today.date && localMinutes(b.start) + b.minutes <= today.minutes);
                    return (
                      <button key={b.id + b.start} type="button" aria-label={b.title + ", " + eventWhen(b.start, b.minutes) + (b.pending ? ", waiting for your approval" : "")} title={b.title + ", " + grange(localMinutes(b.start), localMinutes(b.start) + b.minutes)} className={styles.event} data-past={past || undefined} data-pending={b.pending ? "" : undefined} data-short={compact || undefined}
                        style={{ top, height }} onClick={() => b.event ? setEditing(b.event) : setOpen(b)}>
                        <span className={styles.eventTitle}>{compact ? b.title + ", " + gtime(localMinutes(b.start)) : b.title}</span>
                        {!compact && <span className={styles.eventTime}><span className={styles.timeFull}>{grange(localMinutes(b.start), localMinutes(b.start) + b.minutes)}</span><span className={styles.timeStart}>{gtime(localMinutes(b.start))}</span>{b.video && <Video size={12} strokeWidth={1.75} aria-label="Video call" />}</span>}
                        {b.pending && !compact && height >= 68 && <Badge size="sm" tone="info">Waiting</Badge>}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </ScrollArea>
      </div>
      {creating && <EventDialog day={creating.day} startMinutes={creating.minutes}
        draft={creating.length ? { title: "", start: iso(creating.day) + "T" + String(Math.floor(creating.minutes / 60)).padStart(2, "0") + ":" + String(creating.minutes % 60).padStart(2, "0"), allDay: false, minutes: creating.length } : undefined}
        onClose={() => { setCreating(null); setDraft(null); }} />}
      {editing && <EventDialog event={editing} day={selected} startMinutes={0} onClose={() => setEditing(null)} />}
      <Drawer open={!!open} onOpenChange={o => { if (!o) setOpen(null); }}>
        {open && (
          <DrawerContent side="right" title={open.title} description={open.event?.showWithoutTime ? dayName(new Date(Number(open.start.slice(0, 4)), Number(open.start.slice(5, 7)) - 1, Number(open.start.slice(8, 10))), { weekday: "long", month: "long", day: "numeric" }) + ", all day" : eventWhen(open.start, open.minutes)}>
            <div className={styles.detail}>
              {open.pending && <p className={styles.muted}>Proposed by {agentName(open.pending.agentId)}. Not on your calendar until you approve it.</p>}
              {open.where && <p className={styles.detailRow}><MapPin size={16} strokeWidth={1.75} aria-hidden="true" />{open.where}</p>}
              {open.event?.virtualLocations && Object.values(open.event.virtualLocations).map(v => (
                <a key={v.uri} className={styles.detailRow} href={v.uri} target="_blank" rel="noreferrer"><Video size={16} strokeWidth={1.75} aria-hidden="true" />{v.uri.replace("https://", "")}</a>
              ))}
              {open.pending?.intent.type === "event" && open.pending.intent.addVideoLink && <p className={styles.detailRow}><Video size={16} strokeWidth={1.75} aria-hidden="true" />A Jitsi link is added when you approve.</p>}
              <h3 className={styles.sideHeading}>People</h3>
              <ul className={styles.people}>
                {(open.event ? Object.values(open.event.participants) : open.pending?.intent.type === "event" ? open.pending.intent.attendees.map(a => ({ ...a, roles: { attendee: true } as Partial<Record<"owner" | "attendee", true>> })) : []).map(p => (
                  <li key={p.email} className={styles.person}><span>{p.name ?? p.email}</span>{"roles" in p && p.roles.owner ? <span className={styles.muted}>Organizer</span> : <CopyAddress email={p.email} className={styles.muted} />}</li>
                ))}
              </ul>
              {open.pending && <ProposalDecision key={open.pending.id} p={open.pending} agent={agentName(open.pending.agentId)} onDone={() => setOpen(null)} fullHref={"#/approvals/" + open.pending.id} />}
            </div>
          </DrawerContent>
        )}
      </Drawer>
    </div>
  );
}
