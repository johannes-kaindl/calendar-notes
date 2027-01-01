// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/mirror/apply.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { SyncDelta } from "../dav/sync";
import { hrefPath } from "../dav/url";
import { parseContact, type ContactData } from "../ical";
import { parseEvents, type EventData } from "../ical";
import { parseTodos, type TodoData } from "../ical";
import { eventOccursWithin } from "../ical";
import { contactValues, eventValues, toFrontmatter, type AttendeeResolver, type ManagedValues } from "./fields";
import { fmEquals } from "./hash";
import { type HandValueMode, type ServerMove } from "./hand-value";
import { BrokenZoneError, renderContactBlock, renderEventBlock } from "./body";
import { renderTodoBlock, todoInWindow, todoValues } from "./todo-values";
import { noteBasename, notePath } from "./filename";
import { firstFreeName } from "../../../../code-kit/filename-policy";
import { planUpsert, planRemoval, planArchive, type ExistingNote, type NotePlan } from "./plan";
import { fmKeyFor, mirroredKeys, seriesProfile, type FmVal, type MappingProfile, type ProfileKind } from "./profile";
import { DAY, type Window } from "./window";
import { upsertObject, removeObject, withSnapshot, type CollectionState, type ObjectState, type RunInfo } from "../state/collection-state";
import { findPlaceholders } from "../../../../code-kit/placeholder";
import { sha256HexUtf8 } from "../../../../code-kit/sha256";
import { assertNever } from "./kind";
import { dataLine, unfoldLines } from "../../../../kit/vcard-raw-shape";
import { noteFolder } from "./folder";
import { expandSeries, type Series } from "./occurrences";
import { errorMessage } from "../../../../code-kit/error-message";
import { unquietValue } from "../../../../kit/quiet-marks";
import { hasPlaceholder, sameButPlaceholders } from "../../../../kit/placeholder-names";
import { frontmatterList, wikilinkWithAlias } from "../../../../kit/frontmatter";
import { isWrittenValue } from "../../../../kit/written-value";
import type { ProtectedItems, ProtectedRaw } from "../transform/protect-delta";

export interface NoteLookup {
  byUid(uid: string, source: string, recurrenceId?: string): ExistingNote | undefined;
  byPath(path: string): ExistingNote | undefined;
  exists(path: string): boolean;
  hasBacklinks(path: string): boolean;
  /** Mehr als eine Notiz im Vault trägt diese Kennung (kopierte Notiz). */
  hasCopies?(uid: string, source: string, recurrenceId?: string): boolean;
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
   * Ein Eintrag fehlt nur, wenn der Schalter aus ist; dann gilt das Original wie bisher. Im geschützten Fall werden Teilnehmer nur über Platzhalter-Gleichheit auf
   * ersetzte Kontaktnotizen verlinkt.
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
  /** Was mit Handwerten geschieht (s. `planUpsert`); `server` auch dort, wo der Nutzer für eine Notiz ausdrücklich den Serverstand gewählt hat. */
  handValues?: HandValueMode;
  /** Der Lauf folgt auf ein Kommando, das genau dieses Objekt geändert hat: was sich gegenüber dem gespeicherten Rohtext unterscheidet, hat der Nutzer selbst gesetzt. */
  commanded?: boolean;
  /** Serien als Notiz je Vorkommen in diesem Zeitraum. `noCreate`: Objekte, zu denen der Import-Filter nichts Neues entstehen lässt. `windowOnly`: Objekte, die nur
   *  wegen des gewanderten Zeitraums neu geholt wurden; bei unverändertem ETag bleiben ihre vorhandenen (und von Hand gelöschten) Notizen, wie sie sind. */
  expand?: { range: Window; noCreate?: ReadonlySet<string>; windowOnly?: ReadonlySet<string> };
  /** Objekte, die nur mit der neuen Leseweise noch einmal kommen: bei unverändertem ETag entsteht eine von Hand gelöschte Notiz nicht neu. */
  reread?: ReadonlySet<string>;
  /** „Neu aufbauen“: auch gelöschte Notizen entstehen wieder (`ObjectState.left` gilt dann nicht). */
  rebuild?: boolean;
}
export interface ApplyResult {
  plans: NotePlan[];
  /** Die alte Kennung eines Plans, dessen Notiz mit der Serie zu einer neuen Zeit umzog: unter ihr stand der Stand vor diesem Lauf. */
  movedFrom: Map<NotePlan, string>;
  /** Das Objekt (`hrefPath`), aus dem ein Plan entstand: fuer den Fall, dass sein Schreiben scheitert (`keepFailed`). */
  origin: Map<NotePlan, string>;
  /** Objekte ohne Plan, die trotzdem erledigt sind: ihre Notiz ist gelöscht und bleibt es, nur der Stand wurde neu. */
  stateOnly: Set<string>;
  state: CollectionState;
  errors: { href: string; message: string }[];
  counts: RunInfo["counts"];
  /** Ein Objekt wurde nicht übernommen und behält seinen alten ETag: der Stand der Sammlung darf nicht vorrücken. */
  retry: boolean;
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
  /** Die Kennung, wie der Rohtext sie schreibt, wenn die der Serie anders lautet. */
  spelledRid?: string;
  /** Nur beim Pseudonymisieren: die unersetzten Werte. */
  plain?: ReturnType<typeof contactValues>;
  /** Die Werte sind pseudonymisiert. */
  shielded?: boolean;
}

