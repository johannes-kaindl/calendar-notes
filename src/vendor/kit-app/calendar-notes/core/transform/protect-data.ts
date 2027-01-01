// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/transform/protect-data.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Termin und Kontakt gehen durch den Pseudonymizer, bevor aus ihnen Werte, Block, Dateiname und Prüfsumme werden (Welle 48, p-cal; Spec `2026-12-17-pseudonymisieren-design`).
//
// Rein: der Port `(req) => Promise<PortOutcome>` kommt hinein, die obsidian-Schicht bindet ihn an `pseudonymizeFor(app, mode, req)` (Kit, `obsidian/pseudonymizer-call`). Der Schalter
// Aus / Wenn verfügbar / Verlangt und der Rückfall ohne Plugin entscheidet dort, nicht hier; diese Funktion ruft den Port nur nicht, wenn nichts zu schützen ist.
//
// Es wird die geparste Datenstruktur ersetzt, nicht erst das Ergebnis: Werte, Block UND Dateiname leiten sich aus ihr ab, ein Dateiname aus dem Klarnamen wäre sonst ein Klartextweg.
// Gesperrt (nie gesendet, nie ersetzt): UID, Wiederholungs-Kennung, Zeitwerte, Zeitzone, Serie (RRULE, EXDATE), Status, Kategorien, Änderungsstempel, Foto.
// Zusagen: alles oder nichts (fehlt im Ergebnis ein gesendeter Teil, ist es `error/incomplete`); der Ausgang ist ein Wert, die Funktion wirft nie; das Original bleibt unverändert.
import { findableName, type TransformEntity, type TransformPart, type TransformRequest, type TransformResult } from "../../../../kit/pseudonymizer-source";
import { errorMessage } from "../../../../code-kit/error-message";
import { findPlaceholders } from "../../../../code-kit/placeholder";
import type { ContactData, EventData } from "../ical";
import { markupHider, openBreaks, plainValue, type RawPart, shapeAdr, splitRaw, unfoldLines } from "../../../../kit/vcard-raw-shape";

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

type Hider = ReturnType<typeof markupHider>;
const addName = (slots: Slot[], hider: Hider, id: string, value: string | undefined, set: (v: string) => void): void => { addSlot(slots, id, "line", value === undefined ? undefined : hider.hide(value), (v) => { set(hider.show(v)); }); };

function eventSlots(e: EventData, slots: Slot[], hider: Hider): void {
  addSlot(slots, "summary", "line", e.summary, (v) => { e.summary = v; });
  addSlot(slots, "description", "text", e.description, (v) => { e.description = v; });
  addSlot(slots, "location", "line", e.location, (v) => { e.location = v; });
  addSlot(slots, "url", "line", e.url, (v) => { e.url = v; });
  const people = [...e.attendees.map((a, i) => ({ label: `attendee.${String(i)}`, a })), ...(e.organizer ? [{ label: "organizer", a: e.organizer }] : [])];
  for (const { label, a } of people) {
    addName(slots, hider, `${label}.name`, a.name, (v) => { a.name = v; });
    addSlot(slots, `${label}.email`, "line", a.email, (v) => { a.email = v; });
  }
}
/** Name und Adresse zusammen, danach der Name, wie er im Fließtext anders steht. */
const personOf = (name: string | undefined, email: string | undefined): TransformEntity[] => (name || email ? [{ ...(name ? { name } : {}), ...(email ? { email } : {}) }] : []);
const eventPeople = (e: EventData): TransformEntity[] => [...e.attendees, ...(e.organizer ? [e.organizer] : [])].flatMap((a) => [...personOf(a.name, a.email), ...(a.name ? nameVariants(a.name) : [])]);

const ADR_PARTS = ["street", "city", "zip", "region", "country", "pobox", "ext"] as const;
/** Die Teile einer Anschrift in lesbarer Reihenfolge, PLZ und Ort zusammen (wie `shapeAdr` im Rohtext). */
function adrLine(a: ContactData["adrs"][number]): string {
  const place = [a.zip, a.city].filter((x): x is string => !!x).join(" ");
  return [a.pobox, a.ext, a.street, place, a.region, a.country].filter((x): x is string => !!x).join(", ");
}

/** `findableName`, aber nie ein einzelnes Zeichen, das erst ohne den Rand entsteht (`<p>`, `^n`): als bekannter Name träfe es jedes einzelne „p“ im Termin, auch in `PRODID`, und das Feld `N` eines Kontakts. */
const knownName = (name: string): string => { const core = findableName(name); return core !== name.trim() && [...core].length < 2 ? "" : core; };

