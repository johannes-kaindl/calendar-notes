// vendored from code-kit@0.149.2, src/ts/pure/ical-write.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Changing and creating iCalendar data: VEVENT and VTODO mutations, new resources, and the iTIP `METHOD` line.
 *
 *  `createIcalWriter(ICAL, { prodId })` returns the writers; the library is injected (see `ical-lib`). A mutation keeps what it
 *  does not touch (unknown properties, VTIMEZONE, VALARM), down to the spelling of the line (`kept-spelling`). Values are checked before they are written: a control character in an
 *  address, URL, parameter or time zone is refused (it would add lines to the calendar object). A time without `tzid` keeps the
 *  `TZID` the property has (`tzid: ""` writes a floating time). Moving a series moves its exceptions (`EXDATE`, `RDATE`,
 *  `RECURRENCE-ID`, `UNTIL`) by the same wall-clock difference; an override keeps its own start.
 *
 *  Origin: obsidian-kit `apps/calendar-notes/core/ical/mutate.ts` and `commands/imip.ts` (`insertMethod`) (Welle 48). Pure, no I/O. */
import type { Attendee } from "./ical";
import {
  addChild, addProperty, addValue, finiteOr, IcalError, lineValue, newComponent, newProperty, parseRoot, removeOne,
  readable, setTextValue, textValue, type IcalComponent, type IcalLib, type IcalProperty, type IcalRecur, type IcalTime,
} from "./ical-lib";
import { keepSpelling } from "./kept-spelling";
import { detectEol } from "./text-window";

export type VtodoStatus = "NEEDS-ACTION" | "IN-PROCESS" | "COMPLETED" | "CANCELLED";

export type EventMutation =
  | { kind: "times"; start: string; end?: string; allDay?: boolean; tzid?: string }
  | { kind: "summary"; summary: string }
  | { kind: "location"; location: string | null }
  | { kind: "description"; description: string | null }
  | { kind: "url"; url: string | null }
  | { kind: "addAttendee"; attendee: Attendee }
  | { kind: "removeAttendee"; email: string }
  | { kind: "partstat"; email: string; partstat: "ACCEPTED" | "DECLINED" | "TENTATIVE" };

export type TodoMutation =
  | { kind: "summary"; summary: string }
  | { kind: "description"; description: string | null }
  | { kind: "due"; due: string | null; allDay?: boolean; tzid?: string }
  | { kind: "start"; start: string | null; allDay?: boolean; tzid?: string }
  | { kind: "status"; status: VtodoStatus }
  | { kind: "priority"; priority: number | null }
  | { kind: "categories"; categories: string[] };

export interface NewTodo {
  uid: string; summary: string; due?: string; start?: string; allDay?: boolean; tzid?: string;
  description?: string; status?: VtodoStatus; priority?: number; categories?: string[];
}

export interface NewEvent {
  uid: string; summary: string; start: string; end?: string; allDay?: boolean; tzid?: string;
  location?: string; description?: string; url?: string;
  /** Alarm triggers as RFC 5545 durations (`-PT15M`); each becomes a VALARM with `ACTION:DISPLAY`. */
  alarms?: string[];
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** `YYYY-MM-DD`, optionally a time after `T` or a space, seconds and fraction optional, `Z` optional. No offset. */
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z)?)?$/;

const DAY_MS = 86_400_000;
/** Rule parts that fix the day of an instance: a series with one of them stays on its days when `DTSTART` moves to another. */
const DAY_PARTS = ["BYDAY", "BYMONTHDAY", "BYYEARDAY", "BYWEEKNO"];

/** How a time is written: as a day, in UTC, in a named zone, or floating. */
interface TimeForm { date: boolean; utc: boolean; tzid: string | undefined }

function wallMs(t: IcalTime): number {
  const d = new Date(Date.UTC(2000, t.month - 1, t.day, t.isDate ? 0 : t.hour, t.isDate ? 0 : t.minute, t.isDate ? 0 : t.second));
  d.setUTCFullYear(t.year);
  return d.getTime();
}

const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);

function tzidOf(p: IcalProperty | null): string | undefined {
  const v = p?.getParameter("tzid");
  return typeof v === "string" ? v : undefined;
}

