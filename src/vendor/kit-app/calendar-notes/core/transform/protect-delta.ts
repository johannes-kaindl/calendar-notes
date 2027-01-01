// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/transform/protect-delta.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Vorlauf vor `applyDelta` (Welle 48, p-cal): jedes geänderte Objekt eines Termin- oder Kontakt-Abgleichs geht durch `protectData`, bevor aus ihm Notiz, Dateiname und Prüfsumme werden.
//
// `applyDelta` bleibt synchron und rein; der Vorlauf ist asynchron und gibt ihm die ersetzten Daten als Tabelle mit. Wartet oder scheitert ein Objekt (in „Verlangt“ ohne bereites Plugin, gesperrt,
// aufgeschoben, Fehler), kommt es NICHT in `changed`, und sein ETag im Snapshot steht wieder auf dem alten Stand: der nächste Abgleich sieht es als geändert und holt es nach, es entsteht keine Notiz.
// Aus oder Aufgaben: der Vorlauf tut nichts und gibt den Delta unverändert zurück.
import type { SyncDelta } from "../dav/sync";
import { hrefPath } from "../dav/url";
import { parseContact, parseEvents, type ContactData, type EventData } from "../ical";
import type { TransformEntity } from "../../../../kit/pseudonymizer-source";
import type { PseudonymizeMode } from "../../../../kit/pseudonymize-mode";
import { errorMessage } from "../../../../code-kit/error-message";
import type { CollectionState, ObjectState } from "../state/collection-state";
import { findPlaceholders } from "../../../../code-kit/placeholder";
import { phraseIndex } from "../../../../code-kit/phrase-index";
import { bytesDamaged, hidesValues, unfoldLines } from "../../../../kit/vcard-raw-shape";
import { PROTECT_CALLER, peopleIn, protectObject, type ProtectKind, type ProtectPort } from "./protect-data";

/** Die ersetzten Daten je Objekt (`hrefPath`) und Notiz darin (Wiederholungs-Kennung, leer für Master und Kontakt). */
export type ProtectedItems = Map<string, Map<string, ContactData | EventData>>;
/** Der ersetzte Rohtext je Objekt (`hrefPath`): was der Zustand statt des Klartexts ablegt. */
export type ProtectedRaw = Map<string, string>;

export interface ProtectDeltaInput {
  kind: "contact" | "event" | "todo";
  mode: PseudonymizeMode;
  /** `undefined` bei gesetztem Schalter: nichts gebunden, also wie „Plugin fehlt“ behandeln (Fail closed, nie Klartext). */
  port: ProtectPort | undefined;
  delta: SyncDelta;
  /** Die ETags vor diesem Lauf, auf die ein wartendes Objekt zurückgesetzt wird. */
  prevEtags: Record<string, string>;
  interactive: boolean;
  /** Die Einträge, die der Stand schon kennt (nicht beim Neuaufbau): was davon Platzhalter trägt und nur neu gelesen wird, wird nicht zu Klartext (`rereadOnly`). */
  known?: CollectionState["objects"];
}
export interface ProtectDeltaResult {
  delta: SyncDelta;
  protect: ProtectedItems;
  protectRaw: ProtectedRaw;
  /** `uids`: die Kennungen im gelieferten Rohtext, auch aus einem, der sich sonst nicht lesen lässt. */
  waiting: { href: string; reason: string; message: string; uids: string[] }[];
  errors: { href: string; message: string; uids: string[] }[];
  /** Objekte, die im Klartext weiterliefen (Schalter „Wenn verfügbar“ ohne bereites Plugin). */
  plain: number;
}

/** Ob Notiz oder Stand des Eintrags schon Ersetztes tragen. */
export const carriesPlaceholder = (o: ObjectState): boolean => [o.raw, ...Object.values(o.notes).flatMap((n) => [n.path, ...Object.values(n.written).flat()])].some((v) => typeof v === "string" && findPlaceholders(v).length > 0);
/** Der Server hat nichts geändert, der Abgleich liest den Eintrag nur mit der neuen Leseweise noch einmal (`rereadMarked`), und Notiz oder Stand tragen schon Platzhalter. */
const rereadOnly = (o: ObjectState | undefined, etag: string): boolean => o?.retry === true && o.etag === etag && carriesPlaceholder(o);

/** Ob der Pseudonymizer jetzt antwortet: eine Anfrage ohne Text, sie fragt niemanden und speichert nichts. */
export async function answers(port: ProtectPort | undefined): Promise<boolean> {
  return (await port?.({ caller: PROTECT_CALLER, documentKey: PROTECT_CALLER, interactive: false, parts: [] }))?.kind === "pseudonymized";
}

const itemsOf = (kind: ProtectKind, raw: string): (ContactData | EventData)[] => (kind === "contact" ? [parseContact(raw)] : parseEvents(raw));

/** Die Personen aller gelieferten Objekte, je Text nur die, deren Wörter darin vorkommen. Beim ersten Abgleich nennt ein Kontakt oft eine Person, deren eigener Kontakt erst danach an der Reihe ist: Ohne diese Liste
 *  bliebe ihr Name dort im Klartext stehen, auch in späteren Läufen, denn am Server ändert sich ja nichts. */
