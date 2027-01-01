// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/sync/hand-decisions.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { errorMessage } from "../../../../code-kit/error-message";
import { bareLinkText, frontmatterList, keepUserLinks } from "../../../../kit/frontmatter";
import { fmEquals } from "../mirror/hash";
import { noteOfEntry } from "../mirror/apply";
import type { ExistingNote, NotePlan } from "../mirror/plan";
import { boundKeys, mirroredKeys, type FmVal, type MappingProfile } from "../mirror/profile";
import { effectiveProfile, sourceOf, type CollectionConfig } from "../settings";
import type { CollectionState, ObjectNoteState, ObjectState } from "../state/collection-state";
import { protectStored } from "../transform/protect-delta";
import { hasPlaceholder } from "../../../../kit/placeholder-names";
import { isWrittenValue, linksAgree } from "../../../../kit/written-value";
import { findPlaceholders } from "../../../../code-kit/placeholder";
import type { SyncDeps } from "./types";

/** Eine Stelle, an der Notiz und Server dasselbe Feld geändert haben. */
export interface OpenDecision {
  source: string;
  /** `hrefPath` des Objekts und Kennung des Vorkommens (`""`: die Notiz des Objekts). */
  href: string;
  rid: string;
  path: string;
  key: string;
  /** Fehlt, wenn die Notiz das Feld nicht (mehr) trägt; das gibt es nur neben einer anderen Zeile derselben Angabe. */
  note?: unknown;
  /** Fehlt, wenn der Server das Feld entfernt hat. */
  server?: FmVal;
  /** Gehört zu einer Angabe aus mehreren Feldern (Beginn, Ende, ganztägig): sie werden nur gemeinsam entschieden, und jedes Feld, in dem Notiz und Server sich unterscheiden, hat eine Zeile. */
  bound?: boolean;
}
/** Die Antwort trägt die gezeigten Werte mit: hat sich einer davon geändert, gilt sie nicht. */
export type HandDecision = OpenDecision & { choice: "note" | "server" };

export interface DecisionOutcome {
  applied: number;
  /** Antworten auf Werte, die inzwischen andere sind; ihre Frage bleibt offen. */
  stale: number;
  /** „Server übernehmen“ in einer Sammlung, deren gespeicherter Stand noch aus der anderen Stellung des Pseudonymisierens stammt: erst ein Neuaufbau macht ihn brauchbar. */
  outdated: number;
  failed: { path: string; message: string }[];
}

/** Was das Fenster zeigt: die Fragen und dahinter die Werte, deren Herkunft niemand kennt. */
const asking = (n: ObjectNoteState): string[] => [...new Set([...(n.open ?? []), ...(n.unsure ?? [])])];

/** Notiz und Server sagen dasselbe: die Frage ist beantwortet. Ein geleertes Feld ist keine Antwort. */
const settled = (n: ObjectNoteState, note: ExistingNote, key: string): boolean => n.written[key] !== undefined && fmEquals(bareLinkText(note.frontmatter[key]), n.written[key], { linkAware: true }) && linksAgree(bareLinkText(note.frontmatter[key]), n.written[key]);

function openOf(n: ObjectNoteState, note: ExistingNote, profile: MappingProfile): Pick<OpenDecision, "key" | "note" | "server" | "bound">[] {
  const mirrored = mirroredKeys(profile);
  const bound = boundKeys(profile);
  const valueOf = (key: string): unknown => bareLinkText(note.frontmatter[key]);
  const keys = asking(n).filter((key) => mirrored.includes(key) && frontmatterList(valueOf(key)).length > 0 && !settled(n, note, key));
  // Entschieden wird eine gebundene Angabe im Ganzen, also steht auch alles da, was die Antwort ändert: das später verlegte oder geleerte Ende neben dem Beginn, nach dem gefragt ist.
  if (keys.some((key) => bound.includes(key))) keys.push(...bound.filter((key) => {
    if (keys.includes(key)) return false;
    const [value, server] = [valueOf(key), n.written[key]];
    return server === undefined ? frontmatterList(value).length > 0 : !isWrittenValue(value, server);
  }));
  return keys.map((key) => ({ key, note: valueOf(key), ...(n.written[key] !== undefined ? { server: n.written[key] } : {}), ...(bound.includes(key) ? { bound: true } : {}) }));
}

