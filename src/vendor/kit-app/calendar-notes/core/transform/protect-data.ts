// vendored from obsidian-kit@0.164.4, src/apps/calendar-notes/core/transform/protect-data.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Termin und Kontakt gehen durch den Pseudonymizer, bevor aus ihnen Werte, Block, Dateiname und Prüfsumme werden (Welle 48, p-cal; Spec `2026-12-17-pseudonymisieren-design`).
//
// Rein: der Port `(req) => Promise<PortOutcome>` kommt hinein, die obsidian-Schicht bindet ihn an `pseudonymizeFor(app, mode, req)` (Kit, `obsidian/pseudonymizer-call`). Der Schalter
// Aus / Wenn verfügbar / Verlangt und der Rückfall ohne Plugin entscheidet dort, nicht hier; diese Funktion ruft den Port nur nicht, wenn nichts zu schützen ist.
//
// Es wird die geparste Datenstruktur ersetzt, nicht erst das Ergebnis: Werte, Block UND Dateiname leiten sich aus ihr ab, ein Dateiname aus dem Klarnamen wäre sonst ein Klartextweg.
// Gesperrt (nie gesendet, nie ersetzt): UID, Wiederholungs-Kennung, Zeitwerte, Zeitzone, Serie (RRULE, EXDATE), Status, Kategorien, Änderungsstempel, Foto.
// Zusagen: alles oder nichts (fehlt im Ergebnis ein gesendeter Teil, ist es `error/incomplete`); der Ausgang ist ein Wert, die Funktion wirft nie; das Original bleibt unverändert.
import type { TransformEntity, TransformPart, TransformRequest, TransformResult } from "../../../../kit/pseudonymizer-source";
import { errorMessage } from "../../../../code-kit/error-message";
import type { ContactData, EventData } from "../ical";
import { shapeAdr, unfoldLines } from "../../../../kit/vcard-raw-shape";

/** Der Ausgang des Ports; dieselbe Form wie `PseudonymizeOutcome` im Kit (src/core importiert nicht aus der obsidian-Schicht). */
export type PortOutcome =
  | { kind: "pseudonymized"; result: TransformResult }
  | { kind: "plain"; reason: string }
  | { kind: "wait"; reason: string; message: string }
  | { kind: "error"; reason: string; message: string };
export type ProtectPort = (req: TransformRequest) => Promise<PortOutcome>;

export type ProtectKind = "contact" | "event";
export const PROTECT_CALLER = "calendar-notes";

export type ProtectOutcome =
  /** `plain`: der Port hat „Klartext weiter“ gesagt (Aus, oder Wenn verfügbar ohne Plugin); `data` ist dann das Original. */
  | { kind: "data"; data: ContactData | EventData; plain?: true }
  /** Nichts schreiben, später wiederholen. */
  | { kind: "wait"; reason: string; message: string }
  | { kind: "error"; reason: string; message: string };

interface Slot { id: string; kind: "line" | "text"; value: string; set: (v: string) => void }

function addSlot(slots: Slot[], id: string, kind: Slot["kind"], value: string | undefined, set: (v: string) => void): void {
  if (typeof value === "string" && value !== "") slots.push({ id, kind, value, set });
}

function eventSlots(e: EventData, slots: Slot[], entities: TransformEntity[]): void {
  addSlot(slots, "summary", "line", e.summary, (v) => { e.summary = v; });
  addSlot(slots, "description", "text", e.description, (v) => { e.description = v; });
  addSlot(slots, "location", "line", e.location, (v) => { e.location = v; });
  addSlot(slots, "url", "line", e.url, (v) => { e.url = v; });
  const people = [...e.attendees.map((a, i) => ({ label: `attendee.${String(i)}`, a })), ...(e.organizer ? [{ label: "organizer", a: e.organizer }] : [])];
  for (const { label, a } of people) {
    addSlot(slots, `${label}.name`, "line", a.name, (v) => { a.name = v; });
    addSlot(slots, `${label}.email`, "line", a.email, (v) => { a.email = v; });
    const ent: TransformEntity = {};
    if (a.name) ent.name = a.name;
    if (a.email) ent.email = a.email;
    if (ent.name !== undefined || ent.email !== undefined) entities.push(ent);
    if (a.name) entities.push(...nameVariants(a.name));
  }
}

const ADR_PARTS = ["street", "city", "zip", "region", "country", "pobox", "ext"] as const;
/** Die Teile einer Anschrift in lesbarer Reihenfolge, PLZ und Ort zusammen (wie `shapeAdr` im Rohtext). */
function adrLine(a: ContactData["adrs"][number]): string {
  const place = [a.zip, a.city].filter((x): x is string => !!x).join(" ");
  return [a.pobox, a.ext, a.street, place, a.region, a.country].filter((x): x is string => !!x).join(", ");
}

