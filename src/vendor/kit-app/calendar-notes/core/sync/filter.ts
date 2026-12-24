// vendored from obsidian-kit@0.164.7, src/apps/calendar-notes/core/sync/filter.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Import-Filter einer Sammlung: Serientermine auslassen, Titelmuster überspringen. Er entscheidet nur über NEUE Notizen:
// hat ein Objekt schon eine Notiz, läuft es unverändert durch den Abgleich (nie löschen oder archivieren, weil ein Filter es jetzt träfe).
import type { SyncDelta, SyncSnapshot } from "../dav/sync";
import { hrefPath } from "../dav/url";
import { parseEvents, primaryEvent, type EventData } from "../ical";
import type { NoteLookup } from "../mirror/apply";
import type { CollectionConfig } from "../settings";
import { removeObject, type CollectionState } from "../state/collection-state";

/** Ohne `*` steckt das Muster irgendwo im Titel, mit `*` beschreibt es den ganzen Titel. Kein regulärer Ausdruck (keine Laufzeitfallen). */
function titleMatches(title: string, pattern: string): boolean {
  const t = title.toLowerCase();
  const parts = pattern.toLowerCase().split("*");
  if (parts.length === 1) return t.includes(parts[0]!);
  const first = parts.shift()!, last = parts.pop()!;
  if (t.length < first.length + last.length || !t.startsWith(first) || !t.endsWith(last)) return false;
  let at = first.length;
  for (const part of parts) {
    const hit = t.indexOf(part, at);
    if (hit < 0 || hit + part.length > t.length - last.length) return false;
    at = hit + part.length;
  }
  return true;
}

function filtered(events: EventData[], col: CollectionConfig): boolean {
  if (col.skipRecurring && events.some((e) => e.rrule !== undefined || e.recurrenceId !== undefined)) return true;
  const title = primaryEvent(events)?.summary ?? "";
  return (col.skipTitles ?? []).some((p) => titleMatches(title, p));
}

/** Neu holen trotz unveränderter Sammlung: ohne ctag, im Snapshot UND im Zustand. Sonst setzte ein gescheiterter oder wartender Lauf (`keepCollectionMark`) den alten ctag
 *  wieder ein, und der nächste Lauf holte nichts. */
function forced(state: CollectionState, snapshot: SyncSnapshot): { snapshot: SyncSnapshot; state: CollectionState } {
  const out = { ...snapshot };
  delete out.ctag;
  const kept = { ...state.snapshot };
  delete kept.ctag;
  return { snapshot: out, state: { ...state, snapshot: kept } };
}

/** Ändert sich der Filter, müssen die bisher übersprungenen Objekte neu vom Server kommen: ohne ihren ETag und ohne ctag gelten sie als geändert. */
export function refilterSnapshot(state: CollectionState, key: string | undefined): { snapshot: SyncSnapshot; state: CollectionState } {
  if (state.filterKey === key) return { snapshot: state.snapshot, state };
  const { filtered: skipped, ...rest } = state;
  const next: CollectionState = { ...rest, ...(key !== undefined ? { filterKey: key } : {}) };
  if (key === undefined) delete next.filterKey;
  if (!skipped?.length) return { snapshot: state.snapshot, state: next };
  const etags = { ...state.snapshot.etags };
  for (const hp of skipped) delete etags[hp];
  return forced(next, { ...state.snapshot, etags });
}

export function filterKeyOf(col: CollectionConfig): string | undefined {
  return col.skipRecurring || col.skipTitles?.length ? JSON.stringify([col.skipRecurring === true, col.skipTitles ?? []]) : undefined;
}

/** Nimmt die gefilterten Objekte ohne Notiz aus dem Delta (vor dem Pseudonymisieren: was nicht importiert wird, muss auch nicht warten) und führt im Zustand,
 *  welche gerade übersprungen sind. Ein unlesbares Objekt bleibt im Delta, der Abgleich meldet es wie bisher. */
export function filterDelta(delta: SyncDelta, state: CollectionState, col: CollectionConfig, lookup: NoteLookup, source: string): { delta: SyncDelta; state: CollectionState; noCreate: Set<string> } {
  const noCreate = new Set<string>();
  const skipped = new Set(state.filtered ?? []);
  for (const href of [...delta.deleted, ...delta.outOfWindow]) skipped.delete(hrefPath(href));
  let next = state;
  const changed = delta.changed.filter((obj) => {
    const hp = hrefPath(obj.href);
    skipped.delete(hp);
    let events: EventData[];
    try {
      events = parseEvents(obj.data);
    } catch {
      return true;
    }
    if (events.length === 0 || !filtered(events, col)) return true;
    // Auch die Notizen aus dem Zustand zählen: ist die Serien-Notiz von Hand gelöscht, blieben sonst ihre Vorkommen ohne Abgleich zurück.
    const known = state.objects[hp];
    const mirrored = Object.entries(known?.notes ?? {}).some(([rid, n]) => lookup.exists(n.path) || lookup.byUid(known!.uid, source, rid === "" ? undefined : rid) !== undefined);
    if (mirrored || events.some((e) => lookup.byUid(e.uid, source, e.recurrenceId) !== undefined)) {
      noCreate.add(hp);
      return true;
    }
    skipped.add(hp);
    next = removeObject(next, hp);
    return false;
  });
  const { filtered: _old, ...rest } = next;
  return { noCreate, delta: { ...delta, changed }, state: { ...rest, ...(skipped.size > 0 ? { filtered: [...skipped].sort() } : {}) } };
}

/** Zeitraum-Marke der aufgelösten Serien. Ändert sie sich, müssen die Serien neu vom Server kommen, auch ohne Serveränderung. */
export function expandKeyOf(col: CollectionConfig, range: { start: Date; end: Date }): string | undefined {
  return col.expandSeries && !col.skipRecurring ? `${range.start.toISOString().slice(0, 10)}/${range.end.toISOString().slice(0, 10)}` : undefined;
}

/** Markiert die Serien im Snapshot als „neu holen“, ohne sie zu vergessen (sonst bliebe eine Löschung auf dem Server unbemerkt): der ETag `""` heißt „nur der Zeitraum
 *  ist gewandert“, `"*"` „die Einstellung wurde geändert“. */
export function reexpandSnapshot(state: CollectionState, snapshot: SyncSnapshot, key: string | undefined): { snapshot: SyncSnapshot; state: CollectionState } {
  if (state.expandKey === key) return { snapshot, state };
  const mark = state.expandKey !== undefined && key !== undefined ? "" : "*";
  const etags = { ...snapshot.etags };
  let marked = false;
  for (const [hp, obj] of Object.entries(state.objects)) {
    if (etags[hp] === undefined || !/^RRULE[;:]/m.test(obj.raw)) continue;
    etags[hp] = etags[hp] === "*" ? "*" : mark;
    marked = true;
  }
  const next: CollectionState = { ...state, ...(key !== undefined ? { expandKey: key } : {}) };
  if (key === undefined) delete next.expandKey;
  if (!marked) return { snapshot, state: next };
  return forced(next, { ...snapshot, etags });
}
