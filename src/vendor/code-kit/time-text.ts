// vendored from code-kit@0.131.1, src/ts/pure/time-text.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// New in code-kit (Welle 48, E26). Shapes: vault-crews `core/panel-view-model.ts` `formatRelative` and `core/heartbeat.ts`
// (`parseIntervalMinutes`, `dueTeams`), koda-agent `core/prompt/now.ts` (`renderNow`, `renderLocalDate`), read in obsidian-kit
// `src/apps/`. The clock is a parameter; no `Date.now()` here.

/** The words of {@link formatRelative}. The plugin brings its own translations. */
export interface RelativeTexts {
  justNow: string;
  minutes(n: number): string;
  hours(n: number): string;
  days(n: number): string;
}

/** How long ago `whenMs` was, rounded per unit: under 60 s `justNow`, under 60 min minutes, under 24 h hours, else days. A time
 *  in the future counts as now. A time stamp that is not finite gives `""` (not "NaNd ago"). */
export function formatRelative(nowMs: number, whenMs: number, texts: RelativeTexts): string {
  if (!Number.isFinite(nowMs) || !Number.isFinite(whenMs)) return "";
  const diffS = Math.max(0, Math.round((nowMs - whenMs) / 1000));
  if (diffS < 60) return texts.justNow;
  const diffMin = Math.round(diffS / 60);
  if (diffMin < 60) return texts.minutes(diffMin);
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return texts.hours(diffH);
  return texts.days(Math.round(diffH / 24));
}

/** Options of {@link zonedDateTime}. */
export interface ZonedOptions {
  /** IANA zone. Default: the runtime's own. An option, not `TZ`, so that a test says the same on every machine. */
  timeZone?: string;
  /** Language of the weekday name. Default `en-US`: the text is for a model prompt, which does not follow the UI language. */
  weekdayLocale?: string;
}

function zonedParts(ms: number, zone: string): (type: Intl.DateTimeFormatPartTypes) => string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms));
  return (type) => parts.find((p) => p.type === type)?.value ?? "";
}

const ownZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** `2026-09-30 (Wednesday) 23:45, Europe/Berlin`. @throws RangeError for an invalid time stamp or zone. */
export function zonedDateTime(ms: number, opts: ZonedOptions = {}): string {
  const zone = opts.timeZone ?? ownZone();
  const get = zonedParts(ms, zone);
  const weekday = new Intl.DateTimeFormat(opts.weekdayLocale ?? "en-US", { timeZone: zone, weekday: "long" }).format(new Date(ms));
  return `${get("year")}-${get("month")}-${get("day")} (${weekday}) ${get("hour")}:${get("minute")}, ${zone}`;
}

/** The calendar day `YYYY-MM-DD` in that zone (`toISOString` gives the UTC day, yesterday between 00:00 and 02:00 in summer).
 *  For the runtime's own zone `localDate` of `local-stamp` does the same from a `Date`. */
export function zonedDate(ms: number, timeZone?: string): string {
  const get = zonedParts(ms, timeZone ?? ownZone());
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const UNIT_MINUTES: Record<string, number> = { m: 1, h: 60, d: 1440 };

/** `30m`, `2h`, `1d` as minutes. `null` for anything else, for less than `minMinutes` (default 1; a plugin that starts work on
 *  an interval sets a floor so that a typo does not run without pause) and for a number too large to count exactly. */
export function parseIntervalMinutes(raw: unknown, minMinutes = 1): number | null {
  if (typeof raw !== "string") return null;
  const m = /^(\d+)([mhd])$/.exec(raw.trim().toLowerCase());
  if (m === null) return null;
  const minutes = Number(m[1]) * (UNIT_MINUTES[m[2] ?? ""] ?? 0);
  return Number.isSafeInteger(minutes) && minutes >= minMinutes ? minutes : null;
}

/** An item with its own interval. */
export interface IntervalItem {
  id: string;
  intervalMinutes: number;
}

/** The ids that are due. `lastStart` holds per id the time (ms) counted from: on first sight `now` (no run at start-up), after
 *  that whatever the caller `set`s when it starts one. Ids that are no longer in `items` are removed from the map. */
export function dueByInterval(items: readonly IntervalItem[], lastStart: Map<string, number>, now: number): string[] {
  const live = new Set(items.map((i) => i.id));
  for (const id of [...lastStart.keys()]) if (!live.has(id)) lastStart.delete(id);
  const due: string[] = [];
  for (const item of items) {
    const last = lastStart.get(item.id);
    if (last === undefined) lastStart.set(item.id, now);
    else if (now - last >= item.intervalMinutes * 60_000) due.push(item.id);
  }
  return due;
}