/** Sets `METHOD:<method>` in a VCALENDAR: replaces an existing line, else adds one behind `PRODID`. Only the calendar's own lines
 *  in front of the first component count. */
export function insertMethod(ics: string, method: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(method)) throw new IcalError("invalidValue", "Not an iTIP method", ["method"]);
  const eol = detectEol(ics);
  const lines = ics.split(/\r\n|\n/);
  const component = lines.findIndex((l) => /^BEGIN:(?!VCALENDAR\s*$)/i.test(l));
  const head = component === -1 ? lines : lines.slice(0, component);
  /** The line behind the property that starts at `at`, continuation lines included. */
  const behind = (at: number): number => {
    let next = at + 1;
    while (/^[ \t]/.test(lines[next] ?? "")) next++;
    return next;
  };
  const at = head.findIndex((l) => /^METHOD[;:]/i.test(l));
  if (at !== -1) {
    lines.splice(at, behind(at) - at, `METHOD:${method}`);
    return lines.join(eol);
  }
  const prodid = head.findIndex((l) => /^PRODID[;:]/i.test(l));
  if (prodid === -1) throw new IcalError("notVcalendar", "VCALENDAR without a PRODID line");
  lines.splice(behind(prodid), 0, `METHOD:${method}`);
  return lines.join(eol);
}