/** Ein Name der Form „Familie, Vorname“ geht zusätzlich als „Vorname Familie“ und in Einzelteilen mit: im Fließtext steht er anders (gemessen: „Bitte Erika anrufen“). */
function nameVariants(name: string): TransformEntity[] {
  const m = /^([^,]+),\s*([^,]+)$/.exec(name.trim());
  if (!m) return [];
  const family = (m[1] ?? "").trim();
  const given = (m[2] ?? "").trim();
  return [{ name: `${given} ${family}` }, { name: given }, { name: family }];
}

/** Namen aus RELATED und X-ABRELATEDNAMES im Rohtext einer vCard: dritte Personen, die in keinem gegliederten Feld stehen. */
function relatedNames(raw: string): string[] {
  const out: string[] = [];
  for (const line of unfoldLines(raw).split(/\r?\n/)) {
    const m = /^(?:[\w-]+\.)?(?:RELATED|X-ABRELATEDNAMES)[^:]*:(.+)$/i.exec(line);
    const v = m?.[1]?.trim();
    if (v && !/^(?:urn|https?|mailto):/i.test(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

const N_PARTS = ["family", "given", "additional", "prefix", "suffix"] as const;

function contactSlots(c: ContactData, slots: Slot[], entities: TransformEntity[]): void {
  addSlot(slots, "fn", "line", c.fn, (v) => { c.fn = v; });
  if (c.n) { const n = c.n; for (const k of N_PARTS) addSlot(slots, `n.${k}`, "line", n[k], (v) => { n[k] = v; }); }
  addSlot(slots, "nickname", "line", c.nickname, (v) => { c.nickname = v; });
  c.org?.forEach((o, i) => addSlot(slots, `org.${String(i)}`, "line", o, (v) => { (c.org as string[])[i] = v; }));
  addSlot(slots, "title", "line", c.title, (v) => { c.title = v; });
  addSlot(slots, "role", "line", c.role, (v) => { c.role = v; });
  c.emails.forEach((t, i) => addSlot(slots, `email.${String(i)}`, "line", t.value, (v) => { t.value = v; }));
  c.tels.forEach((t, i) => addSlot(slots, `tel.${String(i)}`, "line", t.value, (v) => { t.value = v; }));
  c.urls.forEach((t, i) => addSlot(slots, `url.${String(i)}`, "line", t.value, (v) => { t.value = v; }));
  // Eine Anschrift geht als EIN Teil „Straße, Zusatz, PLZ Ort, Region, Land“: PLZ und Ort allein erkennt die Erkennung nicht (gemessen, Review Welle 48). Das Ergebnis steht in `street`, die übrigen Teile entfallen; die Notiz zeigt die Anschrift ohnehin als eine Zeile.
  c.adrs.forEach((a, i) => addSlot(slots, `adr.${String(i)}`, "line", adrLine(a), (v) => { for (const k of ADR_PARTS) delete a[k]; a.street = v; }));
  // Ein Geburtsdatum erkennt die Erkennung nicht und kein Platzhalter bildet ein Datum ab: die Notiz zeigt es im geschützten Modus nicht. Im Rohtext (Zustand) bleibt es, sonst löschte ein Zurückschreiben es beim Anbieter; offen, Task Reste.
  delete c.bday;
  addSlot(slots, "note", "text", c.note, (v) => { c.note = v; });
  const ent: TransformEntity = {};
  if (c.fn) ent.name = c.fn;
  const mail = c.emails[0]?.value;
  if (mail) ent.email = mail;
  if (ent.name !== undefined || ent.email !== undefined) entities.push(ent);
  // Im Rohtext steht der Name auch gegliedert (`N:Familie;Vorname;;;`), dort fände die Erkennung „Anna Muster“ nicht: Vor- und Familienname gehen als eigene bekannte Namen mit.
  for (const part of [c.n?.given, c.n?.family]) if (part && part !== c.fn) entities.push({ name: part });
  if (c.fn) entities.push(...nameVariants(c.fn));
}

/** Kennungen aus X-SOCIALPROFILE (`x-user=` oder das letzte Stück der Adresse): sie nennen die Person, die Erkennung liest sie aus der Adresse nicht. */
function socialHandles(raw: string): string[] {
  const out: string[] = [];
  for (const line of unfoldLines(raw).split(/\r?\n/)) {
    const m = /^(?:[\w-]+\.)?X-SOCIALPROFILE([^:]*):(.+)$/i.exec(line);
    if (!m) continue;
    const v = (/;x-user=([^;:]+)/i.exec(m[1] ?? "")?.[1] ?? /([^/?#]+)\/?$/.exec((m[2] ?? "").replace(/[?#].*$/, ""))?.[1] ?? "").replace(/^@/, "").trim();
    if (v.length > 2 && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Das Ergebnis für ein ganzes Objekt: ersetzte Daten je Notiz (in der Reihenfolge der Eingabe) und, wenn der Rohtext mitging, dessen ersetzte Form. */
export type ProtectObjectOutcome =
  | { kind: "data"; items: (ContactData | EventData)[]; raw?: string; plain?: true }
  | { kind: "wait"; reason: string; message: string }
  | { kind: "error"; reason: string; message: string };

/** Schickt ein ganzes Objekt (alle Notizen eines Termins samt Ausnahmen, oder einen Kontakt) und optional dessen Rohtext in EINER Anfrage durch den Pseudonymizer: ein Prüffenster, eine Entscheidung.
 *  Der Rohtext geht entfaltet mit (`unfoldLines`), die UIDs stehen in `keep` (eine UID wie `x@example.org` sähe sonst wie eine Adresse aus). `data` bleibt unverändert. */
export async function protectObject(kind: ProtectKind, items: (ContactData | EventData)[], raw: string | undefined, port: ProtectPort, opts: { documentKey: string; interactive: boolean; title?: string }): Promise<ProtectObjectOutcome> {
  const copies = items.map((d) => structuredClone(d));
  const slots: Slot[] = [];
  const entities: TransformEntity[] = [];
  copies.forEach((copy, k) => {
    const mine: Slot[] = [];
    if (kind === "event") eventSlots(copy as EventData, mine, entities);
    else contactSlots(copy as ContactData, mine, entities);
    for (const sl of mine) slots.push({ ...sl, id: `${String(k)}:${sl.id}` });
  });
  const rawText = raw === undefined ? undefined : shapeAdr(unfoldLines(raw));
  if (kind === "contact" && raw !== undefined) {
    for (const n of relatedNames(raw)) { entities.push({ name: n }); entities.push(...nameVariants(n)); }
    for (const n of socialHandles(raw)) entities.push({ name: n });
  }
  if (slots.length === 0 && (rawText === undefined || rawText === "")) return { kind: "data", items };

  const parts: TransformPart[] = slots.map((s) => ({ id: s.id, kind: s.kind, value: s.value }));
  if (rawText !== undefined && rawText !== "") parts.push({ id: "raw", kind: "text", value: rawText });
  const keep = [...new Set(items.map((d) => d.uid).filter((u) => u !== ""))];
  const req: TransformRequest = {
    caller: PROTECT_CALLER, documentKey: opts.documentKey, interactive: opts.interactive,
    ...(opts.title !== undefined ? { title: opts.title } : {}), parts, entities, keep,
  };
  let out: PortOutcome;
  try {
    out = await port(req);
  } catch (e) {
    return { kind: "error", reason: "threw", message: errorMessage(e) };
  }
  switch (out.kind) {
    case "plain": return { kind: "data", items, plain: true };
    case "wait": return { kind: "wait", reason: out.reason, message: out.message };
    case "error": return { kind: "error", reason: out.reason, message: out.message };
    case "pseudonymized": {
      const values = new Map(out.result.parts.map((p) => [p.id, p.value]));
      for (const p of parts) if (typeof values.get(p.id) !== "string") return { kind: "error", reason: "incomplete", message: "The pseudonymizer result is missing a part that was sent." };
      for (const s of slots) s.set(values.get(s.id) as string);
      return { kind: "data", items: copies, ...(rawText !== undefined && rawText !== "" ? { raw: values.get("raw") as string } : {}) };
    }
    default: return { kind: "error", reason: "unknown-outcome", message: "Unknown pseudonymizer outcome." };
  }
}

/** Schickt `data` durch den Pseudonymizer. Gibt eine Kopie mit ersetzten Texten zurück; `data` bleibt unverändert. */
export async function protectData(kind: ProtectKind, data: ContactData | EventData, port: ProtectPort, opts: { documentKey: string; interactive: boolean; title?: string }): Promise<ProtectOutcome> {
  const out = await protectObject(kind, [data], undefined, port, opts);
  if (out.kind !== "data") return out;
  const item = out.items[0] as ContactData | EventData;
  return out.plain ? { kind: "data", data: item, plain: true } : { kind: "data", data: item };
}