function peopleAround(kind: ProtectKind, items: readonly (readonly (ContactData | EventData)[] | undefined)[], raws: readonly string[]): ((text: string) => TransformEntity[]) | undefined {
  if (raws.length < 2) return undefined;
  const people = items.flatMap((list, k) => (list === undefined ? [] : peopleIn(kind, list, raws[k])));
  const names = phraseIndex(people.flatMap((e) => e.name ?? []));
  const emails = phraseIndex(people.flatMap((e) => e.email ?? []));
  return (text) => [...names(text).map((name) => ({ name })), ...emails(text).map((email) => ({ email }))];
}

export async function protectDelta(i: ProtectDeltaInput): Promise<ProtectDeltaResult> {
  const protect: ProtectedItems = new Map();
  const protectRaw: ProtectedRaw = new Map();
  const none: ProtectDeltaResult = { delta: i.delta, protect, protectRaw, waiting: [], errors: [], plain: 0 };
  if (i.kind === "todo") return none;
  if (i.mode === "off") {
    // Ausgeschaltet, bevor der Eintrag neu geschützt war: die Notiz ändert sich nicht von selbst. Er bleibt vorgemerkt und kommt wieder an die Reihe, sobald jemand einschaltet.
    // Nur gewanderter Zeitraum (`""`): die Serie braucht ihre neuen Vorkommen.
    const changed = i.delta.changed.filter((obj) => i.prevEtags[hrefPath(obj.href)] === "" || !rereadOnly(i.known?.[hrefPath(obj.href)], obj.etag));
    return changed.length === i.delta.changed.length ? none : { ...none, delta: { ...i.delta, changed } };
  }
  const port: ProtectPort = i.port ?? (() => Promise.resolve({ kind: "wait", reason: "not-ready", message: "no pseudonymizer port bound" }));
  const kind: ProtectKind = i.kind;

  const changed: SyncDelta["changed"] = [];
  const etags = { ...i.delta.snapshot.etags };
  const waiting: ProtectDeltaResult["waiting"] = [];
  const errors: ProtectDeltaResult["errors"] = [];
  let plain = 0;
  const read = i.delta.changed.map((obj) => { try { return itemsOf(kind, obj.data); } catch { return undefined; } });
  const others = peopleAround(kind, read, i.delta.changed.map((obj) => obj.data));
  for (const [k, obj] of i.delta.changed.entries()) {
    const hp = hrefPath(obj.href);
    const staged = new Map<string, ContactData | EventData>();
    let stagedRaw: string | undefined;
    let stop: { kind: "wait"; reason: string; message: string } | { kind: "error"; message: string } | undefined;
    let objPlain = false;
    let uids = [...unfoldLines(obj.data).matchAll(/^UID(?:;[^:\r\n]*)?:([^\r\n]+)/gim)].map((m) => (m[1] ?? "").trim());
    try {
      const items = read[k] ?? itemsOf(kind, obj.data);
      uids = items.map((d) => d.uid);
      const out = await protectObject(kind, items, obj.data, port, { documentKey: hp, interactive: i.interactive, ...(others ? { others } : {}) });
      if (out.kind === "data") {
        if (out.plain && rereadOnly(i.known?.[hp], obj.etag)) stop = { kind: "wait", reason: "not-ready", message: "read again only to protect it" };
        else if (out.plain) objPlain = true;
        else {
          out.items.forEach((d, n) => staged.set(kind === "event" ? ((items[n] as EventData).recurrenceId ?? "") : "", d));
          stagedRaw = out.raw;
        }
      } else { stop = out.kind === "wait" ? out : { kind: "error", message: out.message }; }
    } catch (e) {
      stop = { kind: "error", message: errorMessage(e) };
    }
    if (stop) {
      if (stop.kind === "wait") waiting.push({ href: obj.href, reason: stop.reason, message: stop.message, uids });
      else errors.push({ href: obj.href, message: stop.message, uids });
      const prev = i.prevEtags[hp];
      if (prev !== undefined) etags[hp] = prev; else delete etags[hp];
      continue;
    }
    if (objPlain) plain++;
    if (staged.size > 0) protect.set(hp, staged);
    if (stagedRaw !== undefined) protectRaw.set(hp, stagedRaw);
    changed.push(obj);
  }
  return { delta: { ...i.delta, changed, snapshot: { ...i.delta.snapshot, etags } }, protect, protectRaw, waiting, errors, plain };
}

/** `protectDelta` braucht vollständige Adressen; im Zustand stehen nur Pfade. */
const BASE = "https://stored.invalid";

