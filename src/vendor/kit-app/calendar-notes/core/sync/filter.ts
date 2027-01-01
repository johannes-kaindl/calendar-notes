// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/sync/filter.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Import-Filter einer Sammlung: Serientermine auslassen, Titelmuster überspringen. Er entscheidet nur über NEUE Notizen:
// hat ein Objekt schon eine Notiz, läuft es unverändert durch den Abgleich (nie löschen oder archivieren, weil ein Filter es jetzt träfe).
import type { PseudonymizeMode } from "../../../../kit/pseudonymize-mode";
import { findableName } from "../../../../kit/pseudonymizer-source";
import { hidesCoded, unfoldLines } from "../../../../kit/vcard-raw-shape";
import type { SyncDelta, SyncSnapshot } from "../dav/sync";
import { hrefPath } from "../dav/url";
import { parseEvents, primaryEvent, type EventData } from "../ical";
import type { NoteLookup } from "../mirror/apply";
import { fnv1a32Hex } from "../../../../code-kit/fnv1a";
import type { MappingProfile } from "../mirror/profile";
import type { Window } from "../mirror/window";
import type { CollectionConfig } from "../settings";
import { READ_AS, removeObject, type CollectionState, type ObjectState } from "../state/collection-state";
import { carriesPlaceholder } from "../transform/protect-delta";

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

/** Neu holen trotz unveränderter Sammlung: ohne ctag und Token, im Snapshot UND im Zustand. Sonst setzte ein gescheiterter oder wartender Lauf (`keepCollectionMark`) den alten ctag
 *  wieder ein, und der nächste Lauf holte nichts. */
