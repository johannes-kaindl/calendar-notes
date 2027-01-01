// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/mirror/shield-notes.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Schutz kam nachträglich in den gespeicherten Rohtext eines Termins (`protectStored`), der Lauf schreibt seine Notizen aber nicht: Er liegt vor dem Zeitraum, oder es sind frühere Vorkommen einer Serie.
// Dort stünden die Klarnamen für immer weiter. Dieser Durchgang ersetzt sie, und nur sie: Ein Feld (oder der Block) wird geschrieben, wenn der Schutz daran etwas ändert und die Notiz dort noch einen Klarnamen
// trägt. Alles andere bleibt, wie es ist: Datum, Zustand, ETag und auch ein älterer Serverwert, denn ein früheres Vorkommen zeigt weiter, wer damals dabei war.
import { parseEvents, type EventData } from "../ical";
import { carriesName, replacedNames } from "../../../../kit/placeholder-names";
import { errorMessage } from "../../../../code-kit/error-message";
import type { ObjectNoteState, ObjectState } from "../state/collection-state";
import { eventReader, noteOfEntry, type NoteLookup } from "./apply";
import { wikilinkWithAlias } from "../../../../kit/frontmatter";
import { BrokenZoneError, renderEventBlock, splitBody } from "./body";
import { toFrontmatter, type AttendeeResolver, type ManagedValues } from "./fields";
import type { HandValueMode } from "./hand-value";
import { fmEquals } from "./hash";
import { expandSeries } from "./occurrences";
import { planUpsert, type ExistingNote, type NotePlan } from "./plan";
import { seriesProfile, type FmVal, type MappingProfile } from "./profile";

export interface ShieldNotesInput {
  profile: MappingProfile;
  source: string;
  /** Der Eintrag mit dem schon ersetzten Rohtext, und derselbe Rohtext im Klartext. */
  object: ObjectState;
  clear: string;
  lookup: NoteLookup;
  now: Date;
  resolveAttendee?: AttendeeResolver;
  handValues?: HandValueMode;
  /** Welche Notizen (Kennung des Vorkommens, `""`: die des Eintrags) an der Reihe sind. */
  wanted: (rid: string, note: ObjectNoteState) => boolean;
  /** Neuaufbau: auch Felder, die der Abgleich schon geschützt geschrieben hat und in die erst danach jemand einen Klarnamen setzte. Sonst bleiben sie, darüber ist schon entschieden. */
  all?: boolean;
}
export interface ShieldNotesResult {
  /** Zu jeder Notiz, an der etwas zu tun oder zu melden ist, der Plan. */
  plans: { rid: string; plan: Extract<NotePlan, { op: "update" | "skip" }> }[];
  notes: ObjectState["notes"];
  errors: string[];
}

const withoutMark = ({ plain: _p, ...n }: ObjectNoteState): ObjectNoteState => n;
export const markPlain = (n: ObjectNoteState): ObjectNoteState => ({ ...n, plain: true });

export function shieldNotes(i: ShieldNotesInput): ShieldNotesResult {
  const out: ShieldNotesResult = { plans: [], notes: { ...i.object.notes }, errors: [] };
  const due = Object.entries(i.object.notes).filter(([rid, n]) => i.wanted(rid, n));
  if (due.length === 0) return out;
  let read: { clear: EventData[]; safe: EventData[] };
  try {
    read = { clear: parseEvents(i.clear), safe: parseEvents(i.object.raw) };
  } catch (e) {
    for (const [rid, n] of due) out.notes[rid] = markPlain(n);
    out.errors.push(errorMessage(e));
    return out;
  }
  const series = Object.values(i.object.notes).some((n) => n.occurrence === true);
  const profile = series ? seriesProfile(i.profile) : i.profile;
  // Eine Ausnahme kann ihre Kennung anders schreiben als die Serie (UTC neben einer Zone); die Notiz trägt die der Serie.
  const expanded = series ? expandSeries(i.clear, { start: i.now, end: new Date(0) }) : undefined;
  const rids = typeof expanded === "object" ? expanded.rids : new Map<string, string>();
  const eventFor = (list: readonly EventData[], rid: string): EventData | undefined =>
    list.find((e) => (e.recurrenceId ?? "") === rid || (e.recurrenceId !== undefined && rids.get(e.recurrenceId) === rid)) ?? list.find((e) => e.recurrenceId === undefined);
  const valuesOf = eventReader(i.profile, i.resolveAttendee);
  const seriesPath = i.object.notes[""]?.path;
  for (const [rid, n] of due) {
    const [a, b] = [eventFor(read.clear, rid), eventFor(read.safe, rid)];
    const note = noteOfEntry(i.lookup, i.profile, i.source, i.object.uid, rid, n.path);
    if (!note || !a || !b) { out.notes[rid] = withoutMark(n); continue; }
    const linked = (e: EventData, list: readonly EventData[], shielded: boolean): ManagedValues =>
      ({ ...valuesOf(e, shielded), ...(n.occurrence && seriesPath !== undefined ? { series: wikilinkWithAlias(seriesPath, eventFor(list, "")?.summary ?? "") } : {}) });
    const [plain, values] = [linked(a, read.clear, false), linked(b, read.safe, true)];
    try {
      const done = replaceNames(i, profile, rid, n, note, { plain, values, was: renderEventBlock(a), block: renderEventBlock(b) });
      out.notes[rid] = done.note;
      if (done.plan) out.plans.push({ rid, plan: done.plan });
    } catch (e) {
      if (!(e instanceof BrokenZoneError)) throw e;
      out.notes[rid] = markPlain(n);
      out.errors.push(`${note.path}: ${e.message}`);
    }
  }
  return out;
}