/** Zeitpunkt einer Wiederholungs-Kennung, auf den Tag genau genug für die Frage „im Zeitraum?“ (eine Zonenzeit wird wie UTC gelesen). */
const instant = (iso: string): number => Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso.endsWith("Z") ? iso : `${iso}Z`);

/** Die Werte eines Termins. `shielded`: Verlinkt wird nur über Platzhalter-Gleichheit (die Teilnehmer-Adresse ist schon ersetzt), und nur auf eine Kontaktnotiz, deren Name selbst ersetzt ist:
 *  Eine Notiz aus der Zeit vor dem Schalter trägt den Klarnamen im Dateinamen, der Link schriebe ihn in den Termin. */
export function eventReader(profile: MappingProfile, resolve: AttendeeResolver | undefined): (e: EventData, shielded: boolean) => ReturnType<typeof eventValues> {
  const shieldedResolver: AttendeeResolver | undefined = resolve && ((email) => {
    const hit = resolve(email);
    return hit && findPlaceholders(hit.display ?? hit.path).length > 0 && findPlaceholders(hit.path).length > 0 ? hit : undefined;
  });
  return (e, shielded) => eventValues(e, { resolveAttendee: shielded ? shieldedResolver : resolve, attendeeLinks: profile.attendeeLinks, externAttendees: fmKeyFor(profile, "attendees_extern") !== null });
}

