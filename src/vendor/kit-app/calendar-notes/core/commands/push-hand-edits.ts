// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/commands/push-hand-edits.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { asReadNow } from "../../../../kit/vcard-raw-shape";
import { scalarToString as str } from "../../../../code-kit/string-list";
import { boundKeys, fmKeyFor, type FmVal, type MappingProfile } from "../mirror/profile";
import { contactValues, toFrontmatter } from "../mirror/fields";
import { fmEquals } from "../mirror/hash";
import { frontmatterList, keepUserLinks, wikilinkDate, wikilinkPlainText } from "../../../../kit/frontmatter";
import { parseEvents, primaryEvent } from "../ical";
import { parseTodos, primaryTodo } from "../ical";
import { applyTodoMutation, type TodoMutation } from "../ical";
import { reverseStatus, reversePriority } from "../mirror/todo-reverse";
import { diffTodoFields, hrefOfTodoTarget, todoServerFeld } from "./todo-commands";
import { applyMutation, type EventMutation } from "../ical";
import { parseContact } from "../ical";
import { applyContactMutation, type ContactMutation } from "../ical";
import { diffEventFields, hrefOfEventTarget } from "./event-commands";
import { diffContactFields, hrefOfContactTarget } from "./contact-commands";
import type { CommandContext, CommandPlan } from "./types";
import { assertNever } from "../mirror/kind";
import { CoreError } from "../errors";

export interface SkippedField {
  key: string;
  reason: string;
  /** Ohne diese Angabe: das Feld ist nicht sendbar. `undecided`: welcher Wert gilt, ist offen. `allDay`: eine Seite ganztägig, die andere mit Uhrzeit. */
  why?: "undecided" | "allDay";
}

/** Die Fragen und die Felder ungewisser Herkunft aus dem gespeicherten Stand der Notiz. */
export interface HandMarks {
  open?: readonly string[];
  unsure?: readonly string[];
}

/** Ein Wert ungewisser Herkunft kann ein überholter Serverwert sein. Bei Zeiten zählt auch die offene Frage, und zwar für die ganze Angabe: die Uhrzeit der Notiz
 *  meint den Stand von vor der Änderung, also vielleicht eine andere Zone. Ein geleertes Feld ist immer die eigene Tat. */
function undecided(profile: MappingProfile, frontmatter: Record<string, unknown>, keys: string[], marks: HandMarks): string[] {
  const filled = (k: string): boolean => frontmatterList(frontmatter[k]).length > 0;
  const bound = profile.kind === "event" ? boundKeys(profile) : [];
  const timeInDoubt = bound.some((k) => filled(k) && (marks.open?.includes(k) || marks.unsure?.includes(k)));
  return keys.filter((k) => filled(k) && (marks.unsure?.includes(k) || (timeInDoubt && bound.includes(k))));
}

export interface PushHandEditsResult {
  plan: CommandPlan | null;
  skipped: SkippedField[];
}

const EVENT_SUPPORTED = ["title", "location", "url", "description", "start", "end"] as const;
const CONTACT_SUPPORTED = ["email", "tel_cell", "tel_home", "tel_work", "org", "title", "note", "bday", "fn"] as const;

function nullableStr(v: unknown): string | null {
  const s = str(v);
  return s === undefined || s === "" ? null : s;
}

/** Ein Link, dessen Text der Server schon als Klartext führt, wird als dieser Klartext gesendet. */
function unlinked(values: string[], written: FmVal | undefined): string[] {
  const plain = Array.isArray(written) ? written : [];
  return values.map((v) => plain.find((w) => fmEquals(keepUserLinks(v, w), v)) ?? v);
}

const DATE_FIELDS = new Set(["start", "end", "due", "bday"]);
const UNSENDABLE = "the value cannot be sent: a link without a date, an empty link, a nested value or a list where one value belongs";

/** Eine Abbildung (YAML-Objekt) ist kein Wert, den der Server führen kann. */
const isObject = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v);

/** Ein Link, den `wikilinkPlainText` nicht auflöst (Klammer im Alias, Zeilenumbruch), ginge mit Klammern hinaus; führt der Server selbst solche Klammern, ist es sein Text. */
const rawLink = (text: string, written: FmVal | undefined): boolean => text.includes("[[") && ![written].flat().some((w) => typeof w === "string" && w.includes("[["));

/** Der Notizwert eines einwertigen Felds, wie er zum Server darf: nie mit eckigen Klammern. `undefined`: nicht sendbar (Datumsfeld mit Link ohne Datum, leerer Link,
 *  mehrere Werte), das Feld wird übersprungen, statt den Serverwert zu löschen. */
