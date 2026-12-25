// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/core/commands/todo-commands.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { TodoData } from "../ical";
import { frontmatterList, wikilinkDate, wikilinkPlainText } from "../../../../kit/frontmatter";
import { parseTodos, primaryTodo } from "../ical";
import { newTodoIcs } from "../ical";
import { reverseStatus, reversePriority } from "../mirror/todo-reverse";
import { fmKeyFor, type MappingProfile } from "../mirror/profile";
import type { CommandContext, CommandPlan, CommandTarget } from "./types";
import { diffFields, type FieldDiffRow } from "../../../../code-kit/field-diff";

/**
 * Die Server-Felder einer Aufgabe, die aus dem Vault heraus geschrieben werden duerfen.
 *
 * Bewusst NICHT dabei: `completed` und `percent` (die leitet der Statuswechsel ab — sie von
 * Hand schreibbar zu machen erlaubte widerspruechliche Zustaende, s. `applyTodoMutation`),
 * `rrule` (Nicht-Ziel), `uid`/`last_modified` (gehoeren dem Server), `allday`/`tzid` (haengen
 * an `due`/`start` und werden mit ihnen gesetzt).
 *
 * Was hier fehlt, verschwindet nicht still: `planPushHandEdits` meldet es in `skipped`.
 */
export const TODO_SUPPORTED = ["title", "due", "start", "description", "status", "priority", "categories"] as const;

export type TodoServerFeld = (typeof TODO_SUPPORTED)[number];

/**
 * Welches Server-Feld traegt dieser Frontmatter-Schluessel — oder keines?
 *
 * Die eine Stelle, an der diese Frage beantwortet wird. `planTodoHandEdits` braucht die
 * Antwort, um zu mutieren, das Auswahl-Modal, um VORHER anzuzeigen, was nicht mitgeht
 * (Spec §4). Beide auf dieselbe Funktion zu setzen ist der Punkt: zwei Kopien der Regel
 * liefen auseinander, und der Nutzer saehe dann eine Ankuendigung, die das Senden nicht
 * einhaelt — in beide Richtungen unbemerkt, weil kein Test die Haelften vergleicht.
 */
export function todoServerFeld(profile: MappingProfile, fmKey: string): TodoServerFeld | undefined {
  return TODO_SUPPORTED.find((f) => fmKeyFor(profile, f) === fmKey);
}

/** Die Teilmenge der geaenderten Frontmatter-Schluessel, fuer die es kein Server-Feld gibt. */
export function nichtUebertragbareKeys(profile: MappingProfile, changedKeys: string[]): string[] {
  return changedKeys.filter((k) => todoServerFeld(profile, k) === undefined);
}

export function hrefOfTodoTarget(target: CommandTarget): string {
  if (!("href" in target) || !target.href) throw new Error("todo command without an href in the target");
  return target.href;
}

/** Ein Feldwert als Anzeigezeile. Der Parametertyp ist bewusst `TodoData[keyof TodoData]`
 *  und nicht `unknown`: die Felder einer Aufgabe sind Text, Zahl, Wahrheitswert oder
 *  Textliste — nie ein Objekt. Mit `unknown` waere `String(v)` fuer ein Objekt
 *  `"[object Object]"`, und der Diff zeigte dem Nutzer Unsinn statt eines Werts. */
function zeile(v: TodoData[keyof TodoData]): string | undefined {
  if (v === undefined) return undefined;
  return Array.isArray(v) ? v.join(", ") : String(v);
}

const TODO_DIFF_FIELDS = ["summary", "due", "start", "description", "status", "priority", "categories"] as const;

/**
 * Vorher/Nachher je Feld — die Vorlage fuer die Diff-Tabelle im Vorschau-Modal.
 *
 * `before === undefined` ist der Erstanlage-Fall (es gibt kein Vorher); die Darstellung zeigt
 * dann nur die Nachher-Spalte.
 */
export function diffTodoFields(before: TodoData | undefined, after: TodoData): FieldDiffRow[] {
  return diffFields<TodoData, (typeof TODO_DIFF_FIELDS)[number]>(before, after, TODO_DIFF_FIELDS, { value: (r, k) => zeile(r[k]) });
}

/** Liest einen Frontmatter-Wert ueber die Profil-Abbildung statt ueber einen festen Namen —
 *  `start` heisst im Default-Profil `scheduled`, `categories` heisst `tags`. Wer den
 *  Server-Feldnamen als Frontmatter-Key nimmt, findet nichts und legt still eine leere
 *  Aufgabe an. */
function fmWert(ctx: CommandContext, fm: Record<string, unknown>, serverField: string): unknown {
  const key = fmKeyFor(ctx.profile, serverField);
  return key === null ? undefined : fm[key];
}

/** Der eine Wert eines Felds: eine Liste mit genau einem Element zählt als dieser. */
const single = (v: unknown): unknown => (Array.isArray(v) && v.length === 1 ? v[0] : v);