/** Streicht beantwortete Fragen aus dem Stand, sonst stünden sie nach der nächsten Handänderung wieder da. */
export function withoutSettled(state: CollectionState, find: (uid: string, rid: string, path: string) => ExistingNote | undefined): CollectionState {
  const objects = { ...state.objects };
  for (const [href, o] of Object.entries(objects)) {
    if (!Object.values(o.notes).some((n) => asking(n).length > 0)) continue;
    objects[href] = { ...o, notes: Object.fromEntries(Object.entries(o.notes).map(([rid, n]) => {
      const note = asking(n).length > 0 ? find(o.uid, rid, n.path) : undefined;
      return [rid, note ? without(n, (k) => settled(n, note, k)) : n];
    })) };
  }
  return { ...state, objects };
}

function without(n: ObjectNoteState, done: (key: string) => boolean): ObjectNoteState {
  const { open = [], unsure = [], ...rest } = n;
  const [asked, doubtful] = [open, unsure].map((keys) => keys.filter((k) => !done(k)));
  return { ...rest, ...(asked!.length > 0 ? { open: asked! } : {}), ...(doubtful!.length > 0 ? { unsure: doubtful! } : {}) };
}

/** Trägt der gespeicherte Serverwert die Form, die der Schalter „Pseudonymisieren“ jetzt verlangt? Sonst schriebe die Antwort Klartext in eine geschützte Notiz oder einen Platzhalter in eine
 *  ungeschützte. Ein Rohtext mit Platzhaltern ist geschützt; ohne einen entscheidet der Pseudonymizer, ob es etwas zu ersetzen gäbe. */
async function inForm(deps: SyncDeps, col: CollectionConfig, profile: MappingProfile, state: CollectionState, href: string, o: ObjectState, values: (FmVal | undefined)[]): Promise<boolean> {
  const mode = col.pseudonymize ?? "off";
  if (mode === "off") return !values.some(hasPlaceholder);
  if (profile.kind === "todo" || findPlaceholders(o.raw).length > 0) return true;
  const checked = await protectStored({ ...state, objects: { [href]: o } }, { kind: profile.kind, mode, port: deps.protectPort?.(mode) }, new Map());
  return checked.objects[href]!.unprotected !== true && findPlaceholders(checked.objects[href]!.raw).length === 0;
}

interface Source { source: string; col: CollectionConfig; profile: MappingProfile; state: CollectionState; find: (uid: string, rid: string, path: string) => ExistingNote | undefined }

async function eachSource(deps: SyncDeps, visit: (s: Source) => Promise<void> | void, only?: ReadonlySet<string>): Promise<void> {
  const settings = deps.settings();
  for (const col of settings.collections) {
    const source = sourceOf(col);
    const profile = effectiveProfile(settings, col);
    if (!profile || (only && !only.has(source))) continue;
    const state = await deps.stateStore.load(source);
    const paths = Object.values(state.objects).flatMap((o) => Object.values(o.notes).filter((n) => asking(n).length > 0).map((n) => n.path));
    if (paths.length === 0) continue;
    const lookup = await deps.lookupFor(profile, paths);
    await visit({ source, col, profile, state, find: (uid, rid, path) => noteOfEntry(lookup, profile, source, uid, rid, path) });
  }
}

/** Alle offenen Entscheidungen mit den Werten, wie sie jetzt dastehen; was sich erledigt hat, fehlt. */
export async function listHandDecisions(deps: SyncDeps): Promise<OpenDecision[]> {
  const out: OpenDecision[] = [];
  await eachSource(deps, ({ source, profile, state, find }) => {
    for (const [href, o] of Object.entries(state.objects)) for (const [rid, n] of Object.entries(o.notes)) {
      const note = asking(n).length > 0 ? find(o.uid, rid, n.path) : undefined;
      if (note) out.push(...openOf(n, note, profile).map((f) => ({ source, href, rid, path: note.path, ...f })));
    }
  });
  return out;
}