const BRACKETS = /\s?(?:\([^()]*\)|\[[^[\]]*\])/g;
/** Wie der Name im Fließtext anders steht: ohne den Zusatz in Klammern („Muster (Vertrieb (Nord))“) und ohne einen Unterstrich zum Sortieren davor, und „Familie, Vorname, Titel“ als „Vorname Familie“ und in Einzelteilen (gemessen: „Bitte Erika anrufen“). */
function nameVariants(name: string): TransformEntity[] {
  let plain = name;
  // Ein Name hat höchstens wenige Klammern ineinander; die Grenze hält eine Klammerflut aus dem Netz linear.
  for (let i = 0; i < 4; i++) plain = plain.replace(BRACKETS, "");
  plain = plain.trim().replace(/^[\s_]+/, "");
  const out: TransformEntity[] = plain === name.trim() ? [] : [{ name: plain }];
  const m = /^([^,]+),([^,]+)(?:,.*)?$/.exec(plain);
  if (!m) return out;
  const family = knownName(m[1] ?? "");
  const given = knownName(m[2] ?? "");
  return [...out, { name: `${given} ${family}`.trim() }, { name: given }, { name: family }];
}

/** Namen aus RELATED und X-ABRELATEDNAMES im Rohtext einer vCard, ohne Maskierung: dritte Personen, die in keinem gegliederten Feld stehen. */
function relatedNames(raw: string): string[] {
  const out: string[] = [];
  for (const line of unfoldLines(raw).split(/\r?\n/)) {
    const m = /^(?:[\w-]+\.)?(?:RELATED|X-ABRELATEDNAMES)[^:]*:(.+)$/i.exec(line);
    const v = plainValue(m?.[1] ?? "").trim();
    if (v && !/^(?:urn|https?|mailto):/i.test(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

const N_PARTS = ["family", "given", "additional", "prefix", "suffix"] as const;

function contactSlots(c: ContactData, slots: Slot[], hider: Hider): void {
  addName(slots, hider, "fn", c.fn, (v) => { c.fn = v; });
  if (c.n) { const n = c.n; for (const k of N_PARTS) addName(slots, hider, `n.${k}`, n[k], (v) => { n[k] = v; }); }
  addName(slots, hider, "nickname", c.nickname, (v) => { c.nickname = v; });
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
}
// Im Rohtext steht der Name auch gegliedert (`N:Familie;Vorname;;;`), dort fände die Erkennung „Anna Muster“ nicht: seine Teile und der Spitzname gehen als eigene bekannte Namen mit.
const contactPeople = (c: ContactData): TransformEntity[] => [
  ...personOf(c.fn, c.emails[0]?.value),
  ...[c.n?.given, c.n?.family, c.n?.additional, c.nickname].flatMap((part) => (part && part !== c.fn ? [{ name: part }, ...nameVariants(part)] : [])),
  ...(c.fn ? nameVariants(c.fn) : []),
];

/** Die Namen der Teilnehmenden so, wie sie im Rohtext stehen, wörtlich und mit echten Umbrüchen (`openBreaks`): In einem Parameter maskiert der Rückstrich nichts, `ical.js` liest `CN="A\; B"` aber als „A; B“. Im Titel
 *  kann beides stehen. */
function writtenNames(raw: string): string[] {
  const out = new Set<string>();
  for (const line of unfoldLines(raw).split(/\r?\n/)) {
    if (!/^(?:ATTENDEE|ORGANIZER);/i.test(line)) continue;
    for (const text of [line, openBreaks(line)]) for (const [, param, quoted, bare] of text.matchAll(/;([^=;:"]+)=(?:"([^"]*)"|([^";:]*))/g)) {
      const name = quoted ?? bare ?? "";
      if (param?.toUpperCase() === "CN" && /[\\^]/.test(name)) out.add(name);
    }
  }
  return [...out];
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

const LINE_BREAK = /\r\n?|\n/g;
const breaksIn = (text: string): number => text.match(LINE_BREAK)?.length ?? 0;

/** Die Wörter außerhalb der Platzhalter, mit Anzahl. */
function openWords(text: string): Map<string, number> {
  const out = new Map<string, number>();
  let at = 0;
  for (const p of [...findPlaceholders(text), { start: text.length, end: text.length }]) {
    for (const [w] of text.slice(at, p.start).matchAll(/[\p{L}\p{N}]+/gu)) out.set(w, (out.get(w) ?? 0) + 1);
    at = p.end;
  }
  return out;
}

/** Ob in `next` kein Wort offen steht, das in `shown` ersetzt ist. */
function opensNothing(next: string, shown: string): boolean {
  const seen = openWords(shown);
  return [...openWords(next)].every(([w, n]) => n <= (seen.get(w) ?? 0));
}

/** Teilt `before` nur an den Umbrüchen, die im ersetzten Text `after` noch stehen: ein Wert, der über zwei Zeilen lief, bleibt ganz. `undefined`, wenn die Texte nicht zueinander passen. */
function linesAround(before: string, after: string): string[] | undefined {
  const lines: string[] = [];
  const holders = findPlaceholders(after);
  let line = 0;
  let from = 0;
  let at = 0;
  for (let i = 0; i <= holders.length; i++) {
    const h = holders[i];
    const between = after.slice(at, h?.start ?? after.length);
    const pos = i === 0 ? 0 : h === undefined ? before.length - between.length : before.indexOf(between, from);
    if (pos < from || !before.startsWith(between, pos)) return undefined;
    for (const m of between.matchAll(LINE_BREAK)) {
      lines.push(before.slice(line, pos + m.index));
      line = pos + m.index + m[0].length;
    }
    from = pos + between.length;
    at = h?.end ?? at;
  }
  return [...lines, before.slice(line)];
}

/** Ob es sich lohnt, für die einzelnen Zeilen auf eine Entscheidung zu warten: bei einem wirklich neuen Wert, oder wenn jede Hälfte eines ersetzten Werts für sich erkannt wird (Straße und Ort einer Anschrift:
 *  nach der Antwort bleibt der Umbruch). „Frau Anna⏎Muster“ oder eine IBAN über zwei Zeilen bleiben auch nach der Antwort verschmolzen. `ask`: die ersetzten Zeilen, `undefined`, wenn eine wartet. */
async function answerHelps(merged: readonly TransformPart[], values: ReadonlyMap<string, string>, ask: (lines: string[]) => Promise<string[] | undefined>): Promise<boolean> {
  for (const p of merged) {
    const whole = linesAround(p.value, values.get(p.id) ?? "");
    const shown = whole && await ask(whole);
    if (whole === undefined || shown === undefined) return true;
    let helps = true;
    for (const [k, line] of whole.entries()) {
      for (const half of breaksIn(line) > 0 ? line.split(LINE_BREAK).filter((x) => x !== "") : []) {
        const own = await ask([half]);
        if (own !== undefined && !opensNothing(own[0] ?? "", shown[k] ?? "")) helps = false;
      }
    }
    if (helps) return true;
  }
  return false;
}

/** Ein bekannter Wert passt auch über einen Umbruch hinweg: „Thomas⏎Martin“ in einer Namensliste wird ein Platzhalter, wenn es einen Kontakt „Thomas Martin“ gibt, und beim Senden stünden beide in einer Zeile.
 *  Solche Teile gehen noch einmal Zeile für Zeile durch die Erkennung. Das Ergebnis gilt nur, wenn dabei kein Wort offen steht, das vorher ersetzt war; der Schutz geht vor. Braucht eine
 *  Zeile eine Entscheidung, wartet das ganze Objekt wie bei jedem neuen Wert. Unbeaufsichtigt nur, wenn die Antwort etwas nützt (`answerHelps`); sonst gilt das erste Ergebnis, und der Wert steht nach der
 *  nächsten Änderung beim Server in einer Zeile. */
async function keepBreaks(req: TransformRequest, values: Map<string, string>, port: ProtectPort): Promise<Exclude<PortOutcome, { kind: "pseudonymized" }> | undefined> {
  const merged = req.parts.filter((p) => p.kind === "text" && breaksIn(values.get(p.id) ?? "") < breaksIn(p.value));
  if (merged.length === 0) return undefined;
  const linesOf = (id: string, lines: readonly string[]): TransformPart[] => lines.map((value, k): TransformPart => ({ id: `${id}/${String(k)}`, kind: "text", value })).filter((p) => p.value !== "");
  const out = await port({ ...req, parts: merged.flatMap((p) => linesOf(p.id, p.value.split(LINE_BREAK))) });
  if (out.kind === "wait" && out.reason === "deferred") {
    const ask = async (lines: string[]): Promise<string[] | undefined> => {
      const r = await port({ ...req, parts: linesOf("line", lines) });
      const got = r.kind === "pseudonymized" ? new Map(r.result.parts.map((p) => [p.id, p.value])) : undefined;
      return got && lines.map((_, k) => got.get(`line/${String(k)}`) ?? "");
    };
    if (!await answerHelps(merged, values, ask)) return undefined;
  }
  if (out.kind !== "pseudonymized") return out;
  const lines = new Map(out.result.parts.map((p) => [p.id, p.value]));
  for (const p of merged) {
    let k = 0;
    const line = (value: string): string | undefined => { const id = `${p.id}/${String(k++)}`; return value === "" ? "" : lines.get(id); };
    const ends = p.value.match(LINE_BREAK) ?? [];
    const own = p.value.split(LINE_BREAK).map(line);
    if (own.some((v) => v === undefined)) continue;
    const next = own.map((v, i) => `${v ?? ""}${ends[i] ?? ""}`).join("");
    if (breaksIn(next) === breaksIn(p.value) && opensNothing(next, values.get(p.id) ?? "")) values.set(p.id, next);
  }
  return undefined;
}

const CHANGED = "The pseudonymizer changed the lines of the stored text.";
const GONE = "The pseudonymizer was no longer ready for the second request.";
type Answer = { kind: "values"; values: Map<string, string> } | { kind: "plain" } | Extract<ProtectOutcome, { kind: "wait" | "error" }>;

/** Eine Anfrage samt ihrer Nachfrage zu verlorenen Umbrüchen (`keepBreaks`). `values`: zu jedem gesendeten Teil der ersetzte Text. */
async function ask(req: TransformRequest, port: ProtectPort): Promise<Answer> {
  try {
    const out = await port(req);
    if (out.kind === "plain") return { kind: "plain" };
    if (out.kind === "wait" || out.kind === "error") return { kind: out.kind, reason: out.reason, message: out.message };
    if (out.kind !== "pseudonymized") return { kind: "error", reason: "unknown-outcome", message: "Unknown pseudonymizer outcome." };
    const values = new Map(out.result.parts.map((p) => [p.id, p.value]));
    if (req.parts.some((p) => typeof values.get(p.id) !== "string")) return { kind: "error", reason: "incomplete", message: "The pseudonymizer result is missing a part that was sent." };
    const again = await keepBreaks(req, values, port);
    if (again?.kind === "error") return { kind: "error", reason: again.reason, message: again.message };
    if (again !== undefined) return { kind: "wait", reason: again.reason, message: again.kind === "wait" ? again.message : GONE };
    return { kind: "values", values };
  } catch (e) {
    return { kind: "error", reason: "threw", message: errorMessage(e) };
  }
}

/** Das Ergebnis für ein ganzes Objekt: ersetzte Daten je Notiz (in der Reihenfolge der Eingabe) und, wenn der Rohtext mitging, dessen ersetzte Form. */
export type ProtectObjectOutcome =
  | { kind: "data"; items: (ContactData | EventData)[]; raw?: string; plain?: true }
  | { kind: "wait"; reason: string; message: string }
  | { kind: "error"; reason: string; message: string };

/** Die Personen, die ein Objekt selbst nennt (Teilnehmende, der Kontakt, seine Angehörigen und Profile), als bekannte Namen für die Erkennung. */
export function peopleIn(kind: ProtectKind, items: readonly (ContactData | EventData)[], raw: string | undefined): TransformEntity[] {
  const named = items.flatMap((d) => (kind === "event" ? eventPeople(d as EventData) : contactPeople(d as ContactData)));
  const more = raw === undefined ? [] : kind === "event" ? writtenNames(raw) : relatedNames(raw);
  const all: TransformEntity[] = [...named, ...more.flatMap((name) => [{ name }, ...nameVariants(name)]), ...(raw !== undefined && kind === "contact" ? socialHandles(raw).map((name) => ({ name })) : [])];
  // Ein schon ersetzter Text (Neuaufbau eines gespeicherten Standes) nennt Platzhalter als Namen; als bekannte Namen gemeldet gälten sie als neue Werte, die eine Entscheidung brauchen.
  const fresh = (v: string): boolean => v !== "" && findPlaceholders(v).length === 0;
  return all.flatMap((e): TransformEntity[] => {
    const name = knownName(e.name ?? "");
    const email = e.email ?? "";
    return fresh(name) || fresh(email) ? [{ ...(fresh(name) ? { name } : {}), ...(fresh(email) ? { email } : {}) }] : [];
  });
}

/** Schickt ein ganzes Objekt (alle Notizen eines Termins samt Ausnahmen, oder einen Kontakt) und optional dessen Rohtext in EINER Anfrage durch den Pseudonymizer: ein Prüffenster, eine Entscheidung.
 *  Der Rohtext geht entfaltet mit (`unfoldLines`) und in Teilen (`splitRaw`: eine Beschreibung mit offenem Codeblock versteckte sonst die Teilnehmenden dahinter; Felder mit maskierten Trennzeichen dazu in ihren Stücken; nur wenn Stück und Zeile beide etwas trugen, folgt eine zweite Anfrage), die UIDs stehen in `keep` (eine UID wie `x@example.org` sähe sonst wie eine Adresse aus). `data` bleibt unverändert. */
export async function protectObject(kind: ProtectKind, items: (ContactData | EventData)[], raw: string | undefined, port: ProtectPort, opts: { documentKey: string; interactive: boolean; title?: string; others?: (text: string) => TransformEntity[] }): Promise<ProtectObjectOutcome> {
  const copies = items.map((d) => structuredClone(d));
  const slots: Slot[] = [];
  const hider = markupHider([raw ?? "", JSON.stringify(items)]);
  copies.forEach((copy, k) => {
    const mine: Slot[] = [];
    if (kind === "event") eventSlots(copy as EventData, mine, hider);
    else contactSlots(copy as ContactData, mine, hider);
    for (const sl of mine) slots.push({ ...sl, id: `${String(k)}:${sl.id}` });
  });
  const rawText = raw === undefined ? undefined : hider.hideInNames(shapeAdr(unfoldLines(raw)));
  if (slots.length === 0 && (rawText === undefined || rawText === "")) return { kind: "data", items };

  const parts: TransformPart[] = slots.map((s) => ({ id: s.id, kind: s.kind, value: s.value }));
  const split = rawText === undefined || rawText === "" ? undefined : splitRaw(rawText);
  const sent = (list: readonly RawPart[]): TransformPart[] => list.flatMap((p) => (p.value === "" ? [] : [{ id: p.id, kind: "text" as const, value: p.value }]));
  parts.push(...sent(split?.parts ?? []));
  const own = peopleIn(kind, items, raw);
  const known = new Set(own.flatMap((e) => [e.name, e.email]));
  // `\\n` steht im Rohtext für einen Umbruch und hinge sonst am nächsten Wort.
  const people = [...own, ...(opts.others?.(parts.map((p) => p.value.replace(/\\[nN]/g, " ")).join("\n")) ?? []).filter((e) => !known.has(e.name ?? e.email))];
  const keep = [...new Set(items.map((d) => d.uid).filter((u) => u !== ""))];
  const req: TransformRequest = {
    caller: PROTECT_CALLER, documentKey: opts.documentKey, interactive: opts.interactive,
    ...(opts.title !== undefined ? { title: opts.title } : {}), parts, entities: people, keep,
  };
  const first = await ask(req, port);
  if (first.kind === "plain") return { kind: "data", items, plain: true };
  if (first.kind !== "values") return first;
  let nextRaw: string | undefined;
  if (split !== undefined) {
    const lines = split.join((id) => first.values.get(id) ?? "");
    if (lines === undefined) return { kind: "error", reason: "incomplete", message: CHANGED };
    const second = lines.parts.length === 0 ? undefined : await ask({ ...req, parts: sent(lines.parts) }, port);
    if (second?.kind === "plain") return { kind: "wait", reason: "not-ready", message: GONE };
    if (second !== undefined && second.kind !== "values") return second;
    nextRaw = lines.join((id) => second?.values.get(id) ?? "");
    if (nextRaw === undefined) return { kind: "error", reason: "incomplete", message: CHANGED };
  }
  for (const s of slots) s.set(first.values.get(s.id) as string);
  return { kind: "data", items: copies, ...(nextRaw !== undefined ? { raw: hider.show(nextRaw) } : {}) };
}

/** Schickt `data` durch den Pseudonymizer. Gibt eine Kopie mit ersetzten Texten zurück; `data` bleibt unverändert. */
export async function protectData(kind: ProtectKind, data: ContactData | EventData, port: ProtectPort, opts: { documentKey: string; interactive: boolean; title?: string }): Promise<ProtectOutcome> {
  const out = await protectObject(kind, [data], undefined, port, opts);
  if (out.kind !== "data") return out;
  const item = out.items[0] as ContactData | EventData;
  return out.plain ? { kind: "data", data: item, plain: true } : { kind: "data", data: item };
}
