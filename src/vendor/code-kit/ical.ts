// vendored from code-kit@0.152.0, src/ts/pure/ical.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Reading iCalendar data: events (VEVENT), tasks (VTODO) and the question whether an event occurs in a time range.
 *
 *  `createIcalReader(ICAL)` returns the readers; the library is injected (see `ical-lib`). Times come back as text:
 *  `YYYY-MM-DD` for a date, `YYYY-MM-DDTHH:MM:SS` with `tzid` for a zone time, with `Z` for UTC, without both for a floating time.
 *
 *  Years below 1000 come back with four digits (`0999-01-02`); `ical.js` writes them short.
 *
 *  `eventOccursWithin` answers `true` ("it may occur") for a rule whose ONE step is longer than 100 years, also when that rule
 *  has ended: it is not expanded at all.
 *
 *  Origin: obsidian-kit `apps/calendar-notes/core/ical/{time,event,todo,recur}.ts` (Welle 48). Pure, no I/O. */
import {
  finiteOr, IcalError, parseRoot, readable, ruleText, type IcalComponent, type IcalEvent, type IcalLib, type IcalProperty, type IcalRecurIterator, type IcalTime,
} from "./ical-lib";

export interface Attendee { email: string; name?: string; partstat?: string; role?: string; rsvp?: boolean }

export interface EventData {
  uid: string; summary: string; description?: string; location?: string; url?: string;
  start: string; end?: string; allDay: boolean; tzid?: string;
  rrule?: string; exdates: string[]; recurrenceId?: string;
  attendees: Attendee[]; organizer?: Attendee;
  status?: string; categories: string[]; lastModified?: string; sequence: number;
}

export interface TodoData {
  uid: string; summary: string; description?: string;
  start?: string; due?: string; allDay: boolean; tzid?: string;
  status?: string; percentComplete?: number; priority?: number;
  completed?: string; rrule?: string; categories: string[];
  lastModified?: string; sequence: number;
}

export interface OccursOptions {
  /** Occurrences looked at per rule before the answer is "it may occur". Default 100 000. */
  maxIterations?: number;
}

/** Candidates `ical.js` may look at in one `eventOccursWithin` call, over all `next()` calls and events. A rule that never matches
 *  (`FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30`) loops forever inside one `next()`, a rule that rarely matches costs that much in every
 *  one of them. 200 000 daily candidates are 547 years; used up, the answer is "it may occur". */
const MAX_CANDIDATES = 200_000;

/** A `DURATION` beyond this is not added to the start: `ical.js` walks it month by month (`P999999999D`: 0.5 s per event). */
const MAX_DURATION_SECONDS = 100 * 366 * 86_400;
const STEP_SECONDS: Readonly<Record<string, number>> = {
  SECONDLY: 1, MINUTELY: 60, HOURLY: 3600, DAILY: 86_400, WEEKLY: 604_800, MONTHLY: 31 * 86_400, YEARLY: 366 * 86_400,
};

function absurdDuration(ve: IcalComponent): boolean {
  if (ve.getFirstProperty("dtend")) return false;
  const d = ve.getFirstPropertyValue("duration") as { toSeconds?: () => number } | null | undefined;
  return d !== null && d !== undefined && !(Math.abs(d.toSeconds?.() ?? Number.NaN) <= MAX_DURATION_SECONDS);
}

export function primaryEvent(events: EventData[]): EventData | undefined {
  return events.find((e) => !e.recurrenceId) ?? events[0];
}

/** The task of a resource: several VTODOs are instances of one series, and `parseTodos` puts the series itself first. */
export function primaryTodo(todos: TodoData[]): TodoData | undefined {
  return todos[0];
}

/** Open means the server does not say it is finished; a missing STATUS counts as open. */
export function isOpen(t: TodoData): boolean {
  const s = t.status?.toUpperCase();
  return s !== "COMPLETED" && s !== "CANCELLED";
}

function calAddress(p: IcalProperty): Attendee {
  const raw = String((p.getFirstValue() as string | null) ?? "");
  const a: Attendee = { email: raw.replace(/^mailto:/i, "").toLowerCase() };
  const cn = p.getParameter("cn");
  if (typeof cn === "string") a.name = cn;
  const ps = p.getParameter("partstat");
  if (typeof ps === "string") a.partstat = ps.toUpperCase();
  const role = p.getParameter("role");
  if (typeof role === "string") a.role = role.toUpperCase();
  const rsvp = p.getParameter("rsvp");
  if (typeof rsvp === "string") a.rsvp = rsvp.toUpperCase() === "TRUE";
  return a;
}

function textOf(c: IcalComponent, name: string): string | undefined {
  const v = c.getFirstPropertyValue(name) as { toString(): string } | null | undefined;
  return v === null || v === undefined ? undefined : String(v);
}