function withoutNote(state: CollectionState, hp: string, rid: string): CollectionState {
  const obj = state.objects[hp];
  if (!obj) return state;
  const notes = { ...obj.notes };
  delete notes[rid];
  return { ...state, objects: { ...state.objects, [hp]: { ...obj, notes } } };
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

/** Ein Zeitraum, in dem kein Termin liegt. */
const NEVER: Window = { start: new Date("0001-01-01T00:00:00Z"), end: new Date("0001-01-02T00:00:00Z") };
/** Die Zeilen, die bestimmen, wann ein Termin liegt. Ein Platzhalter in `GEO` oder `SEQUENCE` ändert daran nichts. */
const WHEN_LINE = /^(?:DTSTART|DTEND|DURATION|RRULE|EXRULE|RDATE|EXDATE|RECURRENCE-ID)[;:]/i;

/** Ob der gespeicherte Termin SICHER im Fenster liegt. `objectInWindow` sagt im Zweifel ja (unlesbares Datum, nicht berechenbare Serie), damit niemand Ungelesenes weglässt. Hier hängt am Ja das
 *  Löschen der Notiz, also gilt der Zweifel umgekehrt: was sich nicht lesen lässt, gilt nie als am Server gelöscht.
 *  Am Rand rechnen Server und Plugin verschieden (ein ganztägiger Termin nach UTC oder nach Ortszeit, ein Ende genau auf der Grenze): dort ist ein Termin eher gewandert, sicher ist erst, was einen Tag weiter innen liegt.
 *  Nur Termine werden nach Zeitraum abgeholt; für jede andere Art gibt es hier kein sicheres Ja. */
export function surelyInWindow(kind: ProfileKind, raw: string, range: Window | undefined): boolean {
  if (!range || kind !== "event") return false;
  const w: Window = { start: new Date(range.start.getTime() + DAY), end: new Date(range.end.getTime() - DAY) };
  try {
    if (!objectInWindow(kind, raw, w)) return false;
    if (unfoldLines(raw).split(/\r?\n/).some((line) => WHEN_LINE.test(line) && dataLine(line) === "unreadable")) return false;
    if (eventOccursWithin(raw, NEVER.start, NEVER.end)) return false;
    return !parseEvents(raw).some((e) => e.rrule !== undefined) || expandSeries(raw, w) !== undefined;
  } catch {
    return false;
  }
}

/** Die Notiz eines Zustandseintrags: am gespeicherten Pfad, wenn dort die Kennung passt; sonst vaultweit über die UID (verschoben oder umbenannt); eine Notiz ohne
 *  Kennung am Pfad gilt weiter als gemeint. Eine fremde Notiz, die inzwischen am alten Pfad liegt, wird nie angefasst. */
export function noteOfEntry(lookup: NoteLookup, profile: MappingProfile, source: string, wanted: string, rid: string, path: string): ExistingNote | undefined {
  const atPath = lookup.byPath(path);
  const uid = atPath?.frontmatter[profile.uidField];
  const src = atPath?.frontmatter[profile.sourceField];
  const unmarked = uid === undefined || uid === null || uid === "";
  // Auch die Wiederholungs-Kennung muss passen: am alten Pfad kann inzwischen ein anderes Vorkommen derselben Serie liegen.
  const marked = atPath?.frontmatter[profile.recurrenceIdField];
  const sameRid = (typeof marked === "string" ? marked : "") === rid;
  if (atPath && uid === unquietValue(wanted) && sameRid && (src === undefined || src === source)) return atPath;
  return lookup.byUid(wanted, source, rid === "" ? undefined : rid) ?? (unmarked ? atPath : undefined);
}

export function applyDelta(i: ApplyInput): ApplyResult {
  const plans: NotePlan[] = [];
  const errors: ApplyResult["errors"] = [];
  const counts: RunInfo["counts"] = { created: 0, updated: 0, skipped: 0, archived: 0, deleted: 0, errors: 0 };
  let state = i.state;
  const taken = new Set<string>();
  const erroredHps = new Set<string>();
  /** Termine, die der Server schon nennt und die hier noch vor dem Zeitraum liegen. */
  const ahead = new Set<string>();
  const at = i.now.toISOString();
  const origin = new Map<NotePlan, string>();
  const stateOnly = new Set<string>();
  const movedFrom = new Map<NotePlan, string>();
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
  /** Archivierte Vorkommen (vergangen, oder Schalter aus) überstehen das Löschen der Serie. */
  const pastOccurrence = (os: CollectionState["objects"][string], rid: string, note: ExistingNote): boolean => os.notes[rid]?.occurrence === true && note.frontmatter[i.profile.stateField] === "archived";
  const removal = (profile: MappingProfile, os: CollectionState["objects"][string], rid: string, note: ExistingNote): NotePlan => planRemoval(profile, note, {
    hasBacklinks: i.lookup.hasBacklinks(note.path),
    hasCopies: i.lookup.hasCopies?.(os.uid, i.source, rid === "" ? undefined : rid) === true,
    written: os.notes[rid]?.written ?? {},
    ...(os.notes[rid]?.stamped ? { stamped: os.notes[rid].stamped } : {}),
  });
  /** Die Notiz eines Vorkommens, die dem Stand voraus ist: Ein anderes Gerät oder ein Lauf, dessen Stand nicht mehr gespeichert wurde, hat sie schon auf eine Kennung umgeschrieben, die der Server
   *  inzwischen wieder verlegt hat. Sie liegt am gespeicherten Pfad und trägt eine Kennung desselben Tages, die zu keinem Vorkommen mehr gehört. Ohne sie entstünde eine zweite Notiz neben ihr. */
  const movedAhead = (os: ObjectState, from: string, items: readonly { recurrenceId?: string; spelledRid?: string }[]): ExistingNote | undefined => {
    const note = i.lookup.byPath(os.notes[from]!.path);
    const rid = note?.frontmatter[i.profile.recurrenceIdField];
    if (!note || note.frontmatter[i.profile.uidField] !== unquietValue(os.uid) || note.frontmatter[i.profile.sourceField] !== i.source || typeof rid !== "string" || rid.slice(0, 10) !== from.slice(0, 10)) return undefined;
    const taken = os.notes[rid] !== undefined || items.some((it) => it.recurrenceId === rid || it.spelledRid === rid);
    return taken ? undefined : note;
  };
  const noteOf = (os: CollectionState["objects"][string], rid: string, path: string): ExistingNote | undefined => noteOfEntry(i.lookup, i.profile, i.source, os.uid, rid, path);
  const eventValuesOf = eventReader(i.profile, i.resolveAttendee);
  /** Was ein Rohtext für diesen Eintrag ergibt; `undefined`, wenn er ihn nicht (lesbar) enthält. `from`: die Kennung, unter der das Vorkommen dort noch stand. */
  const valuesAt = (raw: string, it: Item, from: string | undefined, shielded = false): ManagedValues | undefined => {
    try {
      if (kind === "contact") return contactValues(parseContact(raw));
      if (kind === "todo") { const td = parseTodos(raw).find((x) => x.uid === it.uid); return td ? todoValues(td, i.profile) : undefined; }
      const all = parseEvents(raw);
      // Ein Vorkommen ohne eigenen Eintrag folgt der Serie.
      const e = (it.recurrenceId === undefined ? undefined : all.find((x) => x.recurrenceId !== undefined && [it.spelledRid, it.recurrenceId, from].includes(x.recurrenceId))) ?? all.find((x) => x.recurrenceId === undefined);
      return e ? eventValuesOf(e, shielded) : undefined;
    } catch {
      return undefined;
    }
  };
  /** Was der Server zwischen zwei Rohtexten an den Feldern eines Eintrags getan hat. Beide Seiten mit demselben Profil und derselben Kontaktauflösung und beide ersetzt oder beide im Klartext:
   *  sonst sähen eine neue Kontaktnotiz, eine geänderte Zuordnung und das Umschalten des Schutzes wie eine Serveränderung aus. */
  const movesSince = (old: string, hp: string, data: string, it: Item, from: string | undefined, profile: MappingProfile): ReadonlyMap<string, ServerMove> => {
    const safe = findPlaceholders(old).length > 0 ? i.protectRaw?.get(hp) : undefined;
    const [was, now] = [valuesAt(old, it, from, safe !== undefined), valuesAt(safe ?? data, it, undefined, safe !== undefined)];
    if (was === undefined || now === undefined) return new Map();
    const [a, b] = [toFrontmatter(was, profile).set, toFrontmatter(now, profile).set];
    const statusKey = profile.eventStatusMap ? fmKeyFor(profile, "status") : null;
    // Eine Liste, die der Server nur umstellt, sagt nichts Neues.
    const sorted = (v: FmVal | undefined): FmVal | undefined => (Array.isArray(v) ? v.map(String).sort() : v);
    // Ein Rohtext aus einer früheren Fassung kann an einer Stelle noch den Klarnamen tragen, wo jetzt ein Platzhalter steht: gleicht jedes Stück dem Serverwert, ersetzt oder unersetzt, hat der Server nichts geändert.
    const open = safe === undefined ? {} : toFrontmatter(valuesAt(data, it, undefined) ?? {}, profile).set;
    const pieces = (v: FmVal | undefined): unknown[] => (v === undefined ? [] : [v].flat());
    const leaked = (k: string): boolean => {
      const [then, today, plain] = [pieces(a[k]), pieces(b[k]), pieces(open[k])];
      return then.length > 0 && then.length === today.length && then.length === plain.length && then.every((v, n) => v === today[n] || v === plain[n]);
    };
    return new Map([...new Set([...Object.keys(a), ...Object.keys(b), ...(statusKey ? [statusKey] : [])])].map((k) => [k, fmEquals(sorted(a[k]), sorted(b[k])) || leaked(k) ? "unchanged" : (safe === undefined ? hasPlaceholder(a[k]) && !hasPlaceholder(b[k]) : sameButPlaceholders(a[k], b[k])) ? "unknown" : "changed"] as const));
  };
  /** Der Serverstand, aus dem die Notiz stammt: sie trägt sein ETag. Meist ist es der gespeicherte; hat ein anderes Gerät sie geschrieben oder kam eine ältere Fassung zurück, ist es ein anderer. */
  const baseOf = (hp: string, os: ObjectState | undefined, own: Record<string, FmVal>, note: ExistingNote, it: Item, from: string | undefined, profile: MappingProfile, etag: string, linked: (v: ManagedValues) => ManagedValues): { raw?: string; written: Record<string, FmVal>; astray?: true; stale?: ReadonlySet<string> } => {
    const known = os ? [{ etag: os.etag, raw: os.raw }, ...os.history] : [];
    const rawFor = (e: unknown): string | undefined => known.find((h) => h.etag === e && h.raw !== "")?.raw;
    const key = profile.etagField;
    const carried = note.frontmatter[key];
    const mine = rawFor(own[key]);
    if (typeof carried !== "string" || carried === "" || carried === own[key]) return { written: own, ...(mine !== undefined ? { raw: mine } : {}) };
    // Schon auf dem jetzigen Stand: jeder Unterschied kam danach von Hand. Bei „Nachfragen“ gilt trotzdem der eigene Stand, denn die Frage des anderen Geräts sieht hier niemand.
    if (carried === etag && i.handValues !== "ask") {
      const now: Record<string, FmVal> = { ...toFrontmatter(linked(it.values), profile).set, [key]: etag };
      // Ein Feld, das noch trägt, was dieses Gerät früher schrieb, hat das andere nicht als Serverwert erkannt. (Führt der Server ihn weiter, gleicht er ohnehin `now`.)
      const stale = new Set(mirroredKeys(profile).filter((k) => own[k] !== undefined && isWrittenValue(note.frontmatter[k], own[k])));
      return { written: now, ...(stale.size > 0 ? { stale } : {}) };
    }
    // Trägt sie schon das jetzige und kennt der Stand es nur aus einem halb geschriebenen Lauf (`keepFailed`), ist das kein älterer Stand: was der Server änderte, wäre damit nie gefragt.
    const older = carried === etag && os !== undefined && os.etag !== etag ? undefined : rawFor(carried);
    // Aus einem ersetzten Rohtext lassen sich die geschriebenen Werte nicht genau zurückrechnen.
    const values = older !== undefined && findPlaceholders(older).length === 0 ? valuesAt(older, it, from) : undefined;
    // Die Notiz einer aufgelösten Serie trägt keine Zeit, auch wenn der Rohtext eine nennt.
    if (values) return { written: { ...toFrontmatter(linked(kind === "event" && it.values["start"] === null ? { ...values, start: null, end: null, allday: null, tzid: null } : values), profile).set, [key]: carried }, raw: older! };
    return { written: own, ...(mine !== undefined ? { raw: mine } : {}), ...(carried === etag ? {} : { astray: true as const }) };
  };
  /** Gleiche Kennung unter neuem Pfad: der Stand liegt noch beim alten, der in diesem Lauf entfällt. */
  const replaced = new Map([...i.delta.deleted, ...i.delta.outOfWindow].flatMap((href) => { const o = i.state.objects[hrefPath(href)]; return o ? [[o.uid, o] as const] : []; }));
  // Nur was der Nutzer reparieren kann (unlesbares Frontmatter, beschädigte Zone); ein kaputtes Serverobjekt darf den Stand nicht festhalten.
  let retry = false;
  for (const obj of i.delta.changed) {
    const hp = hrefPath(obj.href);
    try {
      const items: Item[] = [];
      /** Nur beim Pseudonymisieren: der Titel der Serien-Notiz im Klartext, für den Serien-Link der Vorkommen. */
      let plainSeriesTitle: string | undefined;
      let series: Series | undefined;
      let tooMany = false;
      let profile = i.profile;
      if (kind === "contact") {
        const shielded = i.protect?.get(hp)?.get("") as ContactData | undefined;
        const c = shielded ?? parseContact(obj.data);
        items.push({ data: c, uid: c.uid, values: contactValues(c), block: renderContactBlock(c), ...(shielded ? { shielded: true, plain: contactValues(parseContact(obj.data)) } : {}) });
      } else if (kind === "event") {
        for (const e0 of parseEvents(obj.data)) {
          const shielded = i.protect?.get(hp)?.get(e0.recurrenceId ?? "") as EventData | undefined;
          const e = shielded ?? e0;
          items.push({ data: e, uid: e.uid, ...(e.recurrenceId ? { recurrenceId: e.recurrenceId } : {}), values: eventValuesOf(e, shielded !== undefined), block: renderEventBlock(e), ...(shielded ? { shielded: true, plain: eventValuesOf(e0, false) } : {}) });
        }
        const expanded = i.expand ? expandSeries(obj.data, i.expand.range) : undefined;
        if (expanded === "too-many") {
          tooMany = true;
          errors.push({ href: obj.href, message: "too many occurrences in the synced time range; the series stays one note" });
          counts.errors++;
        } else if (expanded) {
          series = expanded;
          profile = seriesProfile(i.profile);
          const at0 = items.findIndex((it) => it.recurrenceId === undefined);
          const masterItem = items[at0]!;
          const data = masterItem.data as EventData;
          const shielded = i.protect?.get(hp)?.get("") !== undefined;
          const clearMaster = shielded ? parseEvents(obj.data).find((e) => e.recurrenceId === undefined) : undefined;
          plainSeriesTitle = clearMaster?.summary;
          for (const o of series.inWindow) {
            const at = { start: o.start, end: o.end, recurrenceId: o.rid, rrule: undefined, exdates: [] };
            const one: EventData = { ...data, ...at };
            const clear = shielded ? clearMaster : undefined;
            items.push({ data: one, uid: one.uid, recurrenceId: o.rid, values: eventValuesOf(one, shielded), block: renderEventBlock(one), ...(shielded ? { shielded } : {}), ...(clear ? { plain: eventValuesOf({ ...clear, ...at }, false) } : {}) });
          }
          // Die Serien-Notiz trägt die Regel, keinen Termin: ohne Beginn steht sie an keinem Tag doppelt neben dem ersten Vorkommen. Sie kommt zuerst (Ziel der Links).
          items.splice(at0, 1);
          items.unshift({ ...masterItem, data: { ...data, start: "", end: undefined }, values: { ...masterItem.values, start: null, end: null, allday: null, tzid: null } });
        }
      } else if (kind === "todo") {
        // Mehrere VTODO einer Kennung (wiederkehrend mit Ausnahme) treffen dieselbe Notiz: es gilt der erste, wie beim Zurückschreiben (`primaryTodo`).
        for (const td of parseTodos(obj.data)) if (!items.some((it) => it.uid === td.uid)) items.push({ data: td, uid: td.uid, values: todoValues(td, i.profile), block: renderTodoBlock(td) });
      } else {
        assertNever(kind, "Notiz-Plan");
      }
      // Eine Ausnahme in anderer Schreibweise (UTC bei einer Serie mit TZID) meint dasselbe Vorkommen: die Kennung der Serie gilt.
      const aliases = new Map<string, string>();
      for (const it of items) {
        const canonical = it.recurrenceId === undefined ? undefined : series?.rids.get(it.recurrenceId);
        if (canonical === undefined) continue;
        aliases.set(canonical, it.recurrenceId!);
        it.spelledRid = it.recurrenceId!;
        it.recurrenceId = canonical;
      }
      // Vorkommen, deren Zeit sich verschoben hat (Serie später, Ausnahme anders geschrieben): die Notiz zieht zur neuen Kennung um, statt weggelegt zu werden. Neue Kennung → alte.
      const moved = new Map<string, string>();
      const stored = state.objects[hp];
      if (series && stored) {
        const present = new Set(items.map((it) => it.recurrenceId ?? ""));
        const free = (rid: string): boolean => rid !== "" && !stored.notes[rid] && !moved.has(rid) && i.lookup.byUid(stored.uid, i.source, rid) === undefined;
        for (const [to, from] of aliases) if (stored.notes[from] && free(to)) moved.set(to, from);
        for (const old of Object.keys(stored.notes)) {
          // Schon über die Schreibweise vergeben: eine Notiz zieht nur einmal um.
          if (old === "" || !stored.notes[old]!.occurrence || present.has(old) || series.all.has(old) || [...moved.values()].includes(old)) continue;
          const sameDay = [...present].filter((rid) => rid.slice(0, 10) === old.slice(0, 10) && free(rid));
          if (sameDay.length === 1) moved.set(sameDay[0]!, old);
        }
      }
      const inWindow = objectInWindow(kind, obj.data, i.timeWindow);
      // Der Server nennt einen Termin schon, der hier erst morgen in den Zeitraum fällt (er rechnet einen ganzen Tag in der Zone des Kalenders). Mit seinem etag gälte er als erledigt und bekäme nie eine Notiz.
      if (kind === "event" && !inWindow && i.timeWindow && objectInWindow(kind, obj.data, { start: i.timeWindow.end, end: new Date(8.64e15) })) ahead.add(hp);
      let seriesLink: string | undefined;
      const sameEtag = i.state.objects[hp]?.etag === obj.etag;
      const keep = i.expand?.windowOnly?.has(hp) === true && sameEtag;
      const onlyReread = i.reread?.has(hp) === true && sameEtag;
      for (const it of items) {
        const rid = it.recurrenceId ?? "";
        // Der Anspruch greift nur fuer die genannte UID und nur, wenn `byUid` nichts findet:
        // eine bereits gespiegelte Notiz gewinnt immer gegen ihn.
        const from = moved.get(rid);
        const existing = i.lookup.byUid(it.uid, i.source, it.recurrenceId)
          ?? (from !== undefined ? noteOf(stored!, from, stored!.notes[from]!.path) ?? movedAhead(stored!, from, items) : undefined)
          ?? (i.claim && i.claim.uid === it.uid && it.recurrenceId === undefined ? i.lookup.byPath(i.claim.path) : undefined);
        if (!inWindow) {
          if (existing) push(planArchive(i.profile, existing), hp);
          const os = state.objects[hp];
          if (kind === "event" && os) state = { ...state, objects: { ...state.objects, [hp]: { ...os, left: obj.etag } } };
          continue;
        }
        const stand = i.state.objects[hp] ?? replaced.get(it.uid);
        const prevNote = state.objects[hp]?.notes[from ?? rid] ?? (i.state.objects[hp] ? undefined : stand?.notes[rid]);
        // Unlesbares Frontmatter sieht wie keines aus: die Notiz am gespeicherten Pfad bleibt, sonst entstünde bei jeder Serveränderung eine zweite.
        const stuck = !existing && prevNote ? i.lookup.byPath(prevNote.path) : undefined;
        if (stuck && Object.keys(stuck.frontmatter).length === 0 && /^\uFEFF?---\r?\n/.test(stuck.raw ?? "")) {
          retry = true;
          errors.push({ href: obj.href, message: `${stuck.path}: unreadable frontmatter, note left alone` });
          counts.errors++;
          erroredHps.add(hp);
          continue;
        }
        const occurrence = series !== undefined && rid !== "";
        // Ausnahme vor dem Zeitraum: wie ein vergangenes Vorkommen behandeln (unten archivieren), nichts neu anlegen.
        if (occurrence && instant((it.data as EventData).start) < i.expand!.range.start.getTime()) {
          // Mit neuer Kennung wird auch eine schon archivierte Notiz geschrieben, sonst behielte sie die alte und bekäme später eine zweite neben sich.
          const archive = !existing ? undefined
            : existing.frontmatter[profile.stateField] !== "archived" ? planArchive(profile, existing)
            : from !== undefined ? { op: "archive" as const, path: existing.path, uid: it.uid, set: { [profile.stateField]: "archived" } } : undefined;
          // Die Notiz zieht zur neuen Kennung um (Notiz und Zustand), sonst gälte der alte Eintrag unten als entfallen.
          if (prevNote) {
            if (archive?.op === "archive" && from !== undefined) archive.set[profile.recurrenceIdField] = rid;
            const os = state.objects[hp]!;
            state = { ...state, objects: { ...state.objects, [hp]: { ...os, notes: { ...os.notes, [rid]: { ...prevNote, occurrence: true } } } } };
            if (from !== undefined) state = withoutNote(state, hp, from);
          }
          if (archive) push(archive, hp);
          continue;
        }
        if (series && !existing && i.expand?.noCreate?.has(hp) && !prevNote) continue;
        const sameAsLeft = !i.rebuild && i.state.objects[hp]?.left === obj.etag;
        const deleted = (onlyReread || sameAsLeft) && !existing && prevNote !== undefined;
        const path = existing?.path ?? (keep || deleted ? prevNote?.path : undefined) ?? freePath({ ...profile, folder: noteFolder(profile, it.data, it.values) }, noteBasename(profile, it.data), it.uid, i.lookup, taken);
        taken.add(path);
        if (series && rid === "") seriesLink = wikilinkWithAlias(path, (it.data as EventData).summary);
        // Ein Vorkommen, dessen Notiz beim letzten Mal nicht geschrieben werden konnte (beschädigte Zone), trägt noch den älteren Stand und ist fällig.
        if (keep && prevNote && (prevNote.hash === "" || prevNote.written[profile.etagField] === obj.etag)) {
          // Nichts schreiben, aber den Pfad einer verschobenen Notiz nachführen.
          const os = state.objects[hp]!;
          // Zog das Vorkommen in diesem Lauf noch nicht um (ein Neuaufbau hat die Notiz verschont), bleibt ihr Stand unter der alten Kennung.
          if (existing && existing.path !== prevNote.path) state = { ...state, objects: { ...state.objects, [hp]: { ...os, notes: { ...os.notes, [from ?? rid]: { ...prevNote, path: existing.path } } } } };
          continue;
        }
        if (deleted) {
          // Nur der Stand wird neu: Rohtext mit Platzhaltern, und die alten Werte der Notiz (vielleicht mit Klarnamen) entfallen.
          state = upsertObject(state, hp, { uid: it.uid, etag: obj.etag, raw: i.protectRaw?.get(hp) ?? obj.data, written: {}, hash: "", notePath: path, ...(it.recurrenceId ? { recurrenceId: it.recurrenceId } : {}), ...(occurrence ? { occurrence: true } : {}), at });
          if (from !== undefined) state = withoutNote(state, hp, from);
          stateOnly.add(hp);
          continue;
        }
        // Die Notiz gewinnt, solange der erste Abgleich aussteht: nach einer Adoption (State mit `hash: ""`) und ohne jeden Eintrag, denn der Stand liegt je Gerät
        // und wird nicht synchronisiert (weiteres Gerät, verlorener State-Ordner). Ohne Vergleichsstand ist nicht zu unterscheiden, was am Feld von Hand kam.
        const link = occurrence ? seriesLink : undefined;
        const linked = (v: ManagedValues): ManagedValues => (link ? { ...v, series: link } : v);
        const firstSync = existing !== undefined && (prevNote === undefined || prevNote.hash === "");
        const oldRaw = stand?.raw;
        const previousValues = firstSync && prevNote && oldRaw && oldRaw !== obj.data ? valuesAt(oldRaw, it, from) : undefined;
        const base = existing && prevNote && !firstSync ? baseOf(hp, stand, prevNote.written, existing, it, from, profile, obj.etag, linked) : undefined;
        const prevWritten = base?.written ?? prevNote?.written;
        let moves: ReadonlyMap<string, ServerMove> | undefined;
        const baseRaw = base?.raw;
        // Derselbe ETag wie beim Stand der Notiz: am Server hat sich nichts getan. Der Eintrag kommt nur neu, um geschützt zu werden, und sein alter Rohtext kann Klarnamen tragen, wo jetzt Platzhalter stehen.
        const untouched = baseRaw !== undefined && baseRaw === stand?.raw && stand.etag === obj.etag;
        const serverMove = baseRaw ? (key: string): ServerMove | undefined => (untouched ? "unchanged" : (moves ??= movesSince(baseRaw, hp, obj.data, it, from, profile)).get(key)) : undefined;
        let then: Record<string, FmVal> | undefined;
        const renewed = baseRaw ? (key: string): FmVal | undefined => (then ??= toFrontmatter(linked(valuesAt(baseRaw, it, from, findPlaceholders(baseRaw).length > 0 && i.protectRaw?.has(hp) === true) ?? {}), profile).set)[key] : undefined;
        const commanded = i.commanded && oldRaw ? new Set([...movesSince(oldRaw, hp, obj.data, it, from, profile)].filter(([, m]) => m !== "unchanged").map(([k]) => k)) : undefined;
        const newlyShielded = it.shielded === true && baseRaw !== undefined && findPlaceholders(baseRaw).length === 0 && findPlaceholders(i.protectRaw?.get(hp) ?? "").length > 0;
        let pl: NotePlan;
        try {
          pl = planUpsert({
            profile,
            source: i.source,
            uid: it.uid,
            ...(it.recurrenceId ? { recurrenceId: it.recurrenceId } : {}),
            etag: obj.etag,
            values: linked(it.values),
            block: it.block,
            path,
            ...(existing ? { existing } : {}),
            ...(prevWritten ? { prevWritten } : {}),
            state: "live",
            now: i.now,
            ...(it.shielded ? { shielded: true } : {}),
            ...(previousValues ? { previousValues } : {}),
            ...(firstSync ? { firstSync } : {}),
            ...(i.handValues ? { handValues: i.handValues } : {}),
            ...(commanded ? { commanded } : {}),
            ...(serverMove ? { serverMove } : {}),
            ...(renewed ? { renewed } : {}),
            ...(prevNote?.stamped ? { stamped: prevNote.stamped } : {}),
            ...(base?.stale ? { stale: base.stale } : {}),
            ...(newlyShielded ? { newlyShielded } : {}),
            ...(base?.astray ? { astray: true } : {}),
            ...(prevNote?.open ? { open: prevNote.open } : {}),
            ...(prevNote?.unsure ? { unsure: prevNote.unsure } : {}),
            ...(prevNote?.emptied ? { emptied: prevNote.emptied } : {}),
            ...(it.plain ? { plainValues: occurrence && plainSeriesTitle ? { ...it.plain, series: `[[x|${plainSeriesTitle.replace(/[[\]|]/g, " ")}]]` } : it.plain } : {}),
          });
        } catch (e) {
          // Beschaedigte Zone: diese Notiz wird nicht geschrieben (kein Plan, kein neuer etag), alle anderen laufen weiter.
          if (!(e instanceof BrokenZoneError)) throw e;
          retry = true;
          errors.push({ href: obj.href, message: `${path}: ${e.message}` });
          counts.errors++;
          erroredHps.add(hp);
          continue;
        }
        push(pl, hp);
        if (from !== undefined) movedFrom.set(pl, from);
        const written = pl.op === "create" || pl.op === "update" ? pl.written : (pl.op === "skip" && pl.written) || (prevNote?.written ?? {});
        const hash = pl.op === "create" || pl.op === "update" ? pl.hash : (pl.op === "skip" && pl.hash) || (prevNote?.hash ?? "");
        const { open, unsure } = pl.op === "update" || pl.op === "skip" ? pl : {};
        const stamped = pl.op === "create" ? pl.stamped : prevNote?.stamped;
        const emptied = prevNote?.emptied?.filter((k) => frontmatterList(existing?.frontmatter[k]).length === 0 && !(pl.op === "update" && Object.hasOwn(pl.set, k)));
        state = upsertObject(state, hp, { uid: it.uid, etag: obj.etag, raw: i.protectRaw?.get(hp) ?? obj.data, written, hash, notePath: pl.path, ...(open ? { open } : {}), ...(unsure ? { unsure } : {}), ...(emptied ? { emptied } : {}), ...(stamped ? { stamped } : {}), ...(it.recurrenceId ? { recurrenceId: it.recurrenceId } : {}), ...(occurrence ? { occurrence: true } : {}), at });
        if (from !== undefined) state = withoutNote(state, hp, from);
      }
      // Keine Serie mehr aufgelöst (Schalter aus, Regel entfernt): die Notizen der Vorkommen werden archiviert, sonst blieben sie als „live“ stehen und kein EXDATE erreichte sie.
      if (kind === "event" && !series && !tooMany && items.length > 0) {
        const present = new Set(items.map((it) => it.recurrenceId ?? ""));
        const os = state.objects[hp];
        for (const [rid, n] of Object.entries(os?.notes ?? {})) {
          if (!n.occurrence || present.has(rid)) continue;
          const note = noteOf(os!, rid, n.path);
          if (note && note.frontmatter[i.profile.stateField] !== "archived") push(planArchive(i.profile, note), hp);
        }
      }
      // Gespeicherte Vorkommen, die nicht mehr unter den Terminen dieses Laufs sind: vergangene archivieren, im Zeitraum entfallene (EXDATE, gekürzte oder verschobene Serie) entfernen.
      if (series) {
        const present = new Set(items.map((it) => it.recurrenceId ?? ""));
        const os = state.objects[hp];
        for (const [rid, n] of Object.entries(os?.notes ?? {})) {
          if (rid === "" || present.has(rid)) continue;
          // Ohne Schreiben (`keep`) ist eine verschonte, mit der Serie verschobene Notiz nicht entfallen.
          if (keep && [...moved.values()].includes(rid)) continue;
          const note = noteOf(os!, rid, n.path);
          if (series.all.has(rid)) {
            if (note && note.frontmatter[profile.stateField] !== "archived") push(planArchive(profile, note), hp);
          } else if (instant(rid) >= i.expand!.range.start.getTime() && instant(rid) <= i.expand!.range.end.getTime()) {
            if (note) push(removal(profile, os!, rid, note), hp);
            state = withoutNote(state, hp, rid);
          }
        }
        if (keep) state = { ...state, objects: { ...state.objects, ...(state.objects[hp] ? { [hp]: { ...state.objects[hp], etag: obj.etag } } : {}) } };
      }
    } catch (e) {
      errors.push({ href: obj.href, message: errorMessage(e) });
      counts.errors++;
      // Objekt bleibt kaputt/unlesbar: kein neuer etag uebernommen, damit der naechste Lauf es
      // wieder als geaendert erkennt und erneut versucht statt es als erledigt zu betrachten.
      erroredHps.add(hp);
    }
  }
  // Gleiche UID unter neuem href: die Notiz gehört schon dem anderen Objekt. Es kann in diesem Lauf gekommen sein (`taken`) oder in einem früheren, wenn der Server erst jetzt sagt, dass es den alten Pfad nicht
  // mehr gibt. Als Besitzer zählt nur, was er noch nennt (etag im Schnappschuss): ein gewandertes Objekt bleibt im Stand liegen und hielte die Notiz sonst für immer.
  let sameUid: Map<string, string[]> | undefined;
  const othersOf = (hp: string, uid: string): string[] => {
    if (sameUid === undefined) {
      sameUid = new Map();
      for (const [other, o] of Object.entries(state.objects)) if (i.delta.snapshot.etags[other] !== undefined) sameUid.set(o.uid, [...(sameUid.get(o.uid) ?? []), other]);
    }
    return (sameUid.get(uid) ?? []).filter((other) => other !== hp);
  };
  /** Führt die Serie unter ihrem neuen Pfad das Vorkommen noch? Dann ist es nicht entfallen, sondern liegt vor dem Zeitraum, und dort hat das neue Objekt keine Notiz dazu. */
  const occurrencesOf = new Map<string, ReadonlySet<string>>();
  const goesOn = (hp: string, uid: string, rid: string): boolean => i.expand !== undefined && othersOf(hp, uid).some((other) => {
    let all = occurrencesOf.get(other);
    if (all === undefined) {
      const series = expandSeries(state.objects[other]!.raw, i.expand!.range);
      occurrencesOf.set(other, (all = typeof series === "object" ? series.all : new Set()));
    }
    return all.has(rid);
  });
  const ownedElsewhere = (hp: string, uid: string): ReadonlySet<string> => {
    const others = othersOf(hp, uid);
    return others.length === 0 ? taken : new Set([...taken, ...others.flatMap((other) => Object.values(state.objects[other]?.notes ?? {}).map((n) => n.path))]);
  };
  for (const href of i.delta.deleted) {
    const hp = hrefPath(href);
    const os = state.objects[hp];
    if (!os) continue;
    const owned = ownedElsewhere(hp, os.uid);
    for (const [rid, n] of Object.entries(os.notes)) {
      if (owned.has(n.path)) continue;
      const note = noteOf(os, rid, n.path);
      if (note && (owned.has(note.path) || pastOccurrence(os, rid, note))) continue;
      if (note) push(os.notes[rid]?.occurrence && goesOn(hp, os.uid, rid) ? planArchive(i.profile, note) : removal(i.profile, os, rid, note), hp);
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
    const owned = ownedElsewhere(hp, os.uid);
    const stillInWindow = surelyInWindow(kind, os.raw, i.timeWindow);
    if (stillInWindow) {
      for (const [rid, n] of Object.entries(os.notes)) {
        if (owned.has(n.path)) continue;
        const note = noteOf(os, rid, n.path);
        if (note && (owned.has(note.path) || pastOccurrence(os, rid, note))) continue;
        if (note) push(os.notes[rid]?.occurrence && goesOn(hp, os.uid, rid) ? planArchive(i.profile, note) : removal(i.profile, os, rid, note), hp);
        else { errors.push({ href, message: `Notiz nicht auffindbar: ${n.path}` }); counts.errors++; }
      }
      state = removeObject(state, hp);
      continue;
    }
    for (const [rid, n] of Object.entries(os.notes)) {
      if (owned.has(n.path)) continue;
      const note = noteOf(os, rid, n.path);
      if (note && (owned.has(note.path) || pastOccurrence(os, rid, note))) continue;
      // Fehlt die Notiz, hat die Person sie gelöscht: an einem vergangenen Termin ist dann nichts mehr zu tun und nichts zu melden.
      if (note) push(planArchive(i.profile, note), hp);
    }
  }
  const snapshot = { ...i.delta.snapshot, etags: { ...i.delta.snapshot.etags } };
  for (const hp of erroredHps) {
    const prevEtag = i.state.snapshot.etags[hp];
    if (prevEtag !== undefined) snapshot.etags[hp] = prevEtag;
    else delete snapshot.etags[hp];
  }
  for (const hp of ahead) {
    // Ohne etag im Lauf nennt die Liste ihn nicht: ein Stern hieße „fehlt in der Liste“, und sie gälte in jedem Lauf als unvollständig.
    if (state.objects[hp] === undefined || i.delta.snapshot.etags[hp] === undefined) delete snapshot.etags[hp];
    else snapshot.etags[hp] = "*";
  }
  state = withSnapshot(state, snapshot);
  return { plans, origin, stateOnly, movedFrom, state, errors, counts, retry };
}
