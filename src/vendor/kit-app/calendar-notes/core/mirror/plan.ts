// vendored from obsidian-kit@0.164.7, src/apps/calendar-notes/core/mirror/plan.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { FmVal, MappingProfile } from "./profile";
import { toFrontmatter, type ManagedValues } from "./fields";
import { mergeBody, userContent } from "./body";
import { managedHash, fmEquals } from "./hash";
import { keepUserLinks, losesUserLink } from "../../../../kit/frontmatter";
import { findPlaceholders } from "../../../../code-kit/placeholder";
import { eventStatusValue, nextEventStatus } from "./event-status";
import { fmKeyFor } from "./profile";
import { localDate, localIso } from "../../../../code-kit/local-stamp";

export interface ExistingNote {
  path: string;
  frontmatter: Record<string, unknown>;
  body: string;
  /** Der Rohtext beim Einlesen (mit Frontmatter); vor dem Papierkorb wird gegen ihn verglichen. */
  raw?: string;
}

export type NotePlan =
  | { op: "create"; path: string; uid: string; recurrenceId?: string; frontmatter: Record<string, FmVal>; body: string; written: Record<string, FmVal>; hash: string }
  | { op: "update"; path: string; uid: string; recurrenceId?: string; set: Record<string, FmVal>; unset: string[]; body?: string; written: Record<string, FmVal>; hash: string; handEdited: string[]; linkKept?: string[];
      /** Der Block der Zone: der Schreibweg mischt ihn in den Text, der im Augenblick des Schreibens in der Notiz steht (`body` zeigt nur die Vorschau). */
      zone?: string;
      /** Die Werte der Felder aus `set`/`unset`, wie sie beim Einlesen dastanden. Steht im Augenblick des Schreibens etwas anderes da, wird nichts geschrieben. */
      seen?: Record<string, unknown> }
  | { op: "skip"; path: string; uid: string; recurrenceId?: string; reason: "unchanged" | "already-archived" | "already-deleted"; written?: Record<string, FmVal>; hash?: string; linkKept?: string[] }
  | { op: "archive"; path: string; uid: string; set: Record<string, FmVal> }
  | { op: "delete"; path: string; uid: string; mode: "trash" | "mark"; set?: Record<string, FmVal>;
      /** Nur `mark`: geschriebene Felder, die von Hand geändert oder geleert sind; sie werden gemeldet. */
      handEdited?: string[];
      /** Nur `trash`: die Notiz, auf der die Entscheidung beruht. Ist sie inzwischen anders, wird sie nicht weggelegt. */
      read?: ExistingNote };

export interface UpsertInput {
  profile: MappingProfile;
  source: string;
  uid: string;
  recurrenceId?: string;
  etag: string;
  values: ManagedValues;
  block: string; // aus fields.ts / body.ts (Aufrufer rechnet sie, damit plan.ts daten-agnostisch bleibt)
  path: string; // Ziel-Pfad bei Neuanlage (Aufrufer hat Kollisionen aufgelöst)
  existing?: ExistingNote;
  prevWritten?: Record<string, FmVal>;
  state?: "live" | "archived";
  /**
   * Erster Abgleich dieser Notiz auf diesem Gerät: nach einer Adoption (State `hash: ""`) oder ohne gespeicherten Stand (weiteres Gerät). Die Notiz ist hier
   * die Wahrheit. Ein gefuellter, abweichender Notizwert wird nicht vom Server ueberschrieben (Wikilink und
   * Klartext gelten als gleich), der Schluessel steht in `handEdited`; leere Felder werden gefuellt, ein
   * Feld, das der Server nicht kennt, wird nie geleert (auch nach einem Stand mit leerem `written`). `written`/`hash` beschreiben weiter den Serverstand,
   * damit `push-hand-edits` die Abweichung findet.
   */
  firstSync?: boolean;
  /** Nur beim Pseudonymisieren: die unersetzten Serverwerte. Ein Notizwert, der ihnen gleicht, ist Spiegelwert und wird beim ersten Abgleich ersetzt, sonst bliebe Klartext stehen. */
  plainValues?: ManagedValues;
  /** Die Werte sind pseudonymisiert: ein selbst gesetzter Link, dessen Ziel noch einen Klarnamen trägt, bleibt stehen und wird in `linkKept` gemeldet (kein `handEdited`: der Neuaufbau verschont die Notiz deswegen nicht). */
  shielded?: boolean;
  /** Zeitpunkt des Anlegens fuer `{now}`/`{today}` in `onCreate`. Fehlt er, bleiben die Platzhalter stehen. */
  now?: Date;
}

