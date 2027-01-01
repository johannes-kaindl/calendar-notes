// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/state/collection-state.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { SyncSnapshot } from "../dav/sync";
import type { FmVal } from "../mirror/profile";

export interface ObjectNoteState {
  path: string;
  written: Record<string, FmVal>;
  hash: string;
  /** Notiz eines einzelnen Vorkommens einer aufgelösten Serie: aus ihr wirken keine Befehle (sie träfen die ganze Serie). */
  occurrence?: boolean;
  /** Leseweise und Prüfsumme des Rohtexts, mit dem der Eintrag zuletzt aufgenommen wurde (`stampRead`). Steht bei der Notiz, weil ein Gerät mit 0.18.0 am selben Stand `readAs` und Unbekanntes am Objekt fallen
   *  lässt, die Angaben zu einer Notiz aber nur dort ersetzt, wo es selbst etwas aufnimmt. */
  read?: string;
  /** Offene Entscheidungen: Felder, deren Handwert stehen blieb, obwohl der Server sie geändert hat. Der Serverwert steht in `written` (fehlt er dort, hat der Server
   *  das Feld entfernt), der Handwert in der Notiz; hier liegt keiner von beiden ein zweites Mal. */
  open?: string[];
  /** Felder, deren Notizwert stehen blieb, ohne dass feststeht, ob er von Hand kam oder ein überholter Serverwert ist. */
  unsure?: string[];
  /** Von Hand geleerte Angaben, zu denen im Fenster „Notiz behalten“ gewählt wurde: danach fragt niemand noch einmal. */
  emptied?: string[];
  /** Die beim Anlegen aus `{now}` und `{today}` der Vorlage eingesetzten Werte. */
  stamped?: Record<string, FmVal>;
  /** Der Rohtext ist geschützt, diese Notiz vielleicht noch nicht: Das Ersetzen der Klarnamen (`shieldNotes`) scheiterte oder konnte nicht laufen, der nächste Lauf versucht es wieder. */
  plain?: true;
}
export interface ObjectState {
  uid: string;
  etag: string;
  raw: string;
  notes: Record<string, ObjectNoteState>; // key "" = Master/Kontakt, key <recurrenceId> = Override-Notiz
  history: { etag: string; raw: string; at: string }[];
  /** `raw` ist Klartext, obwohl die Sammlung pseudonymisiert (Neuaufbau ohne Schutz), oder kann es sein: der gespeicherte Lesepfad lässt das Objekt aus. */
  unprotected?: true;
  /** Jeder Lauf mit bereitem Pseudonymizer versucht den Schutz noch einmal. `unprotected` ohne diese Marke: es fehlt eine Entscheidung, die der nächste Abgleich von Hand erfragt. */
  retry?: true;
  /** Der etag, mit dem der Termin zuletzt hinter den Zeitraum verlegt ankam. Tritt er unverändert wieder ein, entsteht eine von Hand gelöschte Notiz nicht neu. */
  left?: string;
}
export interface RunInfo {
  at: string;
  ok: boolean;
  error?: string;
  counts: { created: number; updated: number; skipped: number; archived: number; deleted: number; errors: number; filtered?: number; /** Warten auf den Pseudonymizer. */ waiting?: number; /** Davon die, die der Stand noch nicht kennt: Werkzeuge und Kommandozeile können sie nur zählen. */ unseen?: number };
  /** Nur bei Termin-Sammlungen: ganztaegig gegen mit Uhrzeit, nach dem Lauf ausgezaehlt (`countEventComposition`). */
  composition?: { allDay: number; timed: number };
}
export interface CollectionState {
  version: 1;
  source: string;
  snapshot: SyncSnapshot;
  objects: Record<string, ObjectState>; // hrefPath → state
  lastRun?: RunInfo;
  /** Objekte (`hrefPath`), die der Import-Filter gerade überspringt, und die Filterwerte, unter denen das gilt. */
  filtered?: string[];
  filterKey?: string;
  /** Objekte (href-Pfad), deren Neuaufbau am Schreiben gescheitert ist: der nächste Lauf holt sie nach. */
  rebuildOpen?: string[];
  /** Mit welcher Fassung des Schutzes die vorhandenen Notizen durchgesehen sind (`QUIET_AS`, `quietNotes`). */
  quietAs?: number;
  /** Zeitraum, für den die Serien zuletzt aufgelöst wurden (nur mit „Notiz je Vorkommen“). */
  expandKey?: string;
  /** Objekte (href-Pfad), denen eine Entscheidung fehlt und zu denen ein Abgleich von selbst schon Bescheid gesagt hat. */
  announced?: string[];
  /** Mit welcher Leseweise die Objekte aufgenommen sind (`READ_AS`, `markReread`). */
  readAs?: number;
  /** Der Text in Verweisen (`hidesCoded`) ist aufgenommen, wie er heute gelesen wird. Ein eigenes Feld statt einer höheren `READ_AS`: Ein zweites Gerät mit 0.18.1 läse sonst nach jedem Wechsel den ganzen Bestand neu. */
  codedRead?: true;
  /** Die Notizen, die kein Lauf mehr neu schreibt (vor dem Zeitraum, frühere Vorkommen), sind einmal auf Klarnamen durchgesehen: Bis 0.18.1 ersetzte der Schutz dort nur den gespeicherten Rohtext. */
  notesShielded?: true;
  /** Zeitraum, für den der Kalender zuletzt gelistet wurde (nur Termine). */
  windowKey?: string;
}
export const HISTORY_MAX = 10;
/** 1: Namen mit Komma, Semikolon, Rückstrich, einem anderen Zeichen am Rand oder einem Zusatz in Klammern, weitere Vornamen, der Spitzname und „Name, Vorname, Titel“ gehen auch im Rohtext durch die Erkennung, und der
 *  Kontaktleser liefert ein Semikolon ohne Rückstrich. Wer die Erkennung um eine Form erweitert, erhöht die Zahl. */