function text(value: unknown): string | undefined {
  const v = single(value);
  const plain = typeof v === "string" && v.length > 0 ? wikilinkPlainText(v) : undefined;
  return plain?.includes("[[") ? undefined : plain;
}

/** Ein Titel, den kein Klartext-Leser auflöst, geht ohne Klammern statt leer; die Notiz behält ihn (`keep`). */
function stripped(value: unknown): string {
  const v = single(value);
  return typeof v === "string" ? wikilinkPlainText(v).replace(/\[\[|\]\]/g, "") : "";
}

/** Datumsfeld: ein Link ohne Datum gilt als nicht gesetzt (er würde beim Bau des VTODO werfen). */
function datum(value: unknown): string | undefined {
  const v = single(value);
  const date = typeof v === "string" && v.length > 0 ? (wikilinkDate(v) ?? undefined) : undefined;
  return date !== v && date?.startsWith("--") ? undefined : date;
}

/**
 * Eine im Vault entstandene Aufgabe zum Server-Objekt machen.
 *
 * Die UID wird hier erzeugt, nicht vom Server vergeben: CalDAV verlangt sie im Body, und der
 * Name der Ressource leitet sich davon ab. Beide muessen uebereinstimmen — laufen sie
 * auseinander, findet der naechste Sync die Notiz nicht wieder. `ctx.rand` ist injizierbar,
 * damit der Test einen festen Namen bekommt.
 *
 * `createsNew: true` waehlt in `executeCommandPlanLocked` den `If-None-Match: *`-Header. Das
 * schuetzt gegen eine Ressource, die zwischen Planung und Ausfuehrung unter demselben Namen
 * entstanden ist — unwahrscheinlich, aber der Header kostet nichts und die Alternative waere
 * ein stilles Ueberschreiben.
 *
 * Status und Prioritaet laufen ueber dieselbe bewahrende Rueckabbildung wie beim
 * Zurueckschreiben. Beim Anlegen gibt es kein "Vorher", also ist `alt` immer `undefined`;
 * liefert die Abbildung nichts, faellt `newTodoIcs` auf `NEEDS-ACTION` zurueck statt zu raten.
 */
export function planTodoCreate(ctx: CommandContext, frontmatter: Record<string, unknown>, notePath?: string): CommandPlan {
  const uid = `cn-${Math.floor(ctx.rand() * 1e9).toString(36)}-${ctx.now.getTime().toString(36)}@calendar-notes`;
  const status = reverseStatus(ctx.profile, undefined, fmWert(ctx, frontmatter, "status"));
  const prio = reversePriority(ctx.profile, undefined, fmWert(ctx, frontmatter, "priority"));
  const kategorien = fmWert(ctx, frontmatter, "categories");
  const categories = frontmatterList(kategorien).map(wikilinkPlainText).filter((c) => c !== "" && !c.includes("[["));
  const due = datum(fmWert(ctx, frontmatter, "due"));
  const start = datum(fmWert(ctx, frontmatter, "start"));
  const title = text(fmWert(ctx, frontmatter, "title"));
  const beschreibung = text(fmWert(ctx, frontmatter, "description"));
  const newRaw = newTodoIcs({
    uid,
    summary: title ?? stripped(fmWert(ctx, frontmatter, "title")),
    ...(due !== undefined ? { due } : {}),
    ...(start !== undefined ? { start } : {}),
    ...(beschreibung !== undefined ? { description: beschreibung } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(typeof prio === "number" ? { priority: prio } : {}),
    ...(categories.length > 0 ? { categories } : {}),
  }, { now: ctx.now });
  const after = primaryTodo(parseTodos(newRaw));
  if (!after) throw new Error("planTodoCreate: the generated ICS holds no VTODO");
  // Gefüllt, aber nicht sendbar (Datumsfeld mit Link ohne Datum, Abbildung, mehrere Werte): wird genannt und bleibt in der Notiz.
  const sent = { title, due, start, description: beschreibung, categories: categories.length > 0 ? categories : undefined };
  const keep = (Object.keys(sent) as (keyof typeof sent)[]).flatMap((field) => {
    const key = fmKeyFor(ctx.profile, field);
    const value = key === null ? undefined : frontmatter[key];
    const filled = value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0);
    return key !== null && filled && sent[field] === undefined ? [key] : [];
  });
  return {
    ...(keep.length > 0 ? { keep } : {}),
    commandId: "todo.create", target: ctx.target,
    summary: "Create task on the server", summaryKey: "plan.todo.create.summary", summaryArgs: [],
    diff: diffTodoFields(undefined, after), newRaw,
    contentType: "text/calendar", hrefForPut: `${ctx.collection.href}${uid}.ics`, createsNew: true,
    // Die Ausgangsnotiz beansprucht die erzeugte UID — sonst legt der Resync danach eine
    // zweite Notiz an, s. `CommandPlan.claimsNote`.
    ...(notePath !== undefined ? { claimsNote: { path: notePath, uid } } : {}),
  };
}