function forced(state: CollectionState, snapshot: SyncSnapshot): { snapshot: SyncSnapshot; state: CollectionState } {
  const out = { ...snapshot };
  delete out.ctag;
  delete out.syncToken;
  const kept = { ...state.snapshot };
  delete kept.ctag;
  delete kept.syncToken;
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

/** Ausgeschaltet gelesen: die Kontakte sind neu gelesen, was noch Platzhalter trägt, ist es nicht. Vermerkt wird das erst, wenn jemand einschaltet. */
const READ_WHILE_OFF = 0;
const MASKED_MARK = /\\[\\,;]|;CN=(?:"[^"]*|[^";:]*)[\\^]/i;
/** Die Namen einer Zeile, wie frühere Fassungen sie dem Pseudonymizer nannten. */
function namesIn(line: string): string[] {
  if (/^(?:ATTENDEE|ORGANIZER);/i.test(line)) return [...line.matchAll(/;CN=(?:"([^"]*)"|([^";:]*))/gi)].map((m) => m[1] ?? m[2] ?? "");
  return /^(?:[\w-]+\.)?(?:FN|N|RELATED|X-ABRELATEDNAMES)[;:]/i.test(line) ? line.slice(line.indexOf(":") + 1).split(";") : [];
}
const oddName = (name: string): boolean => /[([]/.test(name) || findableName(name) !== name.trim();
/** Ob dieser Rohtext ohne jeden Platzhalter einen Namen trägt, den frühere Fassungen nicht fanden. */
function namesUnseen(raw: string): boolean {
  const flat = unfoldLines(raw);
  return MASKED_MARK.test(flat) || flat.split(/\r?\n/).some((line) => namesIn(line).some(oddName));
}

const readMark = (as: number, raw: string): string => `${String(as)}-${fnv1a32Hex(raw, { withLength: true })}`;
const isRead = (o: ObjectState, as: number): boolean => { const marks = Object.values(o.notes).flatMap((n) => n.read ?? []); return marks.length > 0 && marks.includes(readMark(as, o.raw)); };

/** Vermerkt vor dem Speichern je Eintrag, dass dieser Rohtext mit der heutigen Leseweise aufgenommen ist. Gebraucht wird das nur, wenn ein Gerät mit 0.18.0 denselben Stand zurückschreibt: Ohne den Vermerk käme danach
 *  jedes Mal der ganze Bestand noch einmal. `before`: der geladene Stand; was darin schon so stand, ist vermerkt. Auch nach einem Befehl, sonst kostete ihn das nächste Neulesen den Verlauf und damit das Rückgängigmachen.
 *  Stammt der Stand selbst von 0.18.0, bleibt der Vermerk nur, wo er schon stand: Der Verlauf eines nie neu gelesenen Eintrags kann Namen tragen. */
export function stampRead(state: CollectionState, before: CollectionState, mode: PseudonymizeMode): CollectionState {
  const as = mode === "off" ? READ_WHILE_OFF : READ_AS;
  const objects = Object.entries(state.objects).map(([hp, o]): [string, ObjectState] => {
    const prev = before.objects[hp];
    if ((before.readAs === state.readAs && prev === o) || o.retry === true) return [hp, o];
    if (state.readAs === undefined && prev !== undefined && !isRead(prev, as)) return [hp, o];
    const shielded = carriesPlaceholder(o);
    if (mode === "off" ? shielded : mode !== "required" && !shielded) return [hp, o];
    const read = readMark(as, o.raw);
    return [hp, { ...o, notes: Object.fromEntries(Object.entries(o.notes).map(([rid, n]) => [rid, { ...n, read }])) }];
  });
  return { ...state, objects: Object.fromEntries(objects) };
}

/** Ob dieser Eintrag noch aus einer früheren Fassung stammt und Ersetztes neben Klartext tragen kann. Aus dem Rohtext geschlossen wird das nicht: Welche Namen die Erkennung heute mehr findet, sieht man ihm nicht an.
 *  In „Wenn verfügbar“ und „Aus“ gilt es nur, wo schon ein Platzhalter steht; der Rest kam als Klartext. */
export const readBefore = (state: CollectionState, mode: PseudonymizeMode, o: ObjectState): boolean => state.readAs !== READ_AS && (mode === "required" || carriesPlaceholder(o)) && !(state.readAs === undefined && isRead(o, READ_AS));

/** Was frühere Fassungen aufgenommen haben, liest der Abgleich mit der neuen Leseweise noch einmal. Hier wird es einmalig vermerkt (`retry`), wo pseudonymisiert wird: geholt wird es, sobald der Pseudonymizer
 *  antwortet (`rereadMarked`), was der Server nicht mehr nennt, übernimmt `protectStored`. Bis dahin gilt der alte Stand, für Werkzeuge ausgelassen (`unprotected`), außer er war in „Wenn verfügbar“ ganz Klartext.
 *  Der Verlauf entfällt wie beim Neuaufbau, er kann dieselben Namen tragen.
 *  Ein Kontakt mit maskiertem Semikolon (in der Notiz steht noch der Rückstrich) kommt sofort, wenn an ihm nichts zu schützen ist. */
export function markReread(state: CollectionState, profile: MappingProfile, mode: PseudonymizeMode): { snapshot: SyncSnapshot; state: CollectionState } {
  const { snapshot, state: read } = markOlder(state, profile, mode);
  if (mode === "off" || profile.kind === "todo" || read.codedRead === true) return { snapshot, state: read };
  // Der Text in einem Verweis (Thunderbird: `ALTREP`) ging bis 0.18.1 kodiert durch die Erkennung und trägt die Namen noch. In die Notiz kommt er nie, ausgelassen werden muss der Eintrag deshalb nicht.
  const objects = Object.fromEntries(Object.entries(read.objects).map(([hp, o]) => [hp, hidesCoded(o.raw) ? { ...o, history: [], retry: true as const } : o]));
  return { snapshot, state: { ...read, objects, codedRead: true } };
}

function markOlder(state: CollectionState, profile: MappingProfile, mode: PseudonymizeMode): { snapshot: SyncSnapshot; state: CollectionState } {
  const { kind } = profile;
  if (state.readAs === READ_AS || (state.readAs === READ_WHILE_OFF && mode === "off")) return { snapshot: state.snapshot, state };
  const objects = { ...state.objects };
  const plain: string[] = [];
  let later = false;
  for (const [hp, o] of kind === "todo" ? [] : Object.entries(state.objects)) {
    const hidden = readBefore(state, mode, o);
    if (!hidden && state.readAs === undefined && [READ_AS, READ_WHILE_OFF].some((as) => isRead(o, as))) continue;
    if (mode === "off") later ||= hidden;
    else if (hidden) objects[hp] = { ...o, history: [], unprotected: true, retry: true };
    else if (namesUnseen(o.raw)) objects[hp] = { ...o, history: [], retry: true };
    if (kind === "contact" && !hidden && state.readAs === undefined && unfoldLines(o.raw).includes("\\;")) plain.push(hp);
  }
  return again({ ...state, readAs: later ? READ_WHILE_OFF : READ_AS, objects }, state.snapshot, plain);
}

/** Ob Vermerktes auf der Liste des Servers steht und noch einmal geholt werden müsste. */
export const rereadDue = (state: CollectionState): string[] => Object.entries(state.objects).filter(([hp, o]) => o.retry === true && state.snapshot.etags[hp] !== undefined).map(([hp]) => hp);
/** Holt das Vermerkte neu, ohne Änderung am Server. Erst rufen, wenn der Pseudonymizer antwortet: sonst käme in „Wenn verfügbar“ Klartext. */
export const rereadMarked = (state: CollectionState, snapshot: SyncSnapshot): { snapshot: SyncSnapshot; state: CollectionState } => again(state, snapshot, rereadDue(state));

/** Was nur neu gelesen wurde und noch nicht erledigt ist, weil eine seiner Notizen scheiterte, behält den Vermerk (`marked`: der Stand mit den Vermerken dieses Laufs). Der Rohtext ist dann schon ersetzt, aber ohne
 *  Vermerk gälte der nächste Lauf als gewöhnlicher Abruf, und eine von Hand gelöschte Notiz derselben Serie entstünde neu. */
export function keepMarks(state: CollectionState, marked: CollectionState, reread: ReadonlySet<string>): CollectionState {
  const open = [...reread].filter((hp) => state.snapshot.etags[hp] === "*" && state.objects[hp] !== undefined && marked.objects[hp]?.retry === true);
  return open.length === 0 ? state : { ...state, objects: { ...state.objects, ...Object.fromEntries(open.map((hp) => [hp, { ...state.objects[hp]!, retry: true as const }])) } };
}

/** Wie beim Neuaufbau bleibt eine von Hand geänderte Notiz stehen und wird gemeldet (`rebuildOpen`): am Server hat sich ja nichts geändert. */
function again(state: CollectionState, snapshot: SyncSnapshot, hrefs: readonly string[]): { snapshot: SyncSnapshot; state: CollectionState } {
  const listed = hrefs.filter((hp) => snapshot.etags[hp] !== undefined);
  if (listed.length === 0) return { snapshot, state };
  return forced({ ...state, rebuildOpen: [...new Set([...(state.rebuildOpen ?? []), ...listed])] }, { ...snapshot, etags: { ...snapshot.etags, ...Object.fromEntries(listed.map((hp) => [hp, "*"])) } });
}

const daysOf = (range: Window): string => `${range.start.toISOString().slice(0, 10)}/${range.end.toISOString().slice(0, 10)}`;

/** Rückt der Zeitraum weiter (jeden Tag, oder weil jemand ihn umstellt), muss der Kalender neu gelistet werden, auch wenn sein ctag gleich blieb: sonst bekäme ein Termin, der jetzt hineinfällt, nie eine Notiz, und
 *  einer, der hinausfällt, bliebe stehen. Ohne `range` (Kontakte, Aufgaben) gibt es keinen Zeitraum am Server. */
export function rewindowSnapshot(state: CollectionState, snapshot: SyncSnapshot, range: Window | undefined): { snapshot: SyncSnapshot; state: CollectionState } {
  const key = range && daysOf(range);
  if (state.windowKey === key) return { snapshot, state };
  const { windowKey: _w, ...rest } = state;
  return key === undefined ? { snapshot, state: rest } : forced({ ...rest, windowKey: key }, snapshot);
}

/** Zeitraum-Marke der aufgelösten Serien. Ändert sie sich, müssen die Serien neu vom Server kommen, auch ohne Serveränderung. */
export function expandKeyOf(col: CollectionConfig, range: Window): string | undefined {
  return col.expandSeries && !col.skipRecurring ? daysOf(range) : undefined;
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