function sendable(value: unknown, field: string, written: FmVal | undefined): unknown {
  if (Array.isArray(value)) return value.length === 0 ? null : value.length === 1 ? sendable(value[0], field, written) : undefined;
  if (typeof value !== "string") return isObject(value) ? undefined : value;
  if (DATE_FIELDS.has(field)) {
    const date = wikilinkDate(value) ?? undefined;
    return date !== value && date?.startsWith("--") && field !== "bday" ? undefined : date;
  }
  const text = wikilinkPlainText(unlinked([value], written === undefined ? undefined : [written].flat().map(String))[0]!);
  return (text === "" && value !== "") || rawLink(text, written) ? undefined : text;
}

/** Ein gesetzter Wert, den die Abbildung nicht kennt: er geht nicht mit und muss in der Notiz bleiben. */
const unmapped = (map: object | undefined, value: unknown): boolean => value !== undefined && value !== null && value !== "" && !(Object.values((map ?? {}) as Record<string, unknown>)).includes(value);

function handEditedKeys(frontmatter: Record<string, unknown>, prevWritten: Record<string, FmVal>): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(prevWritten)) if (!fmEquals(frontmatter[k], keepUserLinks(frontmatter[k], v))) keys.push(k);
  return keys;
}

function planEventHandEdits(ctx: CommandContext, frontmatter: Record<string, unknown>, prevWritten: Record<string, FmVal>, keys: string[], skipped: SkippedField[]): CommandPlan | null {
  const before = ctx.raw;
  // Geändert würde der erste Eintrag des Objekts, also die ganze Serie samt der Vorkommen, um die es nicht geht.
  if (frontmatterList(frontmatter[ctx.profile.recurrenceIdField]).length > 0) throw new CoreError("occurrenceNote", "push-hand-edits: the note is one occurrence of a series");
  if (before === undefined) throw new CoreError("noRaw", "push-hand-edits: no raw data available", ["push-hand-edits"]);
  const beforeEv = primaryEvent(parseEvents(before));
  if (!beforeEv) throw new CoreError("noVevent", "push-hand-edits: no VEVENT present");
  const mutations: EventMutation[] = [];
  let times: { start?: string; end?: string } | undefined;
  for (const fmKey of keys) {
    const sf = EVENT_SUPPORTED.find((f) => fmKeyFor(ctx.profile, f) === fmKey);
    if (!sf) { skipped.push({ key: fmKey, reason: "kein unterstuetztes Server-Feld fuer dieses Frontmatter-Feld" }); continue; }
    const raw = sendable(frontmatter[fmKey], sf, prevWritten[fmKey]);
    if (raw === undefined && frontmatter[fmKey] !== undefined) { skipped.push({ key: fmKey, reason: UNSENDABLE }); continue; }
    switch (sf) {
      case "title": mutations.push({ kind: "summary", summary: str(raw) ?? "" }); break;
      case "location": mutations.push({ kind: "location", location: nullableStr(raw) }); break;
      case "url": mutations.push({ kind: "url", url: nullableStr(raw) }); break;
      case "description": mutations.push({ kind: "description", description: nullableStr(raw) }); break;
      case "start": times = { ...times, start: str(raw) }; break;
      case "end": times = { ...times, end: str(raw) }; break;
    }
  }
  // Ein Datum ohne Uhrzeit an einem Termin mit Uhrzeit (oder umgekehrt) ergäbe Ende gleich Beginn oder einen kaputten Eintrag.
  const misfit = (v: string | undefined): boolean => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) !== beforeEv.allDay;
  if (times && (misfit(times.start) || misfit(times.end))) {
    for (const sf of ["start", "end"] as const) if (sf in times) skipped.push({ key: fmKeyFor(ctx.profile, sf)!, reason: "all-day on one side only", why: "allDay" });
  } else if (times) mutations.push({ kind: "times", start: times.start ?? beforeEv.start, end: times.end ?? beforeEv.end, allDay: beforeEv.allDay, tzid: beforeEv.tzid });
  if (mutations.length === 0) return null;
  const newRaw = mutations.reduce((raw, m) => applyMutation(raw, m, { now: ctx.now }), before);
  const afterEv = primaryEvent(parseEvents(newRaw));
  if (!afterEv) throw new CoreError("noVeventAfter", "push-hand-edits: no VEVENT after the change", ["push-hand-edits"]);
  const diff = diffEventFields(beforeEv, afterEv);
  return {
    commandId: "push-hand-edits", target: ctx.target,
    summary: "Write hand edits to the server", summaryKey: "plan.push-hand-edits.summary", summaryArgs: [],
    diff, newRaw, fromRaw: before,
    etag: ctx.etag, contentType: "text/calendar", hrefForPut: hrefOfEventTarget(ctx.target), createsNew: false,
  };
}

