import { useRef, useState } from "react";
import { AlignLeft, ChevronDown, Clock, MapPin, Trash2, Video, X } from "lucide-react";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Switch } from "@/components/arc/switch/switch";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { GlassDateReel } from "@/components/liquid-glass/glass-date-reel";
import { customOf, describeCustom, presetLabel, presetOf, type CustomRepeat, type RepeatPreset } from "@batavia/core/recurrence";
import { CustomRepeatPanel, dayCode } from "./CustomRepeat";
import { TimeZonePicker } from "./TimeZonePicker";
import { SeriesScopeDialog, type SeriesScope } from "./SeriesScope";
import { GuestsRow, type Guest } from "./Guests";
import { NotificationRows, reminderMinutes, remindersOf, type Reminder } from "./Notifications";
import { convertLocal } from "@batavia/core/timezone";
import { api, type CalendarEvent } from "../lib/api";
import { durationMinutes, TZ } from "../lib/format";
import { changed } from "../lib/live";
import { showToast } from "../lib/toast";
import mail from "./mail.module.css";
import styles from "./calendar.module.css";

const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (d: Date) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const at = (d: Date, minutes: number) => isoDay(d) + "T" + pad(Math.floor(minutes / 60)) + ":" + pad(minutes % 60);
const dayOnly = (v: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(new Date(v.slice(0, 10) + "T12:00:00"));
/** Times as Google Calendar writes them: 11:30am, 12:30pm. */
const gtime = (m: number) => { m = ((m % 1440) + 1440) % 1440; const h = Math.floor(m / 60), mm = m % 60; return (h % 12 || 12) + ":" + pad(mm) + (h < 12 ? "am" : "pm"); };
/** Quick picks for the reel, as in its demo: the next quarter hour an hour from now, tomorrow at 9, next Monday at 9. */
function quickPicks(now = new Date()) {
  const soon = new Date(now.getTime() + 60 * 60_000);
  const q = Math.ceil((soon.getHours() * 60 + soon.getMinutes()) / 15) * 15;
  const inAnHour = q >= 24 * 60 ? at(new Date(soon.getFullYear(), soon.getMonth(), soon.getDate() + 1), 0) : at(soon, q);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (((8 - now.getDay()) % 7) || 7));
  return [
    { label: "In an hour", value: inAnHour, tone: "orange" },
    { label: "Tomorrow, 9:00", value: at(tomorrow, 9 * 60), tone: "ink" },
    { label: "Monday, 9:00", value: at(monday, 9 * 60), tone: "blue" },
  ];
}
const LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240];
/** A new event filled in from somewhere else, such as an email. */
export interface EventDraft { title: string; start: string; allDay: boolean; minutes: number; location?: string; notes?: string }
const lengthLabel = (m: number) => m < 60 ? m + " min" : m === 60 ? "1 hour" : m % 30 ? Math.floor(m / 60) + " h " + (m % 60) + " min" : m / 60 + " hours";

/**
 * A new event, or one you are changing, laid out like Google Calendar's: the title, then one row each for when, the video
 * call, the place and the description. The when row opens the date reel.
 */