function replaceNames(i: ShieldNotesInput, profile: MappingProfile, rid: string, n: ObjectNoteState, note: ExistingNote, v: { plain: ManagedValues; values: ManagedValues; was: string; block: string }): { note: ObjectNoteState; plan?: Extract<NotePlan, { op: "update" | "skip" }> } {
  const [was, now] = [toFrontmatter(v.plain, profile).set, toFrontmatter(v.values, profile).set];
  const names = [...replacedNames(was, now), ...replacedNames({ block: v.was }, { block: v.block })];
  const shows = (k: string, value: unknown): boolean => carriesName(value, names) || (was[k] !== undefined && fmEquals(value, was[k], { linkAware: true }));
  const replaced = Object.keys({ ...was, ...now }).filter((k) => !fmEquals(was[k], now[k]));
  /** Felder, deren gemerkter Stand noch aus der Zeit vor dem Schutz stammt. */
  const before = new Set(replaced.filter((k) => shows(k, n.written[k])));
  const due = new Set(replaced.filter((k) => (i.all === true || before.has(k)) && shows(k, note.frontmatter[k])));
  // Der gemerkte Stand kann einen Namen tragen, den die Person aus der Notiz schon genommen hat.
  const written = { ...n.written };
  for (const k of before) {
    if (now[k] === undefined) delete written[k]; else written[k] = now[k];
  }
  const zone = profile.body === "block" && v.was !== v.block && carriesName(splitBody(note.body).block, names);
  if (due.size === 0 && !zone) return { note: { ...withoutMark(n), written } };
  const current = note.frontmatter[profile.etagField] === i.object.etag && n.written[profile.etagField] === i.object.etag;
  const pl = planUpsert({
    profile: zone ? profile : { ...profile, body: "none" }, source: i.source, uid: i.object.uid, ...(rid === "" ? {} : { recurrenceId: rid }), etag: i.object.etag, values: v.values, plainValues: v.plain, shielded: true,
    block: v.block, path: note.path, existing: note, prevWritten: n.written, now: i.now, newlyShielded: before.size > 0,
    // Am Server hat sich nichts getan, was hier zählt: Ein eigener Wert ohne Klarnamen bleibt.
    serverMove: () => "unchanged",
    ...(current ? { renewed: (k: string): FmVal | undefined => was[k] } : {}),
    ...(note.frontmatter[profile.etagField] === n.written[profile.etagField] ? {} : { astray: true }),
    ...(n.hash === "" ? { firstSync: true } : {}), ...(i.handValues ? { handValues: i.handValues } : {}),
    ...(n.stamped ? { stamped: n.stamped } : {}), ...(n.open ? { open: n.open } : {}), ...(n.unsure ? { unsure: n.unsure } : {}), ...(n.emptied ? { emptied: n.emptied } : {}),
  });
  if (pl.op !== "update" && pl.op !== "skip") return { note: withoutMark(n) };
  const only = (keys: readonly string[] | undefined): string[] => (keys ?? []).filter((k) => due.has(k));
  const pick = <T>(from: Record<string, T> | undefined): Record<string, T> => Object.fromEntries(Object.entries(from ?? {}).filter(([k]) => due.has(k)));
  for (const k of due) {
    const next = pl.written?.[k];
    if (next === undefined) delete written[k]; else written[k] = next;
  }
  const marks = (key: "open" | "unsure"): Partial<ObjectNoteState> => { const keys = (pl[key] ?? []).filter((k) => due.has(k) || n[key]?.includes(k)); return keys.length > 0 ? { [key]: keys } : {}; };
  const { open: _o, unsure: _u, ...rest } = withoutMark(n);
  const next: ObjectNoteState = { ...rest, path: note.path, written, ...marks("open"), ...marks("unsure") };
  const [set, unset] = pl.op === "update" ? [pick(pl.set), only(pl.unset)] : [{}, []];
  const told = { handEdited: only(pl.handEdited), ...(pl.linkKept ? { linkKept: pl.linkKept } : {}), quiet: only(pl.quiet), asked: only(pl.asked), ...marks("open"), ...marks("unsure") };
  const base = { path: note.path, uid: i.object.uid, ...(rid === "" ? {} : { recurrenceId: rid }), written, hash: n.hash };
  if (Object.keys(set).length > 0 || unset.length > 0 || (pl.op === "update" && pl.body !== undefined)) {
    const update = pl as Extract<NotePlan, { op: "update" }>;
    return { note: next, plan: { op: "update", ...base, set, unset, ...(update.body !== undefined ? { body: update.body, zone: v.block } : {}), ...told, seen: pick(update.seen) } };
  }
  const quietly = told.handEdited.length === 0 && told.asked.length === 0 && (told.linkKept ?? []).length === 0;
  return { note: next, ...(quietly ? {} : { plan: { op: "skip" as const, ...base, reason: "unchanged" as const, ...told } }) };
}
