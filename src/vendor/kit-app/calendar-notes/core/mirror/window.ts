// vendored from obsidian-kit@0.173.0, src/apps/calendar-notes/core/mirror/window.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Fenstergrenzen sind absichtlich UTC-Tagesgrenzen, nicht lokale: `toDavTimeRange` braucht
// UTC-Zeitstempel fuers CalDAV time-range-Filter (RFC 4791 verlangt Z-Suffix), und `windowFor`
// rechnet direkt mit `Date.UTC(...)`. Nicht lokalisieren — eine lokale Tagesgrenze würde je nach
// Zeitzone des Nutzers verschieben, was der Server als "innerhalb"/"außerhalb" sieht.
export interface Window {
  start: Date;
  end: Date;
}
export const DAY = 86_400_000;

/** Weiter reicht kein Zeitraum: jenseits davon gibt es kein Datum mehr, das sich an den Server schreiben ließe, und ein Vertipper in den Einstellungen hielte jeden Abgleich an. */
const MOST_DAYS = 36_500;

export function windowFor(now: Date, pastDays: number, futureDays: number): Window {
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return { start: new Date(dayStart - Math.min(pastDays, MOST_DAYS) * DAY), end: new Date(dayStart + Math.min(futureDays, MOST_DAYS) * DAY + DAY - 1000) };
}

const pad = (n: number): string => String(n).padStart(2, "0");
function fmt(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

export function toDavTimeRange(w: Window): { start: string; end: string } {
  return { start: fmt(w.start), end: fmt(w.end) };
}