export const READ_AS = 1;

export function emptyState(source: string): CollectionState {
  return { version: 1, source, snapshot: { etags: {} }, objects: {}, readAs: READ_AS, codedRead: true, notesShielded: true };
}

export function upsertObject(
  s: CollectionState,
  hrefPath: string,
  o: { uid: string; etag: string; raw: string; written: Record<string, FmVal>; hash: string; notePath: string; recurrenceId?: string; occurrence?: boolean; open?: string[]; unsure?: string[]; emptied?: string[]; stamped?: Record<string, FmVal>; at: string },
): CollectionState {
  const prev = s.objects[hrefPath];
  // Ein Klartext-Stand kommt nicht in den Verlauf.
  const history = prev && prev.etag !== o.etag && !prev.unprotected && !prev.retry ? [{ etag: prev.etag, raw: prev.raw, at: o.at }, ...prev.history].slice(0, HISTORY_MAX) : (prev?.history ?? []);
  const notes = { ...(prev?.notes ?? {}), [o.recurrenceId ?? ""]: { path: o.notePath, written: { ...o.written }, hash: o.hash, ...(o.occurrence ? { occurrence: true } : {}), ...(o.open?.length ? { open: [...o.open] } : {}), ...(o.unsure?.length ? { unsure: [...o.unsure] } : {}), ...(o.emptied?.length ? { emptied: [...o.emptied] } : {}), ...(o.stamped ? { stamped: { ...o.stamped } } : {}) } };
  const next: ObjectState = { uid: o.uid, etag: o.etag, raw: o.raw, notes, history };
  return { ...s, objects: { ...s.objects, [hrefPath]: next } };
}
export function removeObject(s: CollectionState, hrefPath: string): CollectionState {
  const objects = { ...s.objects };
  delete objects[hrefPath];
  return { ...s, objects };
}
export function withSnapshot(s: CollectionState, snap: SyncSnapshot): CollectionState {
  return { ...s, snapshot: { ...snap, etags: { ...snap.etags } } };
}
export function withRun(s: CollectionState, run: RunInfo): CollectionState {
  return { ...s, lastRun: run };
}