/** `{now}` -> lokale Zeit `YYYY-MM-DDTHH:mm:ss`, `{today}` -> lokaler Tag. Nur Strings; Listen und Zahlen bleiben. */
function generatedOnCreate(onCreate: Record<string, FmVal>, now: Date | undefined): Record<string, FmVal> {
  if (!now) return onCreate;
  const out: Record<string, FmVal> = {};
  for (const [k, v] of Object.entries(onCreate)) {
    out[k] = typeof v === "string" ? v.replaceAll("{now}", localIso(now)).replaceAll("{today}", localDate(now)) : v;
  }
  return out;
}

function isFilled(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return false;
  return !(Array.isArray(v) && v.length === 0);
}

export function planUpsert(i: UpsertInput): NotePlan {
  const p = i.profile;
  const mapped = toFrontmatter(i.values, p);
  const set: Record<string, FmVal> = { [p.uidField]: i.uid, [p.sourceField]: i.source, [p.etagField]: i.etag, [p.stateField]: i.state ?? "live", ...mapped.set };
  const unset = [...mapped.unset];
  // Status-Abbildung (nur Termine mit eventStatusMap): der Schluessel ist KEIN verwalteter Wert,
  // weil der Nutzer ihn weiterschaltet — er steht nicht in written/hash und loest kein handEdited aus.
  const statusKey = p.kind === "event" && p.eventStatusMap ? fmKeyFor(p, "status") : null;
  let rawStatus: string | null = null;
  if (statusKey) {
    const raw = set[statusKey];
    rawStatus = typeof raw === "string" ? raw : null;
    delete set[statusKey];
    const at = unset.indexOf(statusKey);
    if (at >= 0) unset.splice(at, 1);
  }
  if (i.recurrenceId) set[p.recurrenceIdField] = i.recurrenceId;
  else unset.push(p.recurrenceIdField);
  const written = { ...set };
  const hash = managedHash(set, unset, p.body === "block" ? i.block : null);
  const rid = i.recurrenceId ? { recurrenceId: i.recurrenceId } : {};

  if (!i.existing) {
    const statusFm = statusKey && p.eventStatusMap ? { [statusKey]: eventStatusValue(p.eventStatusMap, rawStatus) } : {};
    return { op: "create", path: i.path, uid: i.uid, ...rid, frontmatter: { ...generatedOnCreate(p.onCreate, i.now), ...set, ...statusFm }, body: mergeBody("", i.block, p.body), written, hash };
  }

  const fm = i.existing.frontmatter;
  const effSet: Record<string, FmVal> = {};
  for (const [k, v] of Object.entries(set)) {
    const next = keepUserLinks(fm[k], v, i.prevWritten?.[k]);
    if (!fmEquals(fm[k], next)) effSet[k] = next;
  }
  if (statusKey && p.eventStatusMap) {
    const next = nextEventStatus(p.eventStatusMap, rawStatus, fm[statusKey]);
    if (next !== undefined) effSet[statusKey] = next;
  }
  const system = new Set([p.uidField, p.sourceField, p.etagField, p.stateField, p.recurrenceIdField]);
  // Geleert wird nur, was der Spiegel selbst geschrieben hat UND seither nicht geändert wurde: ein Feld, das allein die Notiz trägt oder von Hand überschrieben ist, bleibt.
  const effUnset = unset.filter((k) => Object.hasOwn(fm, k) && fm[k] !== undefined && (system.has(k) || (Object.hasOwn(i.prevWritten ?? {}, k) && fmEquals(fm[k], i.prevWritten![k], { linkAware: true }))));
  const kept: string[] = [];
  if (i.firstSync) {
    if (statusKey) system.add(statusKey);
    const plain = i.plainValues ? toFrontmatter(i.plainValues, p).set : {};
    const mirrored = (k: string): boolean => plain[k] !== undefined && fmEquals(fm[k], plain[k], { linkAware: true });
    for (const k of Object.keys(effSet)) {
      if (system.has(k) || !isFilled(fm[k])) continue;
      if (mirrored(k)) continue;
      // `effSet` enthaelt nur strikt abweichende Werte; locker gleich (Wikilink gegen Klartext) ist keine Abweichung.
      if (!fmEquals(fm[k], set[k], { linkAware: true })) kept.push(k);
      delete effSet[k];
    }
    // Ohne Vergleichsstand ist nicht zu unterscheiden, ob der Server den Wert entfernt oder nie gekannt hat: er bleibt und wird gemeldet.
    // Ein Klartext-Spiegelwert, für den es geschützt keinen Ersatz gibt (Teilnehmer-Link), wird geleert.
    for (const k of unset) if (!system.has(k) && isFilled(fm[k])) (mirrored(k) ? effUnset : kept).push(k);
  }
  const newBody = mergeBody(i.existing.body, i.block, p.body);
  const bodyChanged = newBody !== i.existing.body;
  const handEdited: string[] = [];
  if (i.prevWritten) for (const [k, v] of Object.entries(i.prevWritten)) {
    // Ein gleichwertiger Link ist keine Handänderung, außer der Plan ersetzt oder leert ihn (dann muss der Neuaufbau die Notiz verschonen).
    const lost = (Object.hasOwn(effSet, k) || effUnset.includes(k)) && losesUserLink(fm[k], effSet[k], v);
    if (lost || !fmEquals(fm[k], keepUserLinks(fm[k], v))) handEdited.push(k);
  }
  for (const k of kept) if (!handEdited.includes(k)) handEdited.push(k);
  const linkKept = i.shielded ? [...new Set([...Object.keys(set), ...unset])].filter((k) => {
    if (effUnset.includes(k)) return false;
    const own = [i.prevWritten?.[k], set[k]].flat();
    // Jeder Link einzeln, auch mitten im Text; geprueft wird sein Ziel (vor dem Anzeigetext).
    return [Object.hasOwn(effSet, k) ? effSet[k] : fm[k]].flat().some((v) => typeof v === "string" && !own.includes(v) && (v.match(/\[\[[^[\]\n]*\]\]/g) ?? []).some((link) => findPlaceholders(link.slice(2, -2).split("|")[0]!).length === 0));
  }) : [];
  const reported = linkKept.length > 0 ? { linkKept } : {};
  if (Object.keys(effSet).length === 0 && effUnset.length === 0 && !bodyChanged && kept.length === 0) {
    // Auch ein skip trägt den Stand: die Notiz gleicht dem Server, also gilt dieser als geschrieben (auch wenn ein anderes Gerät sie geschrieben hat).
    return { op: "skip", path: i.existing.path, uid: i.uid, ...rid, reason: "unchanged", written, hash, ...reported };
  }
  return { op: "update", path: i.existing.path, uid: i.uid, ...rid, set: effSet, unset: effUnset, ...(bodyChanged ? { body: newBody, zone: i.block } : {}), written, hash, handEdited, ...reported,
    seen: Object.fromEntries([...Object.keys(effSet), ...effUnset].map((k) => [k, fm[k]])) };
}