function planContactHandEdits(ctx: CommandContext, frontmatter: Record<string, unknown>, prevWritten: Record<string, FmVal>, keys: string[], skipped: SkippedField[]): CommandPlan | null {
  const before = ctx.raw;
  if (before === undefined) throw new CoreError("noRaw", "push-hand-edits: no raw data available", ["push-hand-edits"]);
  const beforeContact = parseContact(before);
  const mutations: ContactMutation[] = [];
  for (const fmKey of keys) {
    const sf = CONTACT_SUPPORTED.find((f) => fmKeyFor(ctx.profile, f) === fmKey);
    if (!sf) { skipped.push({ key: fmKey, reason: "kein unterstuetztes Server-Feld fuer dieses Frontmatter-Feld" }); continue; }
    const raw = sendable(frontmatter[fmKey], sf, prevWritten[fmKey]);
    if (raw === undefined && frontmatter[fmKey] !== undefined) { skipped.push({ key: fmKey, reason: UNSENDABLE }); continue; }
    switch (sf) {
      case "fn": mutations.push({ kind: "fn", fn: str(raw) ?? "" }); break;
      case "title": mutations.push({ kind: "title", title: nullableStr(raw) }); break;
      case "note": mutations.push({ kind: "note", note: nullableStr(raw) }); break;
      case "bday": mutations.push({ kind: "bday", bday: nullableStr(raw) }); break;
      case "org": {
        const s = str(raw);
        mutations.push({ kind: "org", org: s ? s.split(" / ").map((x) => x.trim()).filter((x) => x.length > 0) : null });
        break;
      }
      case "email": {
        const prefIdx = beforeContact.emails.findIndex((e) => e.pref);
        const idx: number | "new" = prefIdx >= 0 ? prefIdx : beforeContact.emails.length > 0 ? 0 : "new";
        mutations.push({ kind: "setEmail", index: idx, value: str(raw) ?? "" });
        break;
      }
      case "tel_cell": case "tel_home": case "tel_work": {
        const kind = sf.slice("tel_".length);
        const found = beforeContact.tels.findIndex((t) => t.types.includes(kind));
        const idx: number | "new" = found >= 0 ? found : "new";
        mutations.push({ kind: "setTel", index: idx, value: str(raw) ?? "", types: idx === "new" ? [kind] : undefined });
        break;
      }
    }
  }
  if (mutations.length === 0) return null;
  const newRaw = mutations.reduce((raw, m) => applyContactMutation(raw, m, { now: ctx.now }), before);
  const afterContact = parseContact(newRaw);
  const diff = diffContactFields(beforeContact, afterContact);
  return {
    commandId: "push-hand-edits", target: ctx.target,
    summary: "Write hand edits to the server", summaryKey: "plan.push-hand-edits.summary", summaryArgs: [],
    diff, newRaw, fromRaw: before,
    etag: ctx.etag, contentType: "text/vcard", hrefForPut: hrefOfContactTarget(ctx.target), createsNew: false,
  };
}

/**
 * Handaenderungen an einer Aufgaben-Notiz als Server-Plan.
 *
 * Der Unterschied zu Termin und Kontakt steckt in `status` und `priority`: beide Felder
 * werden NICHT einfach uebernommen, sondern durch die bewahrende Rueckabbildung geschickt
 * (`todo-reverse.ts`). Liefert sie `undefined`, entsteht fuer dieses Feld keine Mutation —
 * der Serverzustand passt weiterhin zum Frontmatter-Wert, es gibt also nichts zu schreiben.
 * Genau daran haengt, dass eine abgebrochene Aufgabe nicht zu einer erledigten wird.
 *
 * Folge fuer den Aufrufer: `keys.length > 0` heisst NICHT, dass ein Plan entsteht. Aendert
 * jemand nur den Status auf einen Wert, der weiter zum Server passt, ist das Ergebnis `null`
 * ohne `skipped`-Eintrag — nichts uebersprungen, nichts zu tun.
 */
