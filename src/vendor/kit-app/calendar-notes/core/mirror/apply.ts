// vendored from obsidian-kit@0.160.0, src/apps/calendar-notes/core/mirror/apply.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { SyncDelta } from "../dav/sync";
import { hrefPath } from "../dav/url";
import { parseContact, type ContactData } from "../ical";
import { parseEvents, type EventData } from "../ical";
import { parseTodos, type TodoData } from "../ical";
import { eventOccursWithin } from "../ical";
import { contactValues, eventValues, type AttendeeResolver } from "./fields";
import { BrokenZoneError, renderContactBlock, renderEventBlock } from "./body";
import { renderTodoBlock, todoInWindow, todoValues } from "./todo-values";
import { noteBasename, notePath } from "./filename";
import { firstFreeName } from "../../../../code-kit/filename-policy";
import { planUpsert, planRemoval, planArchive, type ExistingNote, type NotePlan } from "./plan";
import { fmKeyFor, type MappingProfile, type ProfileKind } from "./profile";
import type { Window } from "./window";
import { upsertObject, removeObject, withSnapshot, type CollectionState, type RunInfo } from "../state/collection-state";
import { sha256HexUtf8 } from "../../../../code-kit/sha256";
import { assertNever } from "./kind";
import { errorMessage } from "../../../../code-kit/error-message";
import type { ProtectedItems, ProtectedRaw } from "../transform/protect-delta";

export interface NoteLookup {
  byUid(uid: string, source: string, recurrenceId?: string): ExistingNote | undefined;
  byPath(path: string): ExistingNote | undefined;
  exists(path: string): boolean;
  hasBacklinks(path: string): boolean;
}
export interface ApplyInput {
  profile: MappingProfile;
  source: string;
  delta: SyncDelta;
  state: CollectionState;
  lookup: NoteLookup;
  now: Date;
  timeWindow?: Window;
  resolveAttendee?: AttendeeResolver;
  /**
   * Die pseudonymisierten Daten je Notiz (Vorlauf `protectDelta`, Welle 48): Werte, Block und Dateiname leiten sich aus ihnen ab, nicht aus dem Original.
   * Ein Eintrag fehlt nur, wenn der Schalter aus ist; dann gilt das Original wie bisher. Im geschützten Fall werden Teilnehmer nicht zu Kontakt-Links aufgelöst
   * (die Kontaktnotizen tragen dort die ersetzte Form, der Abgleich über die Mailadresse fände sie nicht).
   */
  protect?: ProtectedItems;
  /** Der ersetzte Rohtext je Objekt (`hrefPath`): der Zustand legt ihn statt des Klartexts ab (`raw` und Verlauf). */
  protectRaw?: ProtectedRaw;
  /**
   * „Diese UID gehoert zu dieser bereits vorhandenen Notiz."
   *
   * Der Weg fuer eine im Vault entstandene Aufgabe, die gerade erst auf den Server geschrieben
   * wurde: sie traegt noch keine `dav_uid`, `byUid` findet sie also nicht — ohne diesen Hinweis
   * entstuende eine zweite Notiz daneben (s. `CommandPlan.claimsNote`). Der Hinweis gilt fuer
   * genau eine UID; alles andere laeuft weiter ueber `byUid`.
   */
  claim?: { path: string; uid: string };
}
export interface ApplyResult {
  plans: NotePlan[];
  /** Das Objekt (`hrefPath`), aus dem ein Plan entstand: fuer den Fall, dass sein Schreiben scheitert (`keepFailed`). */
  origin: Map<NotePlan, string>;
  state: CollectionState;
  errors: { href: string; message: string }[];
  counts: RunInfo["counts"];
}

function freePath(profile: MappingProfile, base: string, uid: string, lookup: NoteLookup, taken: Set<string>): string {
  // Zählung " (n).md" bis 99, danach ein Hash der UID statt einer Zahl (onExhausted).
  return firstFreeName(notePath(profile, base), "file", (p) => lookup.exists(p) || taken.has(p), {
    style: "paren",
    limit: 99,
    onExhausted: () => notePath(profile, `${base} ${sha256HexUtf8(uid).slice(-6)}`),
  });
}

interface Item {
  data: ContactData | EventData | TodoData;
  uid: string;
  recurrenceId?: string;
  values: ReturnType<typeof contactValues>;
  block: string;
}

/** Boolescher Ausdruck, deshalb vom Compiler NICHT als Fallunterscheidung erkannt — die
 *  Erschoepfung steht hier von Hand (Task 4 hat diese beiden Stellen bewusst offen gelassen). */