function uidOf(p: MappingProfile, n: ExistingNote): string {
  const v = n.frontmatter[p.uidField];
  return typeof v === "string" ? v : "";
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const isTimestamp = (v: unknown): boolean => v instanceof Date || (typeof v === "string" && TIMESTAMP.test(v));

/** Frontmatter, das nicht vom Abgleich stammt: eigene Felder und von Hand geänderte Werte. */
function ownFields(p: MappingProfile, fm: Record<string, unknown>, written: Record<string, FmVal>): boolean {
  const system = new Set([p.uidField, p.sourceField, p.etagField, p.stateField, p.recurrenceIdField]);
  const statusKey = p.kind === "event" && p.eventStatusMap ? fmKeyFor(p, "status") : null;
  return Object.entries(fm).some(([k, v]) => {
    if (system.has(k) || !isFilled(v)) return false;
    // Zeitstempel setzen Linter: solange der Abgleich sie nicht selbst schreibt, sind sie kein eigener Inhalt.
    if ((k === "created" || k === "updated") && !Object.hasOwn(written, k) && isTimestamp(v)) return false;
    if (k === statusKey && Object.values(p.eventStatusMap ?? {}).some((s) => s === v)) return false;
    // Ein selbst gesetzter Link ist eigener Inhalt, auch wenn sein Text dem Geschriebenen gleicht.
    if (Object.hasOwn(written, k) && fmEquals(v, written[k], { linkAware: true }) && !losesUserLink(v, undefined, written[k])) return false;
    const template = Object.hasOwn(p.onCreate, k) ? p.onCreate[k] : undefined;
    return !(template !== undefined && (fmEquals(v, template) || (typeof template === "string" && template.includes("{"))));
  });
}

/** Was der Abgleich geschrieben hat und die Notiz nicht mehr so trägt: von Hand geändert oder geleert. */
function changedByHand(p: MappingProfile, fm: Record<string, unknown>, written: Record<string, FmVal>): string[] {
  const system = new Set([p.uidField, p.sourceField, p.etagField, p.stateField, p.recurrenceIdField]);
  if (p.kind === "event" && p.eventStatusMap) system.add(fmKeyFor(p, "status") ?? "");
  return Object.entries(written).filter(([k, v]) => !system.has(k) && isFilled(v) && !fmEquals(fm[k], keepUserLinks(fm[k], v))).map(([k]) => k);
}

/** `written`: der zuletzt geschriebene Stand dieser Notiz. Eine Notiz mit eigenem Inhalt (Text, Felder) oder mit Kopien gleicher Kennung wird nur markiert, nie weggelegt. */
export function planRemoval(profile: MappingProfile, existing: ExistingNote, opts: { hasBacklinks: boolean; hasCopies?: boolean; written?: Record<string, FmVal> }): NotePlan {
  const uid = uidOf(profile, existing);
  if (existing.frontmatter[profile.stateField] === "deleted") return { op: "skip", path: existing.path, uid, reason: "already-deleted" };
  const handEdited = opts.written === undefined ? [] : changedByHand(profile, existing.frontmatter, opts.written);
  if (opts.hasBacklinks || opts.hasCopies || handEdited.length > 0 || userContent(existing.body) !== "" || (opts.written !== undefined && ownFields(profile, existing.frontmatter, opts.written))) {
    return { op: "delete", path: existing.path, uid, mode: "mark", set: { [profile.stateField]: "deleted" }, ...(handEdited.length > 0 ? { handEdited } : {}) };
  }
  return { op: "delete", path: existing.path, uid, mode: "trash", read: existing };
}

export function planArchive(profile: MappingProfile, existing: ExistingNote): NotePlan {
  const uid = uidOf(profile, existing);
  if (existing.frontmatter[profile.stateField] === "archived") return { op: "skip", path: existing.path, uid, reason: "already-archived" };
  return { op: "archive", path: existing.path, uid, set: { [profile.stateField]: "archived" } };
}