export function createIcalWriter(lib: IcalLib, options: { prodId: string }) {
  /** A day or time that does not exist is refused (`ical.js` would roll it over to another date), as are a year before 1000 and
   *  a leap second (neither comes back as written). */
  function isoToTime(iso: string, allDay: boolean | undefined, tzid: string | undefined): IcalTime {
    const m = DATE_TIME.exec(iso);
    const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = (m?.slice(1, 7) ?? []).map((v) => Number(v ?? 0));
    const check = new Date(Date.UTC(2000, month - 1, day));
    check.setUTCFullYear(year);
    if (!m || year < 1000 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) {
      throw new IcalError("invalidIsoDate", `Invalid ISO date: ${iso}`, [iso]);
    }
    if (allDay || DATE_ONLY.test(iso)) return lib.Time.fromData({ year, month, day, isDate: true });
    const data = { year, month, day, hour, minute, second, isDate: false };
    if (m[7]) return lib.Time.fromData(data, lib.Timezone.utcTimezone as never);
    const t = lib.Time.fromData(data);
    if (tzid) t.zone = new lib.Timezone({ tzid });
    return t;
  }

  function setTime(c: IcalComponent, name: "dtstart" | "dtend" | "due", iso: string, allDay: boolean | undefined, tzid: string | undefined): void {
    c.removeAllProperties(name);
    const t = isoToTime(iso, allDay, tzid);
    const p = newProperty(lib, name, c);
    p.setValue(t);
    // A date writes its own `VALUE=DATE`.
    if (!t.isDate && tzid && !iso.endsWith("Z")) p.setParameter("tzid", lineValue(tzid, "tzid"));
    addProperty(c, p);
  }

  const utc = (now: Date): IcalTime => lib.Time.fromJSDate(now, true);

  function formOf(t: IcalTime, tzid: string | undefined): TimeForm {
    if (t.isDate) return { date: true, utc: false, tzid: undefined };
    const isUtc = t.zone === lib.Timezone.utcTimezone || (t.zone as { tzid?: string } | undefined)?.tzid === "UTC";
    return { date: false, utc: isUtc, tzid: isUtc ? undefined : tzid };
  }

  const sameForm = (a: TimeForm, b: TimeForm): boolean => a.date === b.date && a.utc === b.utc && a.tzid === b.tzid;

  function timeAt(ms: number, form: TimeForm): IcalTime {
    const d = new Date(ms);
    const data = {
      year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
      hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), isDate: form.date,
    };
    if (form.date) return lib.Time.fromData({ year: data.year, month: data.month, day: data.day, isDate: true });
    if (form.utc) return lib.Time.fromData(data, lib.Timezone.utcTimezone as never);
    const t = lib.Time.fromData(data);
    if (form.tzid) t.zone = new lib.Timezone({ tzid: form.tzid });
    return t;
  }

  /** `DTSTART` of the series went from `from` to `to`: everything that names an instance of it goes along. */
  function moveExceptions(root: IcalComponent, series: IcalComponent, from: IcalTime, fromTzid: string | undefined): void {
    const startProp = series.getFirstProperty("dtstart");
    if (!startProp) return;
    const to = startProp.getFirstValue() as IcalTime;
    const before = formOf(from, fromTzid);
    const after = formOf(to, tzidOf(startProp));
    const delta = wallMs(to) - wallMs(from);
    if (delta === 0 && sameForm(before, after)) return;
    const days = dayOf(wallMs(to)) - dayOf(wallMs(from));
    const ruleProp = series.getFirstProperty("rrule");
    const rule = ruleProp?.getFirstValue() as IcalRecur | undefined;
    const ruleDelta = rule && DAY_PARTS.some((part) => rule.parts[part] !== undefined) ? delta - days * DAY_MS : delta;

    /** A day only moves by whole days: by those of the start, or not at all when the rule fixes the day. */
    const dayShift = (by: number): number => (by === delta ? days * DAY_MS : 0);

    /** A value written like the old start takes the new form; any other keeps its own. */
    function moved(t: IcalTime, tzid: string | undefined, by: number, keepForm = false): IcalTime {
      const own = formOf(t, tzid);
      const form = !keepForm && sameForm(own, before) ? after : own;
      const at = wallMs(t);
      return timeAt(own.date && form.date ? at + dayShift(by) : at + by, form);
    }

    function move(p: IcalProperty, by: number, multi: boolean): void {
      const tzid = tzidOf(p);
      let zone: string | undefined = tzid;
      const values = p.getValues().map((v) => {
        const period = v as { start?: IcalTime; end?: IcalTime | null };
        if (period.start) {
          period.start = moved(period.start, tzid, by, true);
          if (period.end) period.end = moved(period.end, tzid, by, true);
          return period;
        }
        const t = v as IcalTime;
        if (sameForm(formOf(t, tzid), before)) zone = after.tzid;
        return moved(t, tzid, by);
      });
      if (multi) p.setValues(values);
      else p.setValue(values[0]);
      if (zone && !(values[0] as IcalTime).isDate) p.setParameter("tzid", lineValue(zone, "tzid"));
      else p.removeParameter("tzid");
    }

    for (const p of series.getAllProperties("exdate")) move(p, ruleDelta, true);
    for (const p of series.getAllProperties("rdate")) move(p, delta, true);
    const uid = String(series.getFirstPropertyValue("uid"));
    for (const other of root.getAllSubcomponents("vevent")) {
      const rid = other.getFirstProperty("recurrence-id");
      if (rid && String(other.getFirstPropertyValue("uid")) === uid) move(rid, ruleDelta, false);
    }
    if (ruleProp && rule?.until) {
      const until = formOf(rule.until, undefined);
      let at = wallMs(rule.until) + (until.date && after.date ? dayShift(ruleDelta) : ruleDelta);
      let form = until;
      if (before.date !== after.date || before.tzid !== after.tzid || before.utc !== after.utc) {
        // Without zone data the exact UTC instant is unknown; the end of that day keeps the last instance.
        form = { date: after.date, utc: !after.date && (after.utc || after.tzid !== undefined), tzid: undefined };
        if (!after.date) at = dayOf(at) * DAY_MS + DAY_MS - 1000;
      }
      rule.until = timeAt(at, form);
      ruleProp.setValue(rule);
    }
  }

  function setOrRemove(c: IcalComponent, name: string, value: string | number | null): void {
    c.removeAllProperties(name);
    if (value !== null && value !== "") addValue(c, name, value);
  }

  /** One CATEGORIES property with several values; a joined string would be written as ONE category with escaped commas. */
  function setCategories(c: IcalComponent, categories: readonly string[]): void {
    c.removeAllProperties("categories");
    if (!categories.length) return;
    const p = newProperty(lib, "categories", c);
    p.setValues(categories.map(textValue));
    addProperty(c, p);
  }

  function stamp(c: IcalComponent, now: Date, bump: boolean): void {
    if (bump) setOrRemove(c, "sequence", finiteOr(c.getFirstPropertyValue("sequence"), 0) + 1);
    c.removeAllProperties("last-modified");
    addValue(c, "last-modified", utc(now));
    c.removeAllProperties("dtstamp");
    addValue(c, "dtstamp", utc(now));
  }

  /** The series of a resource, not one of its overrides (`RECURRENCE-ID`). */
  function master(root: IcalComponent, name: "vevent" | "vtodo"): IcalComponent {
    const all = root.getAllSubcomponents(name);
    const found = all.find((c) => !c.getFirstProperty("recurrence-id")) ?? all[0];
    if (!found) throw new IcalError(name === "vevent" ? "notVevent" : "notVtodo", `Not a ${name.toUpperCase()}`);
    return found;
  }

  function findAttendee(ve: IcalComponent, email: string): IcalProperty | undefined {
    const want = `mailto:${email.toLowerCase()}`;
    return ve.getAllProperties("attendee").find((p) => String(p.getFirstValue() as string).toLowerCase() === want);
  }

  function calendar(prodId: string): IcalComponent {
    const root = newComponent(lib, "vcalendar");
    addValue(root, "version", "2.0");
    addValue(root, "prodid", textValue(prodId));
    return root;
  }

  const rewrite = (ics: string): string => parseRoot(lib, ics, "notVcalendar").toString();

  /** A change of the task in `ics`, returned as new ICS. A status change carries its side effects (`COMPLETED`,
   *  `PERCENT-COMPLETE`); `SEQUENCE` always rises. */
  function mutateTodo(ics: string, m: TodoMutation, opts: { now: Date }): string {
    const root = parseRoot(lib, ics, "notVcalendar");
    const vt = master(root, "vtodo");
    switch (m.kind) {
      case "summary": setTextValue(vt, "summary", m.summary); break;
      case "description": setTextValue(vt, "description", m.description); break;
      case "priority": setOrRemove(vt, "priority", m.priority === null ? null : priority(m.priority)); break;
      case "categories": setCategories(vt, m.categories); break;
      case "due": {
        const tzid = m.tzid ?? tzidOf(vt.getFirstProperty("due"));
        vt.removeAllProperties("due");
        if (m.due !== null) setTime(vt, "due", m.due, m.allDay ?? DATE_ONLY.test(m.due), tzid);
        break;
      }
      case "start": {
        const tzid = m.tzid ?? tzidOf(vt.getFirstProperty("dtstart"));
        vt.removeAllProperties("dtstart");
        if (m.start !== null) setTime(vt, "dtstart", m.start, m.allDay ?? DATE_ONLY.test(m.start), tzid);
        break;
      }
      case "status":
        setTextValue(vt, "status", m.status);
        vt.removeAllProperties("completed");
        vt.removeAllProperties("percent-complete");
        // CANCELLED is not a completion (RFC 5545 3.8.1.1) and gets no completion time.
        if (m.status === "COMPLETED") {
          addValue(vt, "completed", utc(opts.now));
          addValue(vt, "percent-complete", 100);
        }
        break;
    }
    stamp(vt, opts.now, true);
    return keepSpelling(ics, root.toString(), rewrite);
  }

  function priority(value: number): number {
    if (!Number.isInteger(value)) throw new IcalError("invalidValue", "Priority is not a whole number", ["priority"]);
    return value;
  }

  /** A new task as a VCALENDAR. `STATUS` is always written (default `NEEDS-ACTION`). */
  function newTodoIcs(t: NewTodo, opts: { now: Date; prodId?: string }): string {
    const root = calendar(opts.prodId ?? options.prodId);
    const vt = newComponent(lib, "vtodo");
    addValue(vt, "uid", textValue(t.uid));
    addValue(vt, "dtstamp", utc(opts.now));
    addValue(vt, "sequence", 0);
    addValue(vt, "summary", textValue(t.summary));
    addValue(vt, "status", textValue(t.status ?? "NEEDS-ACTION"));
    if (t.due) setTime(vt, "due", t.due, t.allDay ?? DATE_ONLY.test(t.due), t.tzid);
    if (t.start) setTime(vt, "dtstart", t.start, t.allDay ?? DATE_ONLY.test(t.start), t.tzid);
    if (t.description) addValue(vt, "description", textValue(t.description));
    if (t.priority !== undefined) addValue(vt, "priority", priority(t.priority));
    if (t.categories?.length) setCategories(vt, t.categories);
    addChild(root, vt);
    return root.toString();
  }

  /** A change of the event in `ics` (the series, not an override), returned as new ICS. `SEQUENCE` rises except for `partstat`. */
  function mutateEvent(ics: string, m: EventMutation, opts: { now: Date }): string {
    const root = parseRoot(lib, ics, "notVcalendar");
    const ve = master(root, "vevent");
    switch (m.kind) {
      case "times": {
        const allDay = m.allDay ?? DATE_ONLY.test(m.start);
        const oldProp = ve.getFirstProperty("dtstart");
        const oldStart = oldProp?.getFirstValue() as IcalTime | undefined;
        const oldTzid = tzidOf(oldProp);
        const endTzid = m.tzid ?? tzidOf(ve.getFirstProperty("dtend")) ?? oldTzid;
        setTime(ve, "dtstart", m.start, allDay, m.tzid ?? oldTzid);
        ve.removeAllProperties("duration");
        if (m.end) setTime(ve, "dtend", m.end, allDay, endTzid);
        else ve.removeAllProperties("dtend");
        if (oldStart && !ve.getFirstProperty("recurrence-id")) moveExceptions(root, ve, oldStart, oldTzid);
        break;
      }
      case "summary": setTextValue(ve, "summary", m.summary); break;
      case "location": setTextValue(ve, "location", m.location); break;
      case "description": setTextValue(ve, "description", m.description); break;
      case "url": setOrRemove(ve, "url", m.url === null ? null : lineValue(m.url, "url")); break;
      case "addAttendee": {
        const a = m.attendee;
        if (findAttendee(ve, a.email)) break;
        const p = newProperty(lib, "attendee", ve);
        p.setValue(`mailto:${lineValue(a.email, "email")}`);
        if (a.name) p.setParameter("cn", textValue(a.name));
        p.setParameter("partstat", lineValue(a.partstat ?? "NEEDS-ACTION", "partstat"));
        p.setParameter("role", lineValue(a.role ?? "REQ-PARTICIPANT", "role"));
        if (a.rsvp) p.setParameter("rsvp", "TRUE");
        addProperty(ve, p);
        break;
      }
      case "removeAttendee": {
        const p = findAttendee(ve, m.email);
        if (p) removeOne(ve, p);
        break;
      }
      case "partstat":
        findAttendee(ve, m.email)?.setParameter("partstat", lineValue(m.partstat, "partstat"));
        break;
    }
    stamp(ve, opts.now, m.kind !== "partstat");
    return keepSpelling(ics, root.toString(), rewrite);
  }

  function newEventIcs(e: NewEvent, opts: { now: Date; prodId?: string }): string {
    const root = calendar(opts.prodId ?? options.prodId);
    const ve = newComponent(lib, "vevent");
    addValue(ve, "uid", textValue(e.uid));
    addValue(ve, "dtstamp", utc(opts.now));
    addValue(ve, "sequence", 0);
    addValue(ve, "summary", textValue(e.summary));
    const allDay = e.allDay ?? DATE_ONLY.test(e.start);
    setTime(ve, "dtstart", e.start, allDay, e.tzid);
    if (e.end) setTime(ve, "dtend", e.end, allDay, e.tzid);
    if (e.location) addValue(ve, "location", textValue(e.location));
    if (e.description) addValue(ve, "description", textValue(e.description));
    if (e.url) addValue(ve, "url", lineValue(e.url, "url"));
    for (const trigger of e.alarms ?? []) {
      const alarm = newComponent(lib, "valarm");
      addValue(alarm, "action", "DISPLAY");
      addValue(alarm, "description", textValue(e.summary));
      let duration: unknown;
      try {
        duration = lib.Duration.fromString(lineValue(trigger, "alarm"));
      } catch {
        throw new IcalError("alarmInvalid", "Invalid alarm trigger", [trigger]);
      }
      addValue(alarm, "trigger", duration);
      addChild(ve, alarm);
    }
    addChild(root, ve);
    return root.toString();
  }

  const applyMutation = (ics: string, m: EventMutation, opts: { now: Date } = { now: new Date() }): string =>
    readable("notVcalendar", () => mutateEvent(ics, m, opts));
  const applyTodoMutation = (ics: string, m: TodoMutation, opts: { now: Date } = { now: new Date() }): string =>
    readable("notVcalendar", () => mutateTodo(ics, m, opts));

  return { applyMutation, applyTodoMutation, newEventIcs, newTodoIcs };
}