export function objectInWindow(kind: ProfileKind, raw: string, w: Window | undefined): boolean {
  if (!w) return true;
  if (kind === "contact") return true;
  if (kind === "event") return eventOccursWithin(raw, w.start, w.end);
  if (kind === "todo") return parseTodos(raw).some((t) => todoInWindow(t, w));
  return assertNever(kind, "Zeitfenster");
}

export function applyDelta(i: ApplyInput): ApplyResult {
  const plans: NotePlan[] = [];
  const errors: ApplyResult["errors"] = [];
  const counts: RunInfo["counts"] = { created: 0, updated: 0, skipped: 0, archived: 0, deleted: 0, errors: 0 };
  let state = i.state;
  const taken = new Set<string>();
  const erroredHps = new Set<string>();
  const at = i.now.toISOString();
  const origin = new Map<NotePlan, string>();
  const push = (pl: NotePlan, hp: string): void => {
    plans.push(pl);
    origin.set(pl, hp);
    if (pl.op === "create") counts.created++;
    else if (pl.op === "update") counts.updated++;
    else if (pl.op === "skip") counts.skipped++;
    else if (pl.op === "archive") counts.archived++;
    else counts.deleted++;
  };

  const kind = i.profile.kind;
  for (const obj of i.delta.changed) {
    const hp = hrefPath(obj.href);
    try {
      const items: Item[] = [];
      if (kind === "contact") {
        const c = (i.protect?.get(hp)?.get("") as ContactData | undefined) ?? parseContact(obj.data);
        items.push({ data: c, uid: c.uid, values: contactValues(c), block: renderContactBlock(c) });
      } else if (kind === "event") {
        for (const e0 of parseEvents(obj.data)) {
          const shielded = i.protect?.get(hp)?.get(e0.recurrenceId ?? "") as EventData | undefined;
          const e = shielded ?? e0;
          items.push({ data: e, uid: e.uid, ...(e.recurrenceId ? { recurrenceId: e.recurrenceId } : {}), values: eventValues(e, { resolveAttendee: shielded ? undefined : i.resolveAttendee, attendeeLinks: i.profile.attendeeLinks, externAttendees: fmKeyFor(i.profile, "attendees_extern") !== null }), block: renderEventBlock(e) });
        }
      } else if (kind === "todo") {
        for (const td of parseTodos(obj.data)) {
          items.push({ data: td, uid: td.uid, values: todoValues(td, i.profile), block: renderTodoBlock(td) });
        }
      } else {
        assertNever(kind, "Notiz-Plan");
      }
      const inWindow = objectInWindow(kind, obj.data, i.timeWindow);
      for (const it of items) {
        const rid = it.recurrenceId ?? "";
        // Der Anspruch greift nur fuer die genannte UID und nur, wenn `byUid` nichts findet:
        // eine bereits gespiegelte Notiz gewinnt immer gegen ihn.
        const existing = i.lookup.byUid(it.uid, i.source, it.recurrenceId)
          ?? (i.claim && i.claim.uid === it.uid && it.recurrenceId === undefined ? i.lookup.byPath(i.claim.path) : undefined);
        if (!inWindow) {
          if (existing) push(planArchive(i.profile, existing), hp);
          continue;
        }
        const path = existing?.path ?? freePath(i.profile, noteBasename(i.profile, it.data), it.uid, i.lookup, taken);
        taken.add(path);
        const prevNote = state.objects[hp]?.notes[rid];
        const prevWritten = prevNote?.written;
        // Eine Adoption legt den State mit `hash: ""` an; solange der erste Abgleich noch aussteht, gewinnt die Notiz.
        const firstAfterAdoption = existing !== undefined && prevNote !== undefined && prevNote.hash === "";
        let pl: NotePlan;
        try {
          pl = planUpsert({
            profile: i.profile,
            source: i.source,
            uid: it.uid,
            ...(it.recurrenceId ? { recurrenceId: it.recurrenceId } : {}),
            etag: obj.etag,
            values: it.values,
            block: it.block,
            path,
            ...(existing ? { existing } : {}),
            ...(prevWritten ? { prevWritten } : {}),
            state: "live",
            now: i.now,
            ...(firstAfterAdoption ? { firstAfterAdoption } : {}),
          });
        } catch (e) {
          // Beschaedigte Zone: diese Notiz wird nicht geschrieben (kein Plan, kein neuer etag), alle anderen laufen weiter.
          if (!(e instanceof BrokenZoneError)) throw e;
          errors.push({ href: obj.href, message: `${path}: ${e.message}` });
          counts.errors++;
          erroredHps.add(hp);
          continue;
        }
        push(pl, hp);
        const written = pl.op === "create" || pl.op === "update" ? pl.written : (pl.op === "skip" && pl.written) || (state.objects[hp]?.notes[rid]?.written ?? {});
        const hash = pl.op === "create" || pl.op === "update" ? pl.hash : (pl.op === "skip" && pl.hash) || (state.objects[hp]?.notes[rid]?.hash ?? "");
        state = upsertObject(state, hp, { uid: it.uid, etag: obj.etag, raw: i.protectRaw?.get(hp) ?? obj.data, written, hash, notePath: pl.path, ...(it.recurrenceId ? { recurrenceId: it.recurrenceId } : {}), at });
      }
    } catch (e) {
      errors.push({ href: obj.href, message: errorMessage(e) });
      counts.errors++;
      // Objekt bleibt kaputt/unlesbar: kein neuer etag uebernommen, damit der naechste Lauf es
      // wieder als geaendert erkennt und erneut versucht statt es als erledigt zu betrachten.
      erroredHps.add(hp);
    }
  }
  for (const href of i.delta.deleted) {
    const hp = hrefPath(href);
    const os = state.objects[hp];
    if (!os) continue;
    for (const n of Object.values(os.notes)) {
      if (taken.has(n.path)) continue; // gleiche UID unter neuem href: die Notiz gehört schon dem geänderten Objekt
      const note = i.lookup.byPath(n.path);
      if (note) push(planRemoval(i.profile, note, { hasBacklinks: i.lookup.hasBacklinks(n.path) }), hp);
      else { errors.push({ href, message: `Notiz nicht auffindbar: ${n.path}` }); counts.errors++; }
    }
    state = removeObject(state, hp);
  }
  // Objekt bleibt bei echtem "nur aus dem Fenster gewandert" unveraendert im State (nicht per
  // upsertObject aktualisiert): das Fenster wandert vorwaerts, der naechste sync-token-/etag-Diff
  // liest den Stand aus `snapshot.etags`, nicht aus `state.objects[hp]` — hier wird nur archiviert,
  // nicht der Delta-Quellwert nachgezogen.
  //
  // ABER: unter der Kalender-Strategie (etag-diff MIT Fenster, s. `syncCollection` in
  // `src/core/dav/sync.ts`) meldet `outOfWindow` per M1-Ruling JEDEN href, der in der gefensterten
  // Server-Listing-Antwort fehlt — das trifft sowohl auf "aus dem Fenster gewandert" als auch auf
  // "vom Server geloescht, waehrend das Objekt noch im Fenster liegt" zu. Nur der gespeicherte
  // `raw`-Stand kann die beiden unterscheiden: liegt das zuletzt bekannte Ereignis noch im Fenster,
  // war es eine echte Loeschung (Server haette es sonst weiterhin in der Listing-Antwort gezeigt) —
  // dann gilt dieselbe Klassifikation wie `i.delta.deleted` oben (inkl. `byPath` undefined → Fehler).
  for (const href of i.delta.outOfWindow) {
    const hp = hrefPath(href);
    const os = state.objects[hp];
    if (!os) continue;
    const stillInWindow = i.timeWindow !== undefined && objectInWindow(kind, os.raw, i.timeWindow);
    if (stillInWindow) {
      for (const n of Object.values(os.notes)) {
        if (taken.has(n.path)) continue;
        const note = i.lookup.byPath(n.path);
        if (note) push(planRemoval(i.profile, note, { hasBacklinks: i.lookup.hasBacklinks(n.path) }), hp);
        else { errors.push({ href, message: `Notiz nicht auffindbar: ${n.path}` }); counts.errors++; }
      }
      state = removeObject(state, hp);
      continue;
    }
    for (const n of Object.values(os.notes)) {
      if (taken.has(n.path)) continue; // gleiche UID unter neuem href: die Notiz gehört schon dem geänderten Objekt
      const note = i.lookup.byPath(n.path);
      if (note) push(planArchive(i.profile, note), hp);
      else { errors.push({ href, message: `Notiz nicht auffindbar: ${n.path}` }); counts.errors++; }
    }
  }
  const snapshot = { ...i.delta.snapshot, etags: { ...i.delta.snapshot.etags } };
  for (const hp of erroredHps) {
    const prevEtag = i.state.snapshot.etags[hp];
    if (prevEtag !== undefined) snapshot.etags[hp] = prevEtag;
    else delete snapshot.etags[hp];
  }
  state = withSnapshot(state, snapshot);
  return { plans, origin, state, errors, counts };
}