function planTodoHandEdits(ctx: CommandContext, frontmatter: Record<string, unknown>, prevWritten: Record<string, FmVal>, keys: string[], skipped: SkippedField[]): CommandPlan | null {
  const before = ctx.raw;
  if (before === undefined) throw new CoreError("noRaw", "push-hand-edits: no raw data available", ["push-hand-edits"]);
  const beforeTodo = primaryTodo(parseTodos(before));
  if (!beforeTodo) throw new CoreError("noVtodo", "push-hand-edits: no VTODO present");
  const mutations: TodoMutation[] = [];
  for (const fmKey of keys) {
    const sf = todoServerFeld(ctx.profile, fmKey);
    if (!sf) { skipped.push({ key: fmKey, reason: "kein unterstuetztes Server-Feld fuer dieses Frontmatter-Feld" }); continue; }
    const raw = sf === "categories" ? frontmatter[fmKey] : sendable(frontmatter[fmKey], sf, prevWritten[fmKey]);
    if (raw === undefined && frontmatter[fmKey] !== undefined) { skipped.push({ key: fmKey, reason: UNSENDABLE }); continue; }
    switch (sf) {
      case "title": mutations.push({ kind: "summary", summary: str(raw) ?? "" }); break;
      case "description": mutations.push({ kind: "description", description: nullableStr(raw) }); break;
      case "due": mutations.push({ kind: "due", due: nullableStr(raw) }); break;
      case "start": mutations.push({ kind: "start", start: nullableStr(raw) }); break;
      case "categories": {
        // Ein ganzer Text, den der Server so als eine Kategorie führt („Müller, Söhne“), wird nicht zerlegt.
        const written = [prevWritten[fmKey]].flat().map(String);
        const whole = typeof raw === "string" && written.includes(raw) ? [raw] : frontmatterList(raw);
        const categories = unlinked(whole, prevWritten[fmKey]).map(wikilinkPlainText).filter((c) => c !== "");
        // Geleert wird nur, was in der Notiz leer ist: ein leerer Link oder ein einzelnes Komma löscht nichts.
        const emptied = raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.every((c) => c === null || c === ""));
        const unsendable = [raw].flat().some(isObject) || (categories.length === 0 && !emptied) || categories.some((c) => rawLink(c, prevWritten[fmKey]));
        if (unsendable) skipped.push({ key: fmKey, reason: UNSENDABLE });
        else mutations.push({ kind: "categories", categories });
        break;
      }
      case "status": {
        const s = reverseStatus(ctx.profile, beforeTodo.status, raw);
        if (s) mutations.push({ kind: "status", status: s });
        else if (unmapped(ctx.profile.statusMap, raw)) skipped.push({ key: fmKey, reason: UNSENDABLE });
        break;
      }
      case "priority": {
        const p = reversePriority(ctx.profile, beforeTodo.priority, raw);
        if (p !== undefined) mutations.push({ kind: "priority", priority: p });
        else if (unmapped(ctx.profile.priorityMap, raw)) skipped.push({ key: fmKey, reason: UNSENDABLE });
        break;
      }
    }
  }
  if (mutations.length === 0) return null;
  const newRaw = mutations.reduce((raw, m) => applyTodoMutation(raw, m, { now: ctx.now }), before);
  const afterTodo = primaryTodo(parseTodos(newRaw));
  if (!afterTodo) throw new CoreError("noVtodoAfter", "push-hand-edits: no VTODO after the change");
  return {
    commandId: "push-hand-edits", target: ctx.target,
    summary: "Write hand edits to the server", summaryKey: "plan.push-hand-edits.summary", summaryArgs: [],
    diff: diffTodoFields(beforeTodo, afterTodo), newRaw, fromRaw: before,
    etag: ctx.etag, contentType: "text/calendar", hrefForPut: hrefOfTodoTarget(ctx.target), createsNew: false,
  };
}

/** Notiz und Stand eines Kontakts in der heutigen Schreibweise des Lesers (`asReadNow`): sonst gälte ein Rückstrich von damals als Handänderung und ginge als Text zum Server. */
function readNow(ctx: CommandContext, values: Record<string, unknown>): Record<string, unknown> {
  if (ctx.profile.kind !== "contact" || ctx.raw === undefined) return values;
  const server = toFrontmatter(contactValues(parseContact(ctx.raw)), ctx.profile).set;
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, asReadNow(v, server[k])]));
}

export function planPushHandEdits(ctx: CommandContext, noteValues: Record<string, unknown>, written: Record<string, FmVal>, marks: HandMarks = {}): PushHandEditsResult {
  const frontmatter = readNow(ctx, noteValues);
  const prevWritten = readNow(ctx, written) as Record<string, FmVal>;
  const edited = handEditedKeys(frontmatter, prevWritten);
  const held = undecided(ctx.profile, frontmatter, edited, marks);
  const keys = edited.filter((k) => !held.includes(k));
  const skipped: SkippedField[] = held.map((key) => ({ key, reason: "undecided", why: "undecided" }));
  if (keys.length === 0) return { plan: null, skipped };
  let plan: CommandPlan | null;
  if (ctx.profile.kind === "event") plan = planEventHandEdits(ctx, frontmatter, prevWritten, keys, skipped);
  else if (ctx.profile.kind === "contact") plan = planContactHandEdits(ctx, frontmatter, prevWritten, keys, skipped);
  else if (ctx.profile.kind === "todo") plan = planTodoHandEdits(ctx, frontmatter, prevWritten, keys, skipped);
  else assertNever(ctx.profile.kind, "Hand-Edits");
  return { plan: plan && skipped.length > 0 ? { ...plan, keep: skipped.map((s) => s.key) } : plan, skipped };
}