/** Führt die Antworten aus, ohne den Server zu fragen: „Notiz“ schließt nur die Frage, „Server“ schreibt den gespeicherten Serverwert in die Notiz. Der Stand hält
 *  den Serverwert schon, deshalb fragt erst seine nächste Änderung wieder. `busy`: ein Abgleich läuft, nichts ist geschehen. */
export async function applyHandDecisions(deps: SyncDeps, decisions: readonly HandDecision[]): Promise<DecisionOutcome | "busy"> {
  if (!deps.busy.tryAcquire()) return "busy";
  try {
    const out: DecisionOutcome = { applied: 0, stale: 0, outdated: 0, failed: [] };
    let seen = 0;
    await eachSource(deps, async ({ source, col, profile, state, find }) => {
      const objects = { ...state.objects };
      const groups = new Map<string, HandDecision[]>();
      for (const d of decisions) if (d.source === source) groups.set(`${d.rid}\n${d.href}`, [...(groups.get(`${d.rid}\n${d.href}`) ?? []), d]);
      try {
        for (const group of groups.values()) {
          seen += group.length;
          const { href, rid } = group[0]!;
          const o = objects[href];
          const n = o?.notes[rid];
          const note = n && find(o.uid, rid, n.path);
          const live = new Map(note ? openOf(n, note, profile).map((f) => [f.key, f]) : []);
          const bound = boundKeys(profile);
          const current = (d: HandDecision): boolean => {
            const now = live.get(d.key);
            return now !== undefined && fmEquals(now.note, d.note) && fmEquals(now.server, d.server);
          };
          // Eine gebundene Angabe gilt ganz oder gar nicht: jede Zeile beantwortet, alle gleich, keine inzwischen anders.
          const together = group.filter((d) => bound.includes(d.key));
          const whole = together.every((d) => current(d) && d.choice === together[0]!.choice) && [...live.values()].every((f) => !f.bound || together.some((d) => d.key === f.key));
          const valid = group.filter((d) => (bound.includes(d.key) ? whole : current(d)));
          out.stale += group.length - valid.length;
          if (!o || !n || !note || valid.length === 0) continue;
          const taken = valid.filter((d) => d.choice === "server").map((d) => d.key);
          if (taken.length > 0) {
            if (!(await inForm(deps, col, profile, state, href, o, taken.map((k) => n.written[k])))) {
              out.outdated += valid.length;
              continue;
            }
            const set = Object.fromEntries(taken.flatMap((k) => (n.written[k] === undefined ? [] : [[k, keepUserLinks(bareLinkText(note.frontmatter[k]), n.written[k])] as const])));
            const plan: NotePlan = {
              op: "update", path: note.path, uid: o.uid, ...(rid === "" ? {} : { recurrenceId: rid }), set, unset: taken.filter((k) => n.written[k] === undefined && Object.hasOwn(note.frontmatter, k)),
              written: n.written, hash: n.hash, handEdited: taken, seen: Object.fromEntries(taken.map((k) => [k, note.frontmatter[k]])),
            };
            try {
              await deps.executor.execute(plan, profile);
            } catch (e) {
              out.failed.push({ path: note.path, message: errorMessage(e) });
              continue;
            }
            deps.events?.emit("changed", { path: plan.path, op: plan.op, uid: plan.uid });
          }
          out.applied += valid.length;
          const emptied = [...new Set([...(n.emptied ?? []), ...valid.filter((d) => d.choice === "note" && frontmatterList(d.note).length === 0).map((d) => d.key)])];
          objects[href] = { ...o, notes: { ...o.notes, [rid]: { ...without(n, (k) => valid.some((d) => d.key === k)), ...(emptied.length > 0 ? { emptied } : {}) } } };
        }
      } finally {
        // Geschrieben ist geschrieben: scheitert nur der Stand, bleibt die Zahl der Entscheidungen richtig, und beantwortete Fragen erkennt der nächste Lauf an der Notiz.
        await deps.stateStore.save({ ...state, objects }).catch((e: unknown) => { out.failed.push({ path: "", message: errorMessage(e) }); });
      }
    }, new Set(decisions.map((d) => d.source)));
    // Antworten, deren Sammlung oder Frage es nicht mehr gibt.
    out.stale += decisions.length - seen;
    return out;
  } finally {
    deps.busy.release();
  }
}