export function EventDialog({ event, draft, day, startMinutes, onClose, onSaved }: { event?: CalendarEvent; draft?: EventDraft; day: Date; startMinutes: number; onClose: () => void; onSaved?: () => void }) {
  const [title, setTitle] = useState(event?.title ?? draft?.title ?? "");
  // An occurrence of a series opens on its own date, as in Google Calendar; what a change applies to is asked on Save.
  const [start, setStart] = useState(event ? (event.zonedStart ?? event.start).slice(0, 16) : draft?.start.slice(0, 16) ?? at(day, startMinutes));
  // The zone the times above are in. Changing it keeps the clock times, as Google Calendar does.
  const [zone, setZone] = useState(event?.timeZone || TZ);
  // As in Google Calendar, a new event starts with one reminder 10 minutes before.
  const [reminders, setReminders] = useState<Reminder[]>(() => event ? remindersOf(event) : [{ amount: 10, unit: "minutes" }]);
  const [repeat, setRepeat] = useState<RepeatPreset | "custom">(event ? presetOf(event.recurrenceRules, event.seriesStart ?? event.start) : "none");
  // Custom repeat: the panel's state, from the event's own rule when the panel can show it.
  const [custom, setCustom] = useState<CustomRepeat | undefined>(() => repeat === "custom" ? customOf(event?.recurrenceRules) : undefined);
  // The Custom panel opens when Custom… is picked; a saved custom rule shows as its summary in the menu, as in Google.
  const [customOpen, setCustomOpen] = useState(false);
  const [initialRepeat] = useState(() => JSON.stringify([repeat, custom]));
  // Saving or deleting one occurrence of a series first asks which occurrences it applies to.
  const occurrence = event?.recurrenceRules?.length ? event.recurrenceId : undefined;
  const [asking, setAsking] = useState<"edit" | "delete" | null>(null);
  const [allDay, setAllDay] = useState(event ? !!event.showWithoutTime : !!draft?.allDay);
  const [length, setLength] = useState(event && !event.showWithoutTime ? durationMinutes(event.duration) : draft && !draft.allDay ? draft.minutes : 60);
  const [location, setLocation] = useState(event?.locations ? Object.values(event.locations)[0]?.name ?? "" : draft?.location ?? "");
  const [notes, setNotes] = useState(event?.description ?? draft?.notes ?? "");
  const existingCall = event?.virtualLocations ? Object.values(event.virtualLocations)[0]?.uri : undefined;
  const [video, setVideo] = useState(!!existingCall);
  // Everyone but you; their answers come from their replies.
  const [guests, setGuests] = useState<Guest[]>(() => Object.values(event?.participants ?? {}).filter(p => !p.roles.owner).map(p => ({ email: p.email.toLowerCase(), name: p.name, status: p.participationStatus })));
  const invited = new Set(Object.values(event?.participants ?? {}).map(p => p.email.toLowerCase()));
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  const startMin = Number(start.slice(11, 13)) * 60 + Number(start.slice(14, 16));
  const endMin = startMin + length;
  // An end past midnight names its day, so 12:45am is not read as the same night.
  const endDay = endMin >= 1440 ? " " + new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(new Date(new Date(start.slice(0, 10) + "T12:00:00").getTime() + Math.floor(endMin / 1440) * 864e5)) : "";

  // In another zone, the same start and end on your own clock, as Google shows under the time.
  const yourTime = (() => {
    if (zone === TZ) return "";
    const s = convertLocal(start, zone, TZ), e = convertLocal(start.slice(0, 11) + pad(Math.floor(endMin / 60) % 24) + ":" + pad(endMin % 60), zone, TZ);
    const sm = Number(s.slice(11, 13)) * 60 + Number(s.slice(14, 16)), em = Number(e.slice(11, 13)) * 60 + Number(e.slice(14, 16));
    const sameDay = s.slice(0, 10) === start.slice(0, 10);
    return gtime(sm) + " – " + gtime(em) + " your time" + (sameDay ? "" : ", " + new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" }).format(new Date(s.slice(0, 10) + "T12:00:00")));
  })();

  const save = async (scope?: SeriesScope) => {
    if (!title.trim()) { setError("Add a title."); titleRef.current?.focus(); return; }
    if (occurrence && !scope) { setAsking("edit"); return; }
    setAsking(null); setBusy(true); setError(null);
    try {
      await api.post(event ? "/events/" + event.id : "/events", { title: title.trim(), start: start + ":00", durationMinutes: length, allDay, video, repeat: repeat === "custom" ? undefined : repeat, customRepeat: repeat === "custom" ? custom : undefined, timeZone: zone, notify: allDay ? [] : reminders.map(reminderMinutes), location: location.trim() || undefined, description: notes.trim() || undefined, guests: guests.map(g => g.email), ...(occurrence ? { scope, occurrence } : {}) });
      changed();
      onSaved?.();
      const newGuests = guests.filter(g => !invited.has(g.email)).length;
      showToast({ title: event ? "Event updated" : "Event added", description: newGuests ? "Invitation sent to " + newGuests + (newGuests === 1 ? " guest" : " guests") + "." : title.trim() });
      onClose();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };

  const remove = async (scope?: SeriesScope) => {
    if (!event) return;
    if (occurrence && !scope) { setAsking("delete"); return; }
    setAsking(null); setBusy(true);
    try { await api.post("/events/" + event.id + "/delete", occurrence ? { scope, occurrence } : {}); changed(); showToast({ title: "Event deleted", description: event.title }); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent title={event ? "Edit event" : "New event"} className={customOpen && repeat === "custom" ? styles.eventDialog + " " + styles.eventDialogWide : styles.eventDialog}>
        <form className={styles.eventForm} onSubmit={e => { e.preventDefault(); void save(); }}>
          <input ref={titleRef} className={styles.eventName} value={title} onChange={e => setTitle(e.target.value)} placeholder="Add title" aria-label="Title" autoFocus maxLength={200} />

          <div className={styles.eventRow} data-top>
            <Clock size={18} strokeWidth={1.75} aria-hidden="true" />
            <div className={styles.whenBlock}>
              <button type="button" className={styles.whenLine} aria-expanded={picking} onClick={() => setPicking(p => !p)}>
                <span>{dayOnly(start)}</span>
                {!allDay && <span className={styles.whenTime}>{gtime(startMin)} – {gtime(endMin)}{endDay}</span>}
                {!allDay && zone !== TZ && <span className={styles.yourTime}>{yourTime}</span>}
                <ChevronDown size={16} strokeWidth={1.75} className={styles.whenChevron} aria-hidden="true" />
              </button>
              <div className={styles.whenMeta}>
                {!allDay && <TimeZonePicker value={zone} onChange={setZone} />}
                <Switch label="All day" checked={allDay} onCheckedChange={setAllDay} />
                {!allDay && (
                  <div className={styles.eventLength}>
                    <DropdownMenu align="start" label={lengthLabel(length)} items={LENGTHS.map(m => ({ label: lengthLabel(m), onSelect: () => setLength(m) }))} />
                  </div>
                )}
                <div className={styles.eventLength}>
                  <DropdownMenu align="start" label={repeat === "custom" && custom ? describeCustom(custom, start) : presetLabel(repeat, start)}
                    items={[
                      ...(["none", "daily", "weekly", "monthly", "yearly", "weekdays"] as const).map(p => ({ label: presetLabel(p, start), onSelect: () => setRepeat(p) })),
                      { label: "Custom…", separatorBefore: true, onSelect: () => { setRepeat("custom"); setCustomOpen(true); setCustom(c => c ?? { frequency: "weekly", interval: 1, days: [dayCode(start)] }); } },
                    ]} />
                </div>
              </div>
              {customOpen && repeat === "custom" && custom && <CustomRepeatPanel value={custom} start={start} onChange={setCustom} />}
              {picking && (
                <div className={styles.whenPicker}>
                  {allDay
                    ? <GlassDateReel key="date" mode="date" aria-label="Day" value={start.slice(0, 10)} onValueChange={v => { if (v) setStart(v.slice(0, 10) + start.slice(10)); }} locale="en-US" intro={false} />
                    : <GlassDateReel key="datetime" aria-label="Starts" value={start} onValueChange={v => { if (v) setStart(v.slice(0, 16)); }} minuteStep={15} hourCycle={12} locale="en-US" intro={false} />}
                  {!allDay && (
                    <div className={styles.quickPicks}>
                      {quickPicks().map(p => (
                        <GlassButton key={p.label} size="sm" material="tinted" className={styles.quickPick} data-tone={p.tone} onClick={() => setStart(p.value)}>{p.label}</GlassButton>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className={styles.eventRow}>
            <Video size={18} strokeWidth={1.75} aria-hidden="true" />
            {!video ? <button type="button" className={styles.rowAction} onClick={() => setVideo(true)}>Add Jitsi video call</button> : (
              <div className={styles.callLine}>
                {existingCall
                  ? <a className={styles.callLink} href={existingCall} target="_blank" rel="noreferrer">Join with Jitsi<span>{existingCall.replace("https://", "")}</span></a>
                  : <span className={styles.callLink}>Jitsi video call<span>The link is made when you save</span></span>}
                <button type="button" className={styles.callRemove} aria-label="Remove video call" onClick={() => setVideo(false)}><X size={16} strokeWidth={1.75} /></button>
              </div>
            )}
          </div>

          <GuestsRow value={guests} organizer={{ name: "You", email: "" }} onChange={setGuests} />

          {!allDay && <NotificationRows value={reminders} onChange={setReminders} />}

          <label className={styles.eventRow}>
            <MapPin size={18} strokeWidth={1.75} aria-hidden="true" />
            <input className={styles.eventField} value={location} onChange={e => setLocation(e.target.value)} placeholder="Add location" aria-label="Location" maxLength={300} />
          </label>
          <label className={styles.eventRow} data-top>
            <AlignLeft size={18} strokeWidth={1.75} aria-hidden="true" />
            <textarea className={styles.eventField} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Add description" aria-label="Description" rows={2} maxLength={5000} />
          </label>

          {error && <p className={styles.eventError} role="alert">{error}</p>}
          <div className={mail.signatureActions}>
            {event && <button type="button" className={styles.dialogDelete} onClick={() => void remove()} disabled={busy}><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />Delete</button>}
            <button type="button" className={mail.quietButton} onClick={onClose}>Cancel</button>
            <button type="submit" className={mail.solidButton} disabled={busy}>{busy ? "Saving" : "Save"}</button>
          </div>
        </form>
      </DialogContent>
      {asking && <SeriesScopeDialog action={asking} ruleChanged={asking === "edit" && JSON.stringify([repeat, custom]) !== initialRepeat}
        onCancel={() => setAsking(null)} onChoose={scope => void (asking === "edit" ? save(scope) : remove(scope))} />}
    </Dialog>
  );
}