export function createIcalReader(lib: IcalLib) {
  const rules = lib.RecurIterator?.prototype as IcalRecurIterator | undefined;
  const step = rules && Object.getOwnPropertyDescriptor(rules, "check_contracting_rules");
  if (!rules || !step?.writable || typeof step.value !== "function") {
    throw new Error("ical.js: RecurIterator.prototype.check_contracting_rules is missing or read-only, endless rules cannot be stopped");
  }

  /** Every rule `ical.js` walks during `run` shares one budget: the series itself (already inside `Event.iterator()`) and the
   *  rules of a `VTIMEZONE`. The prototype is restored afterwards. */
  function withBudget<T>(run: () => T): T {
    const proto = rules as IcalRecurIterator;
    const check = proto.check_contracting_rules as () => boolean;
    let left = MAX_CANDIDATES;
    proto.check_contracting_rules = function (this: unknown): boolean {
      if (--left < 0) throw new RangeError("recurrence rule does not progress");
      return check.call(this);
    };
    try {
      return run();
    } finally {
      proto.check_contracting_rules = check;
    }
  }

  function timeToIso(t: IcalTime, tzidFromProp?: string): { iso: string; tzid?: string } {
    const base = t.toString().replace(/^\d{1,3}(?=-)/, (y) => y.padStart(4, "0"));
    if (t.isDate) return { iso: base };
    const zoneTzid = (t.zone as { tzid?: string } | undefined)?.tzid;
    if (zoneTzid === "UTC" || t.zone === lib.Timezone.utcTimezone) return { iso: base.endsWith("Z") ? base : `${base}Z` };
    const tzid = tzidFromProp ?? (zoneTzid && zoneTzid !== "floating" ? zoneTzid : undefined);
    return tzid ? { iso: base, tzid } : { iso: base };
  }

  function timeOfProp(p: IcalProperty): { iso: string; tzid?: string } {
    const tzid = p.getParameter("tzid");
    return timeToIso(p.getFirstValue() as IcalTime, typeof tzid === "string" ? tzid : undefined);
  }

  /** `exceptions: []` keeps `ical.js` from searching all sibling components for overrides in every constructor (quadratic). */
  const eventOf = (ve: IcalComponent): IcalEvent => new lib.Event(ve as never, { exceptions: [] } as never);

  function components(ics: string, name: "vevent" | "vtodo"): IcalComponent[] {
    const root = parseRoot(lib, ics, "notVcalendar");
    if (root.name !== "vcalendar" && root.name !== name) throw new IcalError("notVcalendar", "Not a VCALENDAR");
    return root.name === name ? [root] : root.getAllSubcomponents(name);
  }

  function eventFromComponent(ve: IcalComponent): EventData {
    const ev = eventOf(ve);
    const startProp = ve.getFirstProperty("dtstart");
    if (!startProp) throw new IcalError("notVevent", "VEVENT without DTSTART");
    const { iso: start, tzid } = timeOfProp(startProp);
    const e: EventData = {
      uid: ev.uid ?? "", summary: ev.summary ?? "", start, end: undefined, allDay: ev.startDate.isDate,
      exdates: [], attendees: [], categories: [], sequence: finiteOr(ve.getFirstPropertyValue("sequence"), 0),
    };
    if (tzid) e.tzid = tzid;
    const endProp = ve.getFirstProperty("dtend");
    if (endProp) e.end = timeOfProp(endProp).iso;
    else if (ve.getFirstProperty("duration") && !absurdDuration(ve)) e.end = timeToIso(ev.endDate).iso;
    const d = textOf(ve, "description");
    if (d) e.description = d;
    const l = textOf(ve, "location");
    if (l) e.location = l;
    const u = textOf(ve, "url");
    if (u) e.url = u;
    const s = textOf(ve, "status");
    if (s) e.status = s.toUpperCase();
    const rr = ve.getFirstProperty("rrule");
    if (rr) e.rrule = ruleText(rr);
    for (const p of ve.getAllProperties("exdate")) {
      const param = p.getParameter("tzid");
      const ptzid = typeof param === "string" ? param : undefined;
      for (const v of p.getValues() as IcalTime[]) e.exdates.push(timeToIso(v, ptzid).iso);
    }
    const rid = ve.getFirstProperty("recurrence-id");
    if (rid) e.recurrenceId = timeOfProp(rid).iso;
    for (const p of ve.getAllProperties("categories")) for (const v of p.getValues()) e.categories.push(String(v));
    for (const p of ve.getAllProperties("attendee")) e.attendees.push(calAddress(p));
    const org = ve.getFirstProperty("organizer");
    if (org) e.organizer = calAddress(org);
    const lm = ve.getFirstProperty("last-modified");
    if (lm) e.lastModified = timeOfProp(lm).iso;
    return e;
  }

  function todoFromComponent(vt: IcalComponent): TodoData {
    const t: TodoData = {
      uid: textOf(vt, "uid") ?? "", summary: textOf(vt, "summary") ?? "",
      start: undefined, due: undefined, allDay: false, categories: [],
      sequence: finiteOr(vt.getFirstPropertyValue("sequence"), 0),
    };
    // DTSTART and DUE are BOTH optional on a VTODO (unlike DTSTART on a VEVENT).
    const startProp = vt.getFirstProperty("dtstart");
    const dueProp = vt.getFirstProperty("due");
    const anchor = startProp ?? dueProp;
    if (anchor) {
      const a = timeOfProp(anchor);
      if (a.tzid) t.tzid = a.tzid;
      t.allDay = !a.iso.includes("T");
    }
    if (startProp) t.start = timeOfProp(startProp).iso;
    if (dueProp) t.due = timeOfProp(dueProp).iso;
    const d = textOf(vt, "description");
    if (d) t.description = d;
    const s = textOf(vt, "status");
    if (s) t.status = s.toUpperCase();
    const pc = finiteOr(vt.getFirstPropertyValue("percent-complete"), undefined);
    if (pc !== undefined) t.percentComplete = pc;
    const pr = finiteOr(vt.getFirstPropertyValue("priority"), undefined);
    if (pr !== undefined) t.priority = pr;
    const done = vt.getFirstProperty("completed");
    if (done) t.completed = timeOfProp(done).iso;
    const rr = vt.getFirstProperty("rrule");
    if (rr) t.rrule = ruleText(rr);
    for (const p of vt.getAllProperties("categories")) for (const v of p.getValues()) t.categories.push(String(v));
    const lm = vt.getFirstProperty("last-modified");
    if (lm) t.lastModified = timeOfProp(lm).iso;
    return t;
  }

  function overlaps(start: number, durationMs: number, from: number, to: number, exclusiveEnd: boolean): boolean {
    const end = start + durationMs - (exclusiveEnd ? 1 : 0);
    return start <= to && end >= from;
  }

  /** Does this VEVENT occur in the range? Whatever cannot be expanded (a rule `ical.js` rejects or never finishes, a broken
   *  date, the iteration limit) answers `true`: a caller that drops what is outside the range must not drop it unread. */
  function occurs(ve: IcalComponent, from: number, to: number, max: number): boolean {
    try {
      if (absurdDuration(ve)) return true;
      const ev = eventOf(ve);
      let end: IcalTime;
      try {
        end = ev.endDate;
      } catch {
        end = ev.startDate;
      }
      const first = ev.startDate.toJSDate().getTime();
      const durationMs = Math.max(0, end.toJSDate().getTime() - first);
      const exclusive = ev.startDate.isDate && durationMs > 0;
      if (!ev.isRecurring()) return overlaps(first, durationMs, from, to, exclusive);
      const it = ev.iterator();
      for (let n = 0; n < max; n++) {
        const next = it.next();
        if (!next) return false;
        const s = next.toJSDate().getTime();
        if (s > to) return false;
        if (overlaps(s, durationMs, from, to, exclusive)) return true;
      }
      return true;
    } catch {
      return true;
    }
  }

  /** A rule (of an event or of a time zone) whose one step is longer than 100 years: `ical.js` then spends its time inside one
   *  step, in date arithmetic, where the candidate budget does not reach (measured: 153 s for `DAILY;INTERVAL=999999999`). */
  function runawayStep(c: IcalComponent): boolean {
    for (const p of c.getAllProperties("rrule")) {
      const rule = p.getFirstValue() as { freq?: string; interval?: number } | null;
      const step = STEP_SECONDS[rule?.freq ?? ""] ?? 0;
      if (step * (rule?.interval ?? 1) > MAX_DURATION_SECONDS) return true;
    }
    return c.getAllSubcomponents().some(runawayStep);
  }

  return {
    timeToIso,
    parseEvents: (ics: string): EventData[] => readable("notVcalendar", () => components(ics, "vevent").map(eventFromComponent)),
    // The series before its exceptions, whatever order the server sends: `TodoData` does not say which is which, and the writer looks for the series, too.
    parseTodos: (ics: string): TodoData[] => readable("notVcalendar", () => {
      const all = components(ics, "vtodo"), exception = (c: IcalComponent): boolean => c.getFirstProperty("recurrence-id") !== null;
      return [...all.filter((c) => !exception(c)), ...all.filter(exception)].map(todoFromComponent);
    }),
    eventOccursWithin: (ics: string, rangeStart: Date, rangeEnd: Date, opts: OccursOptions = {}): boolean => {
      const root = parseRoot(lib, ics, "notVcalendar");
      const events = root.name === "vevent" ? [root] : root.getAllSubcomponents("vevent");
      // Not expandable within bounds answers `true`, like every other such case.
      if (readable("notVcalendar", () => runawayStep(root))) return true;
      return withBudget(() => events.some((ve) => occurs(ve, rangeStart.getTime(), rangeEnd.getTime(), opts.maxIterations ?? 100_000)));
    },
  };
}