/** Objekte, die der Server in diesem Lauf nicht geliefert hat und deren Rohtext noch Klartext trägt: er wird hier ersetzt; geht das nicht, bleibt das Objekt als `unprotected` vermerkt. Ein Neuaufbau nimmt alle
 *  (außerhalb des Zeitraums, wartend), jeder andere Lauf nur Vorgemerkte, die keine Liste mehr nennt: die mit `retry`, und die übrigen `unprotected`, wenn jemand da ist, der die fehlende Entscheidung treffen
 *  kann (`interactive`). `done`: in diesem Lauf schon ersetzte Rohtexte. `asked`: worüber dieser Lauf schon gefragt hat, das fragt er nicht noch einmal.
 *  `reopen` setzt einen Rohtext zurück: Vorgemerktes, das schon Platzhalter trägt, geht so durch die Erkennung, wie der Server es schrieb. Aus einem ersetzten `CN` erführe sie den Vornamen nicht, der im Titel noch
 *  im Klartext steht. Gespeichert wird der zurückgesetzte Text nie. */
export async function protectStored(before: CollectionState, i: Pick<ProtectDeltaInput, "kind" | "mode" | "port"> & { interactive?: boolean; asked?: ReadonlySet<string>; reopen?: (raw: string) => string | undefined }, done: ProtectedRaw, rebuild = true): Promise<CollectionState> {
  if (i.mode === "off" || i.kind === "todo") return before;
  // Geliefert und geschützt, aber ohne neue Notiz (vor dem Zeitraum): der geschützte Rohtext gilt trotzdem, sonst käme das Objekt mit jedem Lauf wieder oder bliebe ausgelassen.
  const taken = Object.entries(before.objects).flatMap(([hp, o]): [string, ObjectState][] => {
    const raw = done.get(hp);
    if ((!o.retry && !o.unprotected) || raw === undefined) return [];
    const { unprotected: _u, retry: _r, ...bare } = o;
    if (raw === o.raw) return [[hp, bare]];
    const etag = before.snapshot.etags[hp];
    return etag === undefined || etag === "*" ? [] : [[hp, { ...bare, raw, etag, history: [] }]];
  });
  const state = taken.length === 0 ? before : { ...before, objects: { ...before.objects, ...Object.fromEntries(taken) } };
  const replaced = (raw: string): boolean => findPlaceholders(raw).length > 0;
  // Ein Rohtext mit Platzhaltern ist nicht immer ganz ersetzt: bis Kit 0.167 blieb ein Wert direkt nach einem Umbruch oder hinter offener Auszeichnung stehen. Solche Zeilen gehen noch einmal mit.
  const open = Object.entries(state.objects).filter(([hp, o]) => (rebuild
    ? done.get(hp) !== o.raw && (o.unprotected === true || !replaced(o.raw) || hidesValues(unfoldLines(o.raw)))
    : (o.retry === true || (i.interactive === true && o.unprotected === true)) && state.snapshot.etags[hp] === undefined));
  if (open.length === 0) return state;
  const served = new Map(open.map(([hp, o]) => [hp, ((o.retry === true || o.unprotected === true) && replaced(o.raw) && !bytesDamaged(o.raw) ? i.reopen?.(o.raw) : undefined) ?? o.raw]));
  const passed = new Set<string>();
  const undecided = new Set<string>();
  const protectRaw = new Map<string, string>();
  for (const interactive of i.interactive === true ? [false, true] : [false]) {
    // Erst alles, was ohne Rückfrage geht; gefragt wird danach nur noch zu dem, was eine Entscheidung braucht.
    const turn = open.filter(([hp]) => (interactive ? undecided.has(hp) && i.asked?.has(hp) !== true : true));
    if (turn.length === 0) continue;
    const prot = await protectDelta({
      kind: i.kind, mode: i.mode, port: i.port, prevEtags: {}, interactive,
      delta: { changed: turn.map(([hp, o]) => ({ href: BASE + hp, etag: o.etag, data: served.get(hp) ?? o.raw })), deleted: [], outOfWindow: [], snapshot: state.snapshot, strategy: "etag-diff", unchanged: false },
    });
    for (const [hp, raw] of prot.protectRaw) protectRaw.set(hp, raw);
    for (const o of prot.delta.changed) { passed.add(hrefPath(o.href)); undecided.delete(hrefPath(o.href)); }
    for (const w of prot.waiting) if (w.reason === "deferred") undecided.add(hrefPath(w.href)); else undecided.delete(hrefPath(w.href));
  }
  const objects = { ...state.objects };
  for (const [hp, o] of open) {
    const raw = protectRaw.get(hp);
    // „Wenn verfügbar“ ohne bereites Plugin: versucht ist nichts, also bleibt der Vermerk. Ein Neuaufbau erklärt nur zu Klartext, was keinen Platzhalter trägt.
    if (passed.has(hp) && raw === undefined && (!rebuild || carriesPlaceholder(o))) continue;
    if (passed.has(hp) && !o.unprotected && replaced(o.raw) && raw === o.raw) continue;
    const { unprotected: _u, retry: _r, ...bare } = o;
    if (!passed.has(hp)) objects[hp] = { ...bare, history: [], unprotected: true, ...(undecided.has(hp) ? {} : { retry: true as const }) };
    else objects[hp] = raw === undefined ? bare : { ...bare, raw, history: [] };
  }
  return { ...state, objects };
}
