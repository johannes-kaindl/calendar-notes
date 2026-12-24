// vendored from obsidian-kit@0.164.7, src/apps/calendar-notes/core/mirror/occurrences.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Die Vorkommen einer Serie im Abgleich-Zeitraum. Gelesen werden nur Zeiten; Inhalte kommen aus den geparsten (ggf. pseudonymisierten) Daten des Masters.
import ICAL from "ical.js";
import { timeToIso } from "../ical";
import { zonedDateTime } from "../../../../code-kit/time-text";
import type { Window } from "./window";

export interface Occurrence { rid: string; start: string; end?: string }
export interface Series {
  /** Vorkommen, die den Zeitraum berühren, ohne die durch eine Ausnahme ersetzten. */
  inWindow: Occurrence[];
  /** Jedes Vorkommen der Serie bis zum Ende des Zeitraums (auch die vergangenen und ersetzten): was hier fehlt, gibt es nicht mehr. */
  all: Set<string>;
  /** Wiederholungs-Kennung einer Ausnahme (wie geschrieben) → dieselbe Zeit in der Schreibweise der Serie. Nur, wo beide sich unterscheiden (UTC bei einer Serie mit TZID). */
  rids: Map<string, string>;
}

/** Ein UTC-Zeitpunkt als Ortszeit der Zone (`YYYY-MM-DDTHH:mm:ss`); `undefined` bei unbekannter Zone. */
function localIn(iso: string, timeZone: string): string | undefined {
  try {
    const m = /^(\S+) \(\w+\) (\d\d:\d\d)/.exec(zonedDateTime(Date.parse(iso), { timeZone }));
    return m ? `${m[1]}T${m[2]}:${iso.slice(17, 19)}` : undefined;
  } catch {
    return undefined;
  }
}

/** Feiner als täglich wird nicht aufgelöst: das gäbe Tausende Notizen. */
const STEP_DAYS: Readonly<Record<string, number>> = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 };
const MAX_STEP_DAYS = 100 * 366;
const MAX_CANDIDATES = 200_000;
export const MAX_OCCURRENCES = 1000;

/** Eine nie zutreffende Regel läuft in ical.js endlos in EINEM `next()`: dasselbe Budget wie `eventOccursWithin` (code-kit). */
function withBudget<T>(run: () => T): T {
  const proto = ICAL.RecurIterator.prototype as unknown as { check_contracting_rules: () => boolean };
  const check = proto.check_contracting_rules;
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

/** `undefined`: keine Serie oder nicht auflösbar (dann bleibt es bei einer Notiz je Serie). `"too-many"`: mehr als `MAX_OCCURRENCES` im Zeitraum. */
export function expandSeries(raw: string, w: Window): Series | "too-many" | undefined {
  try {
    const events = new ICAL.Component(ICAL.parse(raw) as unknown[]).getAllSubcomponents("vevent");
    const master = events.find((e) => !e.getFirstProperty("recurrence-id") && e.getFirstProperty("rrule"));
    if (!master) return undefined;
    const rule = master.getFirstPropertyValue("rrule") as unknown as { freq: string; interval?: number };
    const step = STEP_DAYS[rule.freq];
    if (step === undefined || step * (rule.interval ?? 1) > MAX_STEP_DAYS) return undefined;
    const replaced = new Set(events.flatMap((e) => {
      const rid = e.getFirstPropertyValue("recurrence-id") as unknown as { toUnixTime(): number } | null;
      return rid ? [rid.toUnixTime()] : [];
    }));
    const param = master.getFirstProperty("dtstart")?.getParameter("tzid");
    const tzid = typeof param === "string" ? param : undefined;
    const rids = new Map<string, string>();
    for (const e of events) {
      const value = e.getFirstPropertyValue("recurrence-id") as unknown as Parameters<typeof timeToIso>[0] | null;
      if (!value || !tzid) continue;
      const own = e.getFirstProperty("recurrence-id")?.getParameter("tzid");
      const written = timeToIso(value, typeof own === "string" ? own : undefined).iso;
      const local = written.endsWith("Z") ? localIn(written, tzid) : undefined;
      if (local) rids.set(written, local);
    }
    const canonical = new Set(rids.values());
    const hasEnd = master.hasProperty("dtend") || master.hasProperty("duration");
    return withBudget(() => {
      const event = new ICAL.Event(master, { exceptions: [] });
      const duration = event.duration;
      const series: Series = { inWindow: [], all: new Set(), rids };
      const iterator = event.iterator();
      for (let n = 0; n < MAX_CANDIDATES; n++) {
        const next = iterator.next();
        if (!next || next.toJSDate().getTime() > w.end.getTime()) return series;
        const start = timeToIso(next, tzid).iso;
        series.all.add(start);
        const end = next.clone();
        end.addDuration(duration);
        if (replaced.has(next.toUnixTime()) || canonical.has(start) || end.toJSDate().getTime() < w.start.getTime()) continue;
        if (series.inWindow.length >= MAX_OCCURRENCES) return "too-many";
        series.inWindow.push({ rid: start, start, ...(hasEnd ? { end: timeToIso(end, tzid).iso } : {}) });
      }
      return undefined;
    });
  } catch {
    return undefined;
  }
}