interface LegacyObjectState {
  uid?: unknown; etag?: unknown; raw?: unknown;
  notePaths?: Record<string, string>;
  written?: Record<string, FmVal>;
  hash?: unknown;
  notes?: Record<string, ObjectNoteState>;
  history?: unknown;
  unprotected?: unknown;
  retry?: unknown;
  left?: unknown;
}

function withValidKeys(n: ObjectNoteState): ObjectNoteState {
  if (!n || typeof n !== "object" || (n.open === undefined && n.unsure === undefined && n.emptied === undefined)) return n;
  const { open, unsure, emptied, ...rest } = n;
  const keysOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []);
  return { ...rest, ...(keysOf(open).length > 0 ? { open: keysOf(open) } : {}), ...(keysOf(unsure).length > 0 ? { unsure: keysOf(unsure) } : {}), ...(keysOf(emptied).length > 0 ? { emptied: keysOf(emptied) } : {}) };
}

function migrateObject(o: LegacyObjectState): ObjectState {
  const uid = typeof o.uid === "string" ? o.uid : "";
  const etag = typeof o.etag === "string" ? o.etag : "";
  const raw = typeof o.raw === "string" ? o.raw : "";
  const history = Array.isArray(o.history) ? (o.history as ObjectState["history"]) : [];
  const unprotected = o.unprotected === true ? { unprotected: true as const } : {};
  const retry = o.retry === true ? { retry: true as const } : {};
  if (o.notes && typeof o.notes === "object") {
    const left = typeof o.left === "string" ? { left: o.left } : {};
    return { uid, etag, raw, notes: Object.fromEntries(Object.entries(o.notes).map(([rid, n]) => [rid, withValidKeys(n)])), history, ...unprotected, ...retry, ...left };
  }
  // altes Schema: notePaths + written + hash galten fuer alle Pfade gemeinsam
  const notePaths = o.notePaths && typeof o.notePaths === "object" ? o.notePaths : {};
  const written = o.written && typeof o.written === "object" ? o.written : {};
  const hash = typeof o.hash === "string" ? o.hash : "";
  const notes: Record<string, ObjectNoteState> = {};
  for (const [key, path] of Object.entries(notePaths)) notes[key] = { path, written, hash };
  return { uid, etag, raw, notes, history };
}

export function parseState(json: unknown, source: string): CollectionState {
  if (!json || typeof json !== "object") return emptyState(source);
  const j = json as Record<string, unknown>;
  if (j["version"] !== 1 || typeof j["source"] !== "string" || !j["objects"] || typeof j["objects"] !== "object" || !j["snapshot"] || typeof j["snapshot"] !== "object") {
    return emptyState(source);
  }
  const rawObjects = j["objects"] as Record<string, LegacyObjectState>;
  const objects: Record<string, ObjectState> = {};
  for (const [hp, o] of Object.entries(rawObjects)) {
    if (!o || typeof o !== "object") continue;
    objects[hp] = migrateObject(o);
  }
  return {
    version: 1,
    source,
    snapshot: j["snapshot"] as SyncSnapshot,
    objects,
    ...(j["lastRun"] ? { lastRun: j["lastRun"] as RunInfo } : {}),
    ...(Array.isArray(j["filtered"]) ? { filtered: j["filtered"].filter((h): h is string => typeof h === "string") } : {}),
    ...(typeof j["filterKey"] === "string" ? { filterKey: j["filterKey"] } : {}),
    ...(Array.isArray(j["rebuildOpen"]) ? { rebuildOpen: j["rebuildOpen"].filter((h): h is string => typeof h === "string") } : {}),
    ...(typeof j["quietAs"] === "number" ? { quietAs: j["quietAs"] } : {}),
    ...(typeof j["expandKey"] === "string" ? { expandKey: j["expandKey"] } : {}),
    ...(Array.isArray(j["announced"]) ? { announced: j["announced"].filter((h): h is string => typeof h === "string") } : {}),
    ...(typeof j["readAs"] === "number" ? { readAs: j["readAs"] } : {}),
    ...(j["codedRead"] === true ? { codedRead: true as const } : {}),
    ...(j["notesShielded"] === true ? { notesShielded: true as const } : {}),
    ...(typeof j["windowKey"] === "string" ? { windowKey: j["windowKey"] } : {}),
  };
}
