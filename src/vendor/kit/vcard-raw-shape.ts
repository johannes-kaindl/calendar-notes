// vendored from obsidian-kit@0.173.0, src/pure/vcard-raw-shape.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Rohtext von vCard und iCalendar vor und nach dem Pseudonymisieren (Welle 48, p-cal; Erstverbraucher calendar-notes). Obsidian-frei und ohne Vault-Annahme: Kandidat für code-kit, sobald dort ein Tag ansteht.
//
// Gegliederte Anschrift im Rohtext: `ADR:;;Straße;Ort;;PLZ;` trägt Ort und Postleitzahl durch Semikolon getrennt, und die Erkennung des Pseudonymizers findet sie nur zusammen im
// Fließtext („10115 Berlin“). Vor der Erkennung setzt `shapeAdr` PLZ und Ort zu „PLZ Ort“ im Ortsfeld zusammen und markiert das PLZ-Feld mit `ADR_MARK`; nach dem Zurücksetzen teilt `unshapeAdr` das
// Ortsfeld am ersten Leerraum wieder auf. Beides ist verlustfrei, solange die PLZ keinen Leerraum trägt und `ADR_MARK` im Text sonst nicht vorkommt; sonst bleibt die Zeile, wie sie ist (Rest bleibt
// stehen, wird nicht still falsch). Escape-bewusst: `\;` trennt nicht. Kein Lookbehind (iOS Safari vor 16.4).

import { findableName } from "./pseudonymizer-source";
import { findPlaceholders, PLACEHOLDER_ID_ALPHABET } from "../code-kit/placeholder";

/** Zeilenfaltung (RFC 5545/6350) aufheben: ein Wert, der über eine Faltung läuft, bliebe sonst für eine Erkennung unlesbar. */
export const unfoldLines = (raw: string): string => raw.replace(/\r?\n[ \t]/g, "");

/** Markierung im PLZ-Feld einer zusammengesetzten Anschrift (BROKEN BAR, kommt in Anschriften nicht vor). */
export const ADR_MARK = "\u00a6";

const ADR_LINE = /^((?:[A-Za-z0-9-]+\.)?ADR(?:;[^:\r\n]*)?:)(.*)$/i;
const CITY = 3;
const ZIP = 5;

/** Teilt an unmaskierten Semikolons. */
function splitFields(value: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value.charAt(i);
    if (ch === "\\" && i + 1 < value.length) { cur += ch + value.charAt(i + 1); i++; continue; }
    if (ch === ";") { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

function mapAdrLines(raw: string, fn: (fields: string[]) => string[] | null): string {
  // Zeilenenden bleiben, wie sie sind (CRLF oder nur LF: Server liefern beides, gemessen mit Radicale).
  return raw.split(/(\r?\n)/).map((line, at) => {
    if (at % 2 === 1) return line;
    const m = ADR_LINE.exec(line);
    if (!m) return line;
    const fields = splitFields(m[2] ?? "");
    if (fields.length <= ZIP) return line;
    const next = fn(fields);
    return next === null ? line : `${m[1] ?? ""}${next.join(";")}`;
  }).join("");
}

/** PLZ und Ort zu „PLZ Ort“ zusammensetzen (nur bei beiden gefüllt, PLZ ohne Leerzeichen). Erwartet entfalteten Text (CRLF oder LF). */
export function shapeAdr(raw: string): string {
  if (raw.includes(ADR_MARK)) return raw;
  return mapAdrLines(raw, (f) => {
    const zip = f[ZIP] ?? "";
    const city = f[CITY] ?? "";
    if (zip === "" || city === "" || /\s/.test(zip)) return null;
    const next = [...f];
    next[CITY] = `${zip} ${city}`;
    next[ZIP] = ADR_MARK;
    return next;
  });
}

/** Gegenstück zu `shapeAdr`, auf dem zurückgesetzten Text. Getrennt wird am ersten Leerraum jeder Art: der eingesetzte Wert kann ein geschütztes Leerzeichen tragen. */
export function unshapeAdr(text: string): string {
  if (!text.includes(ADR_MARK)) return text;
  return mapAdrLines(text, (f) => {
    if (f[ZIP] !== ADR_MARK) return null;
    const joined = f[CITY] ?? "";
    const at = joined.search(/\s/);
    if (at <= 0) return null;
    const next = [...f];
    next[ZIP] = joined.slice(0, at);
    next[CITY] = joined.slice(at + 1);
    return next;
  });
}

/** Ob eine Anschrift `ADR_MARK` noch als ganzes Feld trägt: `unshapeAdr` konnte sie nicht teilen. So darf der Text nicht hinaus. */
export const strandedAdr = (text: string): boolean => text.split(/\r?\n/).some((line) => splitFields(ADR_LINE.exec(line)?.[2] ?? "").includes(ADR_MARK));

// ---- Zeilen, deren Wert kein Text ist ------------------------------------------------------------------------------

const PARAMS = '(?:;[^=;:"]+=(?:"[^"]*"|[^;:"]*))*:';
const PREFIX = "^(?:[A-Za-z0-9-]+\\.)?";
const TIME_NAMES = "DTSTART|DTEND|DUE|DURATION|RECURRENCE-ID|EXDATE|RDATE|COMPLETED|CREATED|DTSTAMP|LAST-MODIFIED|TRIGGER|BDAY|ANNIVERSARY|DEATHDATE|REV|X-ABDATE";
const RULE_NAMES = "RRULE|EXRULE";
const NUMBER_NAMES = "SEQUENCE|PRIORITY|PERCENT-COMPLETE|REPEAT|GEO|TZOFFSETFROM|TZOFFSETTO";
/** Der Wert ist ein festes Wort des Formats. Ein Mensch namens Claß machte sonst aus `CLASS:PRIVATE` einen öffentlichen Termin. */
const WORD_NAMES = "BEGIN|END|VERSION|CALSCALE|METHOD|CLASS|STATUS|TRANSP|ACTION|KIND";
const DATA_NAME = new RegExp(`${PREFIX}(?:${TIME_NAMES}|${RULE_NAMES}|${NUMBER_NAMES})(?=[;:])`, "i");
const DATA_LINE = new RegExp(`${PREFIX}(?:(?:${TIME_NAMES})${PARAMS}[0-9TZPWDHMS,/:+. -]*|(?:${RULE_NAMES})${PARAMS}(?:[A-Z-]+=[A-Z0-9,+/:-]*(?:;|$))+|(?:${NUMBER_NAMES})${PARAMS}(?:geo:)?[0-9.,;+ -]*|(?:${WORD_NAMES})${PARAMS}[A-Z0-9.-]*)$`, "i");

/** Eine Zeile, deren Wert Zeit, Regel, Zahl oder festes Wort ist (`DTSTART`, `RRULE`, `BDAY`, `GEO`, `CLASS`): `"readable"`, wenn der Wert auch so aussieht, `"unreadable"`, wenn etwas anderes darin steht (etwa ein Platzhalter
 *  statt des Datums). `undefined` für jede andere Zeile, auch für ein Wort, das keines des Formats ist. Geprüft wird die Schreibweise, nicht, ob es den Tag gibt. Erwartet eine entfaltete Zeile. */
export function dataLine(line: string): "readable" | "unreadable" | undefined {
  if (DATA_LINE.test(line)) return "readable";
  return DATA_NAME.test(line) ? "unreadable" : undefined;
}

// ---- Umbrüche im Wert ----------------------------------------------------------------------------------------------
//
// Im Rohtext heißt ein Umbruch im Wert `\n` oder `\N` (Rückstrich und n), in einem Parameter auch `^n` (RFC 6868) oder mit ein oder zwei Rückstrichen (Apple). Im Namen einer Person (`CN`) ist ein Rückstrich ein Zeichen des Namens, so liest ihn auch `pure/ical`. Für eine Erkennung klebt das n am Wort danach: „\nAnna Muster“ ist kein Name,
// „^nPerson_…_Mail“ kein Platzhalter. Beide Richtungen gehen deshalb über echte Umbrüche. Zurück wird jeder Umbruch maskiert, auch einer, den ein eingesetzter Wert mitbringt; ein echter Umbruch mitten im
// Wert zerstörte die Zeile.

/** Wo der Kopf einer Inhaltszeile (Name und Parameter) endet: am ersten Doppelpunkt außerhalb von Anführungszeichen. 0, wenn es keinen gibt. */
function headEnd(line: string): number {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) return i;
  }
  return 0;
}

/** Ein maskiertes Zeichen. Apple schreibt den Umbruch in `X-ADDRESS` mit zwei Rückstrichen; im Wert ist dasselbe ein Rückstrich und ein n. */
const PAIR = /\\\\[nN]|\\[\s\S]|\^[n^']/g;
const LINE_BREAK = /\r\n?|\n/g;
const PERSON = /;CN=(?:[^";:]|"[^"]*")*/gi;
/** Ob ein maskiertes Zeichen an einer Stelle der Zeile ein Umbruch ist. */
type BreakRule = (pair: string, at: number) => boolean;
const inValue: BreakRule = (pair) => pair === "\\n" || pair === "\\N";
function breakRule(line: string, head: number): BreakRule {
  const people = [...line.slice(0, head).matchAll(PERSON)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  return (pair, at) => (at >= head ? inValue(pair, at) : pair === "^n" || (/^\\{1,2}[nN]$/.test(pair) && !people.some((p) => at >= p.from && at < p.to)));
}

/** `from`: wo `text` in der Zeile beginnt, für die `rule` gilt. */
const openAt = (text: string, rule: BreakRule, from = 0): string => text.replace(PAIR, (pair: string, at: number) => (rule(pair, from + at) ? "\n" : pair));

/** `old`: der Text vor dem Öffnen. Trägt `text` noch gleich viele Umbrüche, bekommt jeder seine alte Schreibweise, sonst `\n` und im Kopf `^n`. */
function maskAt(text: string, head: number, old: string, rule: BreakRule, from = 0): string {
  const forms = [...old.matchAll(/\\\\[nN]|\\[\s\S]|\^[n^']|\r/g)].filter((m) => m[0] === "\r" || rule(m[0], from + m.index)).map((m) => m[0]);
  const same = (text.match(LINE_BREAK)?.length ?? 0) === forms.length;
  let next = 0;
  return text.replace(LINE_BREAK, (_break: string, at: number) => (same ? forms[next++] ?? "\\n" : at < head ? "^n" : "\\n"));
}

/** Öffnet die maskierten Umbrüche EINER Inhaltszeile. `\\n` (Rückstrich, dann n) ist keiner, `^n` nur vor dem Doppelpunkt. */
export function openBreaks(line: string): string {
  return openAt(line, breakRule(line, headEnd(line)));
}

/** Gegenstück zu `openBreaks`: maskiert jeden Umbruch des Textes. `line`: die Zeile vor `openBreaks`, damit jeder Umbruch seine Schreibweise behält. */
export function maskBreaks(text: string, line: string): string {
  return maskAt(text, headEnd(text), line, breakRule(line, headEnd(line)));
}

// ---- Trennzeichen im Wert ------------------------------------------------------------------------------------------
//
// Komma, Semikolon und Rückstrich eines Werts stehen im Rohtext mit Rückstrich davor (`FN:Zwirner\; Kestrel`). Notiz und bekannte Namen tragen den gelesenen Wert; eine Erkennung, die den Rohtext in der Schreibweise
// des Servers bekommt, findet den Namen dort nicht, und er bleibt im Klartext stehen. Deshalb geht jede solche Zeile ohne Maskierung durch die Erkennung: eine Zeile aus einem Text am Stück (`splitRaw`), eine
// gegliederte dazu in ihren Stücken, damit ein Trennzeichen im Wert nie mit einem der Zeile verwechselt wird. Verschwindet dabei eines in einem Platzhalter, trägt die Zeile `OWN_VALUE`: beim
// Zurücksetzen wird der Wert genau dort wieder maskiert.

type Mark = "," | ";" | "\\" | "\n";
interface Written { mark: Mark; form: string }

/** Die Trennzeichen, Rückstriche und Umbrüche eines Werts mit ihrer Schreibweise. Ein Rückstrich vor einem anderen Zeichen steht für sich. */
function writtenMarks(value: string): Written[] {
  return [...value.matchAll(/\\[\\,;nN]|[\\,;\r]/g)].map(([form]): Written => {
    const last = form.charAt(form.length - 1);
    return { form, mark: form === "\r" || (form.length > 1 && /[nN]/.test(last)) ? "\n" : last as Mark };
  });
}

/** Der Wert, wie ihn ein Leser versteht: ohne Maskierung, mit echten Umbrüchen. */
export const plainValue = (value: string): string => value.replace(/\\([\\,;nN])/g, (_pair, ch: string) => (/[nN]/.test(ch) ? "\n" : ch));
const hasMasked = (value: string): boolean => writtenMarks(value).some((w) => w.form.length > 1 && w.mark !== "\n");
const hasBare = (value: string): boolean => writtenMarks(value).some((w) => w.form === "," || w.form === ";");

/** Gegenstück zu `plainValue`: `before` ist der Wert vor dem Öffnen. Trägt `text` ein Zeichen noch gleich oft, bekommt jedes seine alte Schreibweise; sonst die, die `before` durchgehend benutzt, oder die Maskierung. */
function maskedValue(text: string, before: string): string {
  const old = writtenMarks(before);
  const now = [...text.matchAll(/\r\n?|[\n\\,;]/g)].map((m): Mark => (/[\r\n]/.test(m[0]) ? "\n" : m[0] as Mark));
  const forms = new Map<Mark, { list: string[]; same: boolean; next: number }>();
  for (const mark of [",", ";", "\\", "\n"] as const) {
    const list = old.filter((w) => w.mark === mark).map((w) => w.form);
    forms.set(mark, { list, same: list.length === now.filter((m) => m === mark).length, next: 0 });
  }
  return text.replace(/\r\n?|[\n\\,;]/g, (found) => {
    const mark: Mark = /[\r\n]/.test(found) ? "\n" : found as Mark;
    const f = forms.get(mark);
    const form = f?.same ? f.list[f.next++] : f?.list.every((x) => x === f.list[0]) ? f.list[0] : undefined;
    return form ?? (mark === "\n" ? "\\n" : `\\${mark}`);
  });
}

/** Ob beim Ersetzen Komma, Semikolon oder Rückstrich aus dem Wert verschwunden ist, also in einem Platzhalter steckt. */
const swallowed = (text: string, before: string): boolean => (text.match(/[\\,;]/g)?.length ?? 0) < writtenMarks(before).filter((w) => w.mark !== "\n").length;

/** Die Wörter, mit denen der Pseudonymizer einen Wert ohne Person benennt, und seine Kennung, als Muster. */
export const PLACEHOLDER_FIELD_WORD = "(?:mail|telefon|adresse|nummer|phone|address|iban|number)";
export const PLACEHOLDER_ID = `[${PLACEHOLDER_ID_ALPHABET}]{10}`;
/** Ein Platzhalter ohne Blick auf das Zeichen davor und danach; Gruppe 1 ist die Nummer am Ende. Gelesen wird es mit `i` und ohne `u`: mit beidem zusammen läse es fremde Zeichen als s und k. */
export const PLACEHOLDER_ANYWHERE = `(?:(?:person|organisation)_${PLACEHOLDER_ID}(?:_${PLACEHOLDER_FIELD_WORD})?|${PLACEHOLDER_FIELD_WORD}_${PLACEHOLDER_ID})(_(?:[1-9][0-9]|[2-9]))?`;

/** Jeder Platzhalter eines Textes, auch einer, an dem links oder rechts ein Wort klebt („Adresse_…2026“): die Erkennung setzt ihn an solche Stellen, `findPlaceholders` liest ihn dort nicht. Ein geklebter braucht
 *  Ziffern und Buchstaben in der Kennung, sonst wäre auch „Rechnungsnummer_2026041234“ einer. */
export function loosePlaceholders(text: string): { start: number; end: number; raw: string }[] {
  if (!text.includes("_")) return [];
  const strict = new Map(findPlaceholders(text).map((p) => [p.start, p]));
  const out: { start: number; end: number; raw: string }[] = [];
  const any = new RegExp(PLACEHOLDER_ANYWHERE, "gi");
  for (let m = any.exec(text); m !== null; m = any.exec(text)) {
    const start = m.index;
    const number = m[1] ?? "";
    const id = /_([^_]{10})/.exec(m[0])?.[1] ?? "";
    let end = strict.get(start)?.end;
    // „_20“ vor weiteren Ziffern („_2026“) ist keine Nummer des Platzhalters.
    if (end === undefined && /\d/.test(id) && /[a-z]/i.test(id)) end = start + m[0].length - (/\d/.test(text.charAt(start + m[0].length)) ? number.length : 0);
    if (end !== undefined) out.push({ start, end, raw: text.slice(start, end) });
    any.lastIndex = end ?? start + 1;
  }
  return out;
}

/** Parameter einer Zeile, deren ersetzte Werte ohne Maskierung in der Tabelle stehen. Sein Wert hat zwei Teile. Der zweite nennt je Platzhalter der Zeile, in ihrer Reihenfolge, ein Bit, vier in einer
 *  Hexziffer, Nullen am Ende fehlen: 1 heißt, der Wert steht in der Schreibweise des Servers in der Tabelle, weil er schon vorher ersetzt war oder über ein Trennzeichen der Zeile reicht („Straße;PLZ Ort“).
 *  Je Stelle und nicht je Platzhalter, weil derselbe Name beides sein kann (`CATEGORIES:Laurel\,Sven,Laurel,Sven`), und kurz, weil `ical.js` überlange Parameter ablehnt.
 *  Der erste Teil sieht aus wie ein Platzhalter, den niemand kennt: calendar-notes bis 0.18.0 kennt die Kennzeichnung nicht, schickte sie samt falsch maskiertem Wert an den Server und hält so an, statt zu senden
 *  (zweites Gerät am selben Vault, siehe auch `STOP_LINE`). Der Parameter steht nur im gespeicherten Text: `splitRaw` und `mapRawValues` nehmen ihn heraus. */
const OWN_VALUE = /;X-OWN-VALUE=("[^"]*"|[^";:,]*)/i;
const STOP = "Person_0000000000";
/** Dieselbe Bremse für das ganze Objekt, als eigene Zeile: „Name ändern“ und „Firma ändern“ schreiben `N` und `ORG` in 0.18.0 ohne ihre Parameter neu, und an einem kodierten `CN` steht keine Kennzeichnung. */
const STOP_LINE = /(^|\r?\n)X-OWN-VALUE:[^\r\n]*(?:\r?\n|$)/i;
const withoutStop = (raw: string): string => raw.replace(STOP_LINE, "$1");
/** Ein `CN` mit Zeichen, die nach RFC 6868 kodiert sind: 0.18.0 kodierte sie beim Zurücksetzen noch einmal. */
const codedHead = (line: string): boolean => /\^[\^'n]/i.test(line.slice(0, headEnd(line)));
/** Setzt die Bremse vor den ersten Unterabschnitt oder das Ende des Objekts, wenn `stored` eine Kennzeichnung trägt, in `raw` ein kodierter Kopf ersetzt wurde oder `raw` sie schon trug. */
function withStop(stored: string, raw: string): string {
  const kept = new Set(stored.split(/\r?\n/));
  if (!STOP_LINE.test(raw) && ![...kept].some((line) => ownValue(line.slice(0, headEnd(line))).bits !== undefined) && !raw.split(/\r?\n/).some((line) => codedHead(line) && !kept.has(line))) return stored;
  return stored.replace(/(\r?\n)(?=(?:BEGIN|END):)/i, `$1X-OWN-VALUE:${STOP}$1`);
}
/** Der Kopf der Zeile ohne die Kennzeichnung und, falls sie da ist, ihre Bits. */
function ownValue(head: string): { head: string; bits?: string } {
  const m = OWN_VALUE.exec(head);
  return m === null ? { head } : { head: head.slice(0, m.index) + head.slice(m.index + m[0].length), bits: /([0-9a-f]+)"?$/i.exec(m[1] ?? "")?.[1] ?? "0" };
}
const servedAt = (bits: string, nth: number): boolean => ((parseInt(bits.charAt(nth >> 2) || "0", 16) >> (3 - (nth & 3))) & 1) === 1;
/** Kennzeichnet eine Zeile. `served`: je Platzhalter des Werts, ob sein Wert in der Schreibweise des Servers in der Tabelle steht. */
function markOwn(line: string, served: readonly boolean[]): string {
  const at = headEnd(line);
  const bits = served.map((s) => (s ? "1" : "0")).join("").replace(/0+$/, "").match(/.{1,4}/g) ?? ["0"];
  return `${line.slice(0, at)};X-OWN-VALUE="${STOP} ${bits.map((b) => parseInt(b.padEnd(4, "0"), 2).toString(16)).join("")}"${line.slice(at)}`;
}

/** Ein Stück Text, oder ein Platzhalter: dann sagt `served`, ob sein Wert in der Schreibweise des Servers in der Tabelle steht. */
interface Run { text: string; served?: boolean }
function runsOf(text: string, served: (nth: number) => boolean): Run[] {
  const out: Run[] = [];
  let done = 0;
  loosePlaceholders(text).forEach((p, nth) => {
    out.push({ text: text.slice(done, p.start) }, { text: p.raw, served: served(nth) });
    done = p.end;
  });
  return [...out, { text: text.slice(done) }];
}
const textOf = (runs: readonly Run[]): string => runs.map((r) => r.text).join("");
const servedIn = (runs: readonly Run[]): boolean[] => runs.flatMap((r) => (r.served === undefined ? [] : [r.served]));

// ---- Kodierte Bytes ------------------------------------------------------------------------------------------------
//
// Ein Foto oder Anhang steht als Base64 in der Zeile. Zwischen `+` und `/` stehen dort zufällig kurze Vornamen („+eva/“): eine Erkennung ersetzt sie, zurück kommt die Schreibweise des Adressbuchs, und das Bild hat andere Bytes.

const BYTES_NAME = new RegExp(`${PREFIX}(?:PHOTO|LOGO|SOUND|KEY|ATTACH|IMAGE)(?=[;:])`, "i");
const ENCODED = /;(?:ENCODING="?(?:B|BASE64)"?|BASE64|VALUE="?BINARY"?)(?=[;:])/i;
const DATA_URI = /^:data:[^,]*;base64\\?,/i;
/** Der Kartenverweis im Ort eines Apple-Termins, ebenfalls Base64. */
const MAP_HANDLE = /;X-APPLE-MAPKIT-HANDLE="?([^;:"]*)/i;
const BASE64 = /^[A-Za-z0-9+/=]+$/;

/** Wo in einer entfalteten Zeile kodierte Bytes stehen: im Wert von Foto und Anhang oder im Kartenverweis. */
function bytesAt(line: string): { from: number; to: number } | undefined {
  const head = headEnd(line);
  if (head === 0) return undefined;
  const handle = MAP_HANDLE.exec(line.slice(0, head));
  if (handle?.[1]) { const to = handle.index + handle[0].length; return { from: to - handle[1].length, to }; }
  if (!BYTES_NAME.test(line)) return undefined;
  const from = ENCODED.test(line.slice(0, head + 1)) ? head + 1 : head + (DATA_URI.exec(line.slice(head, head + 300))?.[0].length ?? 0);
  return from > head && from < line.length ? { from, to: line.length } : undefined;
}

/** Nimmt die Bytes aus der Zeile; an ihrer Stelle steht `ADR_MARK`. Nur, was wirklich Base64 ist: sonst käme Klartext an der Erkennung vorbei. */
function cutBytes(line: string): { line: string; bytes: string } | undefined {
  const at = bytesAt(line);
  if (at === undefined || line.includes(ADR_MARK)) return undefined;
  const bytes = line.slice(at.from, at.to);
  return BASE64.test(bytes) ? { line: line.slice(0, at.from) + ADR_MARK + line.slice(at.to), bytes } : undefined;
}

/** Ein Platzhalter in den Bytes; Base64 kennt keinen Unterstrich. */
function damagedAt(line: string): { from: number; to: number } | undefined {
  const at = line.includes("_") ? bytesAt(line) : undefined;
  return at !== undefined && findPlaceholders(line.slice(at.from, at.to)).length > 0 ? at : undefined;
}

/** Ob in den Bytes eines Fotos oder Anhangs ein Platzhalter steht. Zurücksetzen lässt er sich nicht genau (die Groß- und Kleinschreibung ist verloren), nur neu holen: `restoreBytes`. */
export function bytesDamaged(raw: string): boolean {
  return raw.includes("_") && unfoldLines(raw).split(/\r?\n/).some((line) => damagedAt(line) !== undefined);
}

/** Setzt beschädigte Bytes aus dem Original derselben Fassung wieder ein; alles andere bleibt, wie es gespeichert ist. `undefined`, wenn die beiden Texte nicht zusammengehören. */
export function restoreBytes(raw: string, original: string): string | undefined {
  const mine = withoutStop(unfoldLines(raw)).split(/(\r?\n)/);
  const theirs = unfoldLines(original).split(/(\r?\n)/);
  if (mine.length !== theirs.length) return undefined;
  for (let i = 0; i < mine.length; i += 2) {
    const line = mine[i] ?? "";
    const at = damagedAt(line);
    if (at === undefined) continue;
    const other = theirs[i] ?? "";
    const from = bytesAt(other);
    if (from === undefined) return undefined;
    const bytes = other.slice(from.from, from.to);
    const kept = line.slice(at.from, at.to);
    const first = findPlaceholders(kept)[0]?.start ?? 0;
    if (!BASE64.test(bytes) || !bytes.startsWith(kept.slice(0, first))) return undefined;
    mine[i] = line.slice(0, at.from) + bytes + line.slice(at.to);
  }
  return withStop(mine.join(""), unfoldLines(raw));
}

// ---- Text in einem Verweis ----------------------------------------------------------------------------------------
//
// Thunderbird schreibt eine formatierte Beschreibung zweimal: als Text und als HTML, prozentkodiert, in einem Parameter (`DESCRIPTION;ALTREP="data:text/html,%3Cb%3E…":…`, RFC 5545 3.2.1). Vor jedem Namen steht dort
// `%20`, ein Umlaut als `%C3%BC`: eine Erkennung findet nichts, und zurück gehört der Wert wieder kodiert. Links (`https:`) gehen den gewöhnlichen Weg. Die Erkennung liest Markdown, der Text eines Verweises
// ist keines: was dort eine Stelle schützen würde (Code, Kommentar, Formel, Klammern, Tag), sieht sie als unsichtbares Zeichen ohne Ziffer und Buchstaben (`hideMarks`). Eine URL bleibt eine URL: Nummern in einem Link (Konferenzraum, Messenger) sind keine Telefonnummer und werden nicht umgeschrieben.
// Grenzen: Ein Zeichen in einem zurückgesetzten Wert (`@`, `+`, `,`) kommt so, wie der übrige Verweis es durchgehend schreibt, sonst kodiert, auch wenn es dort unkodiert stand; der gelesene Text ist derselbe. Steht in einem früher ersetzten
// Verweis ein Platzhalter mitten in einer Prozentfolge, ist der Verweis nicht lesbar und bleibt, wie er ist. Eine Zeichenfolge wie `%C3` in einem eingesetzten Wert gilt als schon kodiert: so stehen Werte
// in der Tabelle, die eine Erkennung am kodierten Text gefunden hat. Ein `%` direkt vor einem Wert, der wie eine Hex-Folge beginnt, kommt unkodiert zurück.

const DATA_TEXT = /="data:(?![^",]*;base64)[^",]*,([^"]*)"/gi;

/** Der Text eines `data:`-Verweises. `undefined`, wenn er kein UTF-8 ist. */
function readCoded(coded: string): string | undefined {
  try { return decodeURIComponent(coded); } catch { return undefined; }
}

/** Die unsichtbaren Gegenstücke liegen im Bereich für eigene Zeichen, je eines so lang wie sein Zeichen. */
const MARK_BASE = 0xe900;
const HIDDEN_MARKS = /[\ue900-\ue97f]/g;
const MARKS = /^---(?=[ \t]*(?:\r?\n|$))|[`$#\]]|%{2,}|%(?=[0-9a-f]{2})|~{3,}|<(?=!--)/gi;
const unseen = (text: string): string => text.replace(/[\s\S]/g, (c) => String.fromCharCode(MARK_BASE + c.charCodeAt(0)));
const hideMarks = (text: string): string => text.replace(MARKS, unseen);
const showMarks = (text: string): string => text.replace(HIDDEN_MARKS, (c) => String.fromCharCode(c.charCodeAt(0) - MARK_BASE));

/** Ein Zeichen, wie es kodiert dasteht: eine UTF-8-Folge oder das Zeichen selbst. */
const CODED_UNIT = /%(?:[0-7][0-9a-f]|[cd][0-9a-f]%[89ab][0-9a-f]|e[0-9a-f](?:%[89ab][0-9a-f]){2}|f[0-7](?:%[89ab][0-9a-f]){3})|[\s\S]/giu;

/** Welche Stelle von `text` unverändert aus welcher Stelle von `before` stammt. Geschnitten wird die Seite mit den Platzhaltern, ihre Stücke dazwischen werden in der anderen der Reihe nach gesucht. */
function unchanged(text: string, before: string): Map<number, number> {
  // Auch geklebte Kennungen ohne Ziffer zählen: eine Stelle zu viel kostet nur die alte Schreibweise, eine zu wenig verschiebt die Zuordnung.
  const spots = (v: string) => [...v.matchAll(new RegExp(PLACEHOLDER_ANYWHERE, "gi"))].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const [mine, old] = [spots(text), spots(before)];
  const forward = mine.length >= old.length;
  const [cut, other, at] = forward ? [text, before, mine] : [before, text, old];
  const out = new Map<number, number>();
  let done = 0;
  let from = 0;
  for (let i = 0; i <= at.length; i++) {
    const piece = cut.slice(done, at[i]?.start ?? cut.length);
    const found = i === 0 ? (other.startsWith(piece) ? 0 : -1) : i === at.length ? (other.endsWith(piece) && other.length - piece.length >= from ? other.length - piece.length : -1) : other.indexOf(piece, from);
    if (found >= 0) {
      for (let k = 0; k < piece.length; k++) out.set(forward ? done + k : found + k, forward ? found + k : done + k);
      from = found + piece.length;
    }
    done = at[i]?.end ?? done;
  }
  return out;
}

/** Gegenstück zu `readCoded`. Was unverändert ist, behält seine Schreibweise aus `coded`; Neues wird kodiert, außer das Zeichen steht dort nur unkodiert. */
function writeCoded(text: string, coded: string): string {
  const units = (coded.match(CODED_UNIT) ?? []).map((raw) => ({ raw, read: raw.length > 2 ? decodeURIComponent(raw) : raw }));
  const encoded = new Set(units.filter((u) => u.raw !== u.read).map((u) => u.read));
  const bare = new Set(units.filter((u) => u.raw === u.read && !encoded.has(u.read)).map((u) => u.raw));
  const unitAt = new Map<number, { raw: string; read: string }>();
  let before = "";
  for (const u of units) { unitAt.set(before.length, u); before += u.read; }
  const shown = before.search(HIDDEN_MARKS) < 0 ? showMarks(text) : text;
  const kept = unchanged(shown, before);
  let out = "";
  for (let i = 0; i < shown.length;) {
    const from = kept.get(i);
    const unit = from === undefined ? undefined : unitAt.get(from);
    if (from !== undefined && unit !== undefined && kept.get(i + unit.read.length - 1) === from + unit.read.length - 1) { out += unit.raw; i += unit.read.length; continue; }
    const written = /^%[0-9a-f]{2}/i.exec(text.slice(i, i + 3))?.[0];
    // Steht die Folge schon im gelesenen Text, ist sie dort Inhalt und wird kodiert: ein geklebter Platzhalter verschiebt sonst die Zuordnung, und aus `%23` würde `#`.
    if (written !== undefined && !before.includes(written)) { out += written; i += written.length; continue; }
    const ch = String.fromCodePoint(shown.codePointAt(i) ?? 0);
    out += ch !== "%" && bare.has(ch) ? ch : /^[\ud800-\udfff]$/.test(ch) ? "%EF%BF%BD" : encodeURIComponent(ch);
    i += ch.length;
  }
  return out;
}

/** Nimmt die lesbaren Texte aus den Verweisen im Kopf einer entfalteten Zeile; an ihrer Stelle steht `ADR_MARK`. */
function cutCoded(line: string): { line: string; texts: { coded: string; text: string }[] } | undefined {
  if (line.includes(ADR_MARK) || !/="data:/i.test(line)) return undefined;
  const texts: { coded: string; text: string }[] = [];
  const head = headEnd(line);
  const cut = line.slice(0, head).replace(DATA_TEXT, (whole: string, coded: string) => {
    const text = coded === "" ? undefined : readCoded(coded);
    if (text === undefined) return whole;
    texts.push({ coded, text });
    return `${whole.slice(0, -1 - coded.length)}${ADR_MARK}"`;
  });
  return texts.length === 0 ? undefined : { line: cut + line.slice(head), texts };
}

/** Ob ein Rohtext lesbaren Text in einem Verweis trägt. Auch mit Platzhaltern darin: daneben kann noch ein Wert offen stehen. */
export const hidesCoded = (raw: string): boolean => /="data:/i.test(raw) && unfoldLines(raw).split(/\r?\n/).some((line) => cutCoded(line) !== undefined);

/** Zeilen aus einem einzigen Text: ein bloßes Komma trennt dort nichts, die Kalenderbibliothek läse den Rest aber nicht mehr. */
const SINGLE_TEXT = new RegExp(`${PREFIX}(?:NOTE|FN|TITLE|ROLE|SUMMARY|DESCRIPTION|LOCATION|COMMENT)[;:]`, "i");
/** Die gegliederten Felder der vCard. */
const PARTED_LINE = new RegExp(`${PREFIX}(?:N|ORG|GENDER)[;:]`, "i");
const LIST_LINE = new RegExp(`${PREFIX}(?:CATEGORIES|NICKNAME|RESOURCES)[;:]`, "i");

/** Eine Zeile mit maskierten Trennzeichen, deren Wert ein einziger Text ist: nach dem Feld, oder weil kein bloßes Trennzeichen darin steht. */
function isOneText(line: string): boolean {
  const head = headEnd(line);
  const value = line.slice(head + 1);
  return head > 0 && hasMasked(value) && (SINGLE_TEXT.test(line) || !hasBare(value)) && bytesAt(line) === undefined;
}
/** Umbrüche und Trennzeichen des Werts geöffnet, im Kopf nur die Umbrüche. */
const openPlain = (line: string): string => { const head = headEnd(line); return `${openAt(line.slice(0, head), breakRule(line, head))}:${plainValue(line.slice(head + 1))}`; };
/** Gegenstück zu `openPlain`. */
function maskPlain(text: string, line: string): string {
  if (text === openPlain(line)) return line;
  const [head, oldHead] = [headEnd(text), headEnd(line)];
  return `${maskAt(text.slice(0, head), head, line.slice(0, oldHead), breakRule(line, oldHead))}:${maskedValue(text.slice(head + 1), line.slice(oldHead + 1))}`;
}
/** Die Zeichen, die in dieser Zeile Stücke trennen. Wo das Feld es nicht sagt, sind es die, die bloß darin stehen (`X-ADDR:Büro\, 2. Stock;Weg 5;10115 Ort`). */
function separatorsOf(line: string, value: string): string {
  if (PARTED_LINE.test(line) || ADR_LINE.test(line)) return ";";
  if (LIST_LINE.test(line)) return ",";
  const forms = new Set(writtenMarks(value).map((w) => w.form));
  return [",", ";"].filter((c) => forms.has(c)).join("");
}
/** Der Wert in Stücken, die Trennzeichen als eigene Stücke dazwischen. */
function cutValue(value: string, separators: string): string[] {
  const out = [""];
  for (const [token] of value.matchAll(/\\[\s\S]|[\s\S]/g)) {
    if (token.length === 1 && separators.includes(token)) out.push(token, "");
    else out[out.length - 1] += token;
  }
  return out;
}

/** Auszeichnung, die Markdown über das Zeilenende hinaus liest: Code, Kommentar, Formel. Ein einzelner Rückstrich im Titel versteckte sonst alles bis zum nächsten vor der Erkennung, auch Teilnehmende. */
const CROSSES_LINES = /[`]|~~~|<!--|%%|\$\$/;

/** Zeile, die im gemeinsamen Teil für eine herausgenommene steht. */
const STAND_IN = "X-OWN-PART-";

/** Ein Text, der durch die Erkennung geht. */
export interface RawPart { id: string; value: string }
/** Der ersetzte Text zu einer `id`. */
type Results = (id: string) => string;
type Sent = { text: string; runs: Run[]; same: boolean };

/** Sammelt die Texte einer Anfrage. Ein Platzhalter, der schon dasteht, geht nicht mit: Nur so bleibt nach der Antwort klar, welcher neu ist. */
function outbox(lineId: string, pieceId: string): { parts: RawPart[]; line: (text: string, old: (nth: number) => boolean) => (results: Results, served: boolean) => Sent; piece: (runs: readonly Run[]) => (results: Results, served: boolean) => Sent } {
  const parts: RawPart[] = [];
  const add = (name: string, value: string): string | undefined => {
    if (value === "") return undefined;
    const id = `${name}.${String(parts.length + 1)}`;
    parts.push({ id, value });
    return id;
  };
  const send = (runs: readonly Run[], front: string, name: string) => {
    const ids = runs.map((r, i) => (r.served !== undefined ? "" : i === 0 ? add(name, front + r.text) : add(pieceId, r.text)));
    return (results: Results, served: boolean): Sent => {
      let head = "";
      const next = runs.flatMap((r, i) => {
        if (r.served !== undefined) return [r];
        const id = ids[i];
        const text = id === undefined ? "" : results(id);
        if (i > 0 || front === "") return runsOf(text, () => served);
        const at = headEnd(text);
        head = at === 0 ? "" : text.slice(0, at + 1);
        return runsOf(text.slice(head.length), () => served);
      });
      const text = head + textOf(next);
      return { text, runs: next, same: text === front + textOf(runs) };
    };
  };
  return {
    parts,
    line: (text, old) => { const at = headEnd(text); const front = at === 0 ? "" : text.slice(0, at + 1); return send(runsOf(text.slice(front.length), old), front, lineId); },
    piece: (runs) => send(runs, "", pieceId),
  };
}
type Outbox = ReturnType<typeof outbox>;
/** Der Weg einer Zeile zurück: die ersetzte Zeile, oder ein zweiter Durchgang, dessen Texte in `later` liegen. `undefined`: die Antwort passt nicht zur Zeile. */
type Back = (results: Results, later: Outbox) => string | ((results: Results) => string | undefined) | undefined;

/** Der Name einer Person in seinen Teilen: keiner reicht über ein Semikolon hinweg, sonst stünden Nach- und Vorname in einem Platzhalter, und wer den Vornamen ändert, behielte den alten im Nachnamen. */
const NAME_LINE = new RegExp(`${PREFIX}N[;:]`, "i");

/** Eine Zeile, die für sich durch die Erkennung geht; `undefined`, wenn sie im gemeinsamen Text bleiben kann (nie mit `alone`). */
function ownLine(line: string, box: Outbox, alone = false): Back | undefined {
  const at = headEnd(line);
  const { head, bits } = ownValue(line.slice(0, at));
  const bare = head + line.slice(at);
  const value = at === 0 ? line : line.slice(at + 1);
  const one = isOneText(line);
  const name = at > 0 && NAME_LINE.test(line);
  const parted = at > 0 && !one && (name || hasMasked(value));
  if (!alone && bits === undefined && !one && !parted && openBreaks(line) === line && !CROSSES_LINES.test(line) && !line.startsWith(STAND_IN)) return undefined;
  /** Ein Platzhalter in einer Zeile ohne Kennzeichnung stammt aus früherer Zeit, sein Wert steht so in der Tabelle, wie der Server ihn schrieb. */
  const old = (nth: number): boolean => bits === undefined || servedAt(bits, nth);
  const whole = name ? box.line(openBreaks(`${head}:`), old) : box.line(one ? openPlain(bare) : openBreaks(bare), old);
  const closeWhole = (w: Sent): string => {
    if (w.same) return line;
    const next = one ? maskPlain(w.text, bare) : maskBreaks(w.text, bare);
    return bits !== undefined || (one && swallowed(textOf(w.runs), value)) ? markOwn(next, servedIn(w.runs)) : next;
  };
  if (!parted) return (results) => closeWhole(whole(results, !one));

  let nth = 0;
  const pieces = cutValue(value, separatorsOf(line, value)).map((p, i) => {
    const runs = i % 2 === 1 ? [{ text: p }] : runsOf(plainValue(p), () => old(nth++));
    return { p, runs, masked: hasMasked(p), back: i % 2 === 0 && (name || hasMasked(p)) ? box.piece(runs) : undefined };
  });
  return (results, later) => {
    const w = whole(results, true);
    const next = pieces.map((x) => {
      // Ein Stück ohne maskierte Zeichen steht so in der Tabelle, wie der Server es schrieb.
      const r = x.back?.(results, !x.masked);
      return r === undefined || r.same ? { text: x.p, runs: x.runs, same: true, mark: false } : { text: maskedValue(r.text, x.p), runs: r.runs, same: false, mark: x.masked && swallowed(r.text, x.p) };
    });
    const front = name && !w.same ? maskBreaks(w.text, `${head}:`) : `${head}:`;
    if (next.every((x) => x.same)) return !name ? closeWhole(w) : w.same ? line : front + value;
    const cut = front + next.map((x) => x.text).join("");
    const served = servedIn(next.flatMap((x) => x.runs));
    const mark = bits !== undefined || next.some((x) => x.mark);
    if (name || w.same) return mark ? markOwn(cut, served) : cut;
    const last = later.line(openBreaks(cut), (n) => served[n] ?? true);
    return (again) => {
      const l = last(again, true);
      const text = maskBreaks(l.text, cut);
      return mark ? markOwn(text, servedIn(l.runs)) : text;
    };
  };
}

/** Eine Zeile mit Text in einem Verweis (`cutCoded`): der Text geht für sich und dekodiert, die Zeile ohne ihn wie jede andere. */
function codedLine(line: string, box: Outbox): Back | undefined {
  const cut = cutCoded(line);
  const rest = cut === undefined ? undefined : ownLine(cut.line, box, true);
  if (cut === undefined || rest === undefined) return undefined;
  const sent = (text: string): Run[] => runsOf(text, () => true).map((r) => (r.served !== undefined || text.search(HIDDEN_MARKS) >= 0 ? r : { text: hideMarks(r.text) }));
  const texts = cut.texts.map((t) => ({ ...t, back: box.piece(sent(t.text)) }));
  return (results, later) => {
    const written = texts.map((t) => { const r = t.back(results, true); return r.same ? t.coded : writeCoded(r.text, t.coded); });
    const put = (text: string | undefined): string | undefined => {
      const around = text?.split(ADR_MARK) ?? [];
      return around.length === written.length + 1 ? around.map((a, i) => a + (written[i] ?? "")).join("") : undefined;
    };
    const next = rest(results, later);
    return typeof next === "function" ? (again) => put(next(again)) : put(next);
  };
}

/** Teilt den entfalteten Rohtext für eine Erkennung, die Markdown liest: zuerst der Text (`raw`), dann jede Zeile mit einem Umbruch im Wert oder zeilenübergreifender Auszeichnung für sich, mit echten Umbrüchen;
 *  im Text steht für sie eine Ersatzzeile. Lesbare Zeilen mit Zeit, Regel, Zahl oder festem Wort (`dataLine`) stehen in keinem Teil: ein Datum ohne Uhrzeit gälte als Telefonnummer, ein Wochentag als Name. Ebenso
 *  fehlen die Bytes von Foto, Anhang und Kartenverweis. Eine Zeile aus einem Text steht ohne Maskierung in ihrem Teil (`Zwirner; Kestrel` statt `Zwirner\; Kestrel`). Eine gegliederte mit maskierten Zeichen geht
 *  doppelt hin: ganz und in der Schreibweise des Servers, weil ein Wert über ein Trennzeichen hinweg reichen kann („Straße;PLZ Ort“), und in ihren Stücken ohne Maskierung; `N` nur in Stücken. Der Text in einem
 *  Verweis (`ALTREP="data:text/html,…"`) geht dekodiert und für sich.
 *
 *  `join` setzt alles wieder zusammen; `undefined`, wenn eine Ersatzzeile oder die Stelle der Bytes oder eines Verweises fehlt. Die Stücke gelten; hat die Erkennung auch in der ganzen Zeile etwas ersetzt, geht diese mit den
 *  eingesetzten Stücken noch einmal hin (`parts`, meist leer). */
export function splitRaw(raw: string): { parts: RawPart[]; join: (results: Results) => { parts: RawPart[]; join: (results: Results) => string | undefined } | undefined } {
  const own: Back[] = [];
  const box = outbox("raw", "piece");
  const shared = withoutStop(raw).split(/(\r?\n)/).map((line, i) => {
    if (i % 2 === 1) return line;
    const cut = cutBytes(line);
    let back: Back | undefined;
    if (cut !== undefined) {
      const whole = box.line(openBreaks(cut.line), () => true);
      back = (results) => {
        const text = maskBreaks(whole(results, true).text, cut.line);
        const at = text.indexOf(ADR_MARK);
        return at < 0 ? undefined : text.slice(0, at) + cut.bytes + text.slice(at + 1);
      };
    } else back = dataLine(line) === "readable" ? () => line : codedLine(line, box) ?? ownLine(line, box);
    return back === undefined ? line : `${STAND_IN}${String(own.push(back))}:`;
  }).join("");
  return {
    parts: [{ id: "raw", value: shared }, ...box.parts],
    join: (results) => {
      const later = outbox("line", "line");
      let next = 0;
      let lost = false;
      const out = results("raw").split(/(\r?\n)/).map((line, i) => {
        const back = own[next];
        if (i % 2 === 1 || back === undefined || line !== `${STAND_IN}${String(next + 1)}:`) return line;
        next++;
        const found = back(results, later);
        lost ||= found === undefined;
        return found ?? "";
      });
      if (next !== own.length || lost) return undefined;
      return {
        parts: later.parts,
        join: (again) => {
          const lines = out.map((x) => (typeof x === "string" ? x : x(again)));
          return lines.includes(undefined) ? undefined : withStop(lines.join(""), raw);
        },
      };
    },
  };
}

/** Ob der Rohtext Zeilen trägt, die eine Erkennung am Stück nicht ganz liest: maskierte Zeichen, Umbrüche im Wert, Auszeichnung über das Zeilenende hinaus, Text in einem Verweis. */
export const hidesValues = (raw: string): boolean => hidesCoded(raw) || raw.split(/\r?\n/).some((line) => dataLine(line) !== "readable" && (hasMasked(line.slice(headEnd(line) + 1)) || openBreaks(line) !== line || CROSSES_LINES.test(line)));

/** Wendet `fn` auf jede Inhaltszeile an, mit echten Umbrüchen im Wert; `undefined` von `fn` bricht ab. Erwartet entfalteten Text, Zeilenenden bleiben. */
export function mapRawLines(raw: string, fn: (line: string) => string | undefined): string | undefined {
  const pieces = raw.split(/(\r?\n)/);
  for (let i = 0; i < pieces.length; i += 2) {
    const line = pieces[i] ?? "";
    const open = openBreaks(line);
    const next = fn(open);
    if (next === undefined) return undefined;
    if (next !== open) pieces[i] = maskBreaks(next, line);
  }
  return pieces.join("");
}

/** Ein Parametername mit seinem Trenner oder ein Parameterwert. Manche Server schreiben Anführungszeichen mitten in den Wert (`CN=Dr. "Anna"`), sie gehören dann dazu. */
const PARAM = /;([^=;:,"]+)(?==)|([=,])("[^"]*"(?=[,;]|$)|(?:[^",;]|"[^"]*")*)/g;
const NAME = /^[A-Z0-9-]+(?:\.[A-Z0-9-]+)?$/;

/** Bekommt einen Wert ohne Maskierung und den Weg, einen eingesetzten Wert für diese Stelle zu maskieren. */
type MapValue = (value: string, mask: Mask) => string | undefined;
/** `holder`: der Platzhalter, für den der Wert eingesetzt wird; ohne ihn gilt die Regel der Zeile. `at`: wo er im Text beginnt, den `fn` bekam. */
type Mask = (inserted: string, holder?: string, at?: number) => string;

/** Der Wert ist eine Adresse im Netz: Komma und Semikolon gehören dort dazu, ein Rückstrich nicht. */
const URI_LINE = new RegExp(`${PREFIX}(?:(?:URL|ATTENDEE|ORGANIZER|ATTACH|PHOTO|LOGO|SOUND|KEY|IMAGE|SOURCE|IMPP|MEMBER|CONFERENCE|TZURL|FBURL|CALURI|CALADRURI)[;:]|[^:]*;VALUE="?(?:URI|CAL-ADDRESS)"?[;:])`, "i");
/** Ein Wert aus einer älteren Tabelle kann schon maskiert sein; ein maskiertes Zeichen bleibt deshalb, wie es ist. Vor einem Kleinbuchstaben ist `\n` kein Umbruch, sondern ein Name (`FIRMA\nina`). */
const maskText = (inserted: string): string => inserted.replace(/\\(?:[\\,;]|n(?!\p{Ll}))|[\\,;]/gu, (m) => (m.length > 1 ? m : `\\${m}`));
/** In einem Textfeld der vCard ist ein Semikolon kein Trenner (RFC 6350 3.4): mit Rückstrich davor zeigte es ein Leser, der ihn dort nicht erwartet, im Text. */
const maskCardText = (inserted: string): string => inserted.replace(/\\(?:[\\,;]|n(?!\p{Ll}))|[\\,]/gu, (m) => (m.length > 1 ? m : `\\${m}`));
const asIs = (inserted: string): string => inserted;
/** In der gegliederten Anschrift fasst eine Erkennung „Straße;PLZ Ort“ als einen Wert: ein unmaskiertes Semikolon ist dort die Feldgrenze. */
const maskAdr = (inserted: string): string => (inserted.replace(PAIR, "").includes(";") ? inserted : maskText(inserted));
/** Eigene Felder haben keine vereinbarte Maskierung (HTML, JSON). */
const OWN_LINE = new RegExp(`${PREFIX}X-`, "i");
const maskFor = (line: string, head: number, card: boolean): ((inserted: string) => string) => {
  if (head === 0 || URI_LINE.test(line) || OWN_LINE.test(line) || dataLine(line) !== undefined) return asIs;
  if (ADR_LINE.test(line)) return maskAdr;
  return card && !PARTED_LINE.test(line) ? maskCardText : maskText;
};
/** Ein Wert, der ohne Maskierung in der Tabelle steht (`OWN_VALUE`): jedes Zeichen gehört zum Text. Im Textfeld der vCard bleibt das Semikolon bloß, siehe `maskCardText`. */
const maskPlainText = (line: string, card: boolean) => (inserted: string): string =>
  inserted.replace(card && !PARTED_LINE.test(line) && !ADR_LINE.test(line) && !OWN_LINE.test(line) ? /[\\,]/g : /[\\,;]/g, "\\$&");
/** Name und Wert einer Zeile, ohne Parameter: sie schreibt eine Bibliothek beim Zurückschreiben um, auch wenn niemand die Zeile geändert hat. */
const nameAndValue = (line: string): string => {
  const head = headEnd(line);
  return head === 0 ? line : line.slice(0, line.search(/[;:]/)).toUpperCase() + line.slice(head);
};

/** Ein Name in der Tabelle aus älterer Zeit kann die Zeichen am Rand mitbringen (`#Muster`), die im Rohtext heute neben dem Platzhalter stehen: ohne diesen Blick stünden sie beim Server doppelt. */
function withoutEdges(inserted: string, text: string, at: number, end: number): string {
  const core = findableName(inserted);
  const from = core === "" ? -1 : inserted.indexOf(core);
  if (from < 0 || core === inserted) return inserted;
  const [left, right] = [inserted.slice(0, from), inserted.slice(from + core.length)];
  return text.slice(0, at).endsWith(left) && text.startsWith(right, end) ? core : inserted;
}
const edged = (mask: Mask, text: string): Mask => (inserted, holder, at) => mask(holder === undefined || at === undefined ? inserted : withoutEdges(inserted, text, at, at + holder.length), holder, at);

function mapValues(stored: string, fn: MapValue, mask: (line: string, head: number, open: string, bits?: string) => Mask): string | undefined {
  const own = ownValue(stored.slice(0, headEnd(stored)));
  const line = own.head + stored.slice(headEnd(stored));
  const head = own.head.length;
  const nameEnd = head === 0 ? 0 : line.search(/[;:]/);
  const oldName = line.slice(0, nameEnd);
  /** Ein Kontakt „Role“ oder „CN“ steht auch als Name im Rohtext; zurück muss er in Großbuchstaben. */
  const mapName = (old: string): string | undefined => {
    const next = fn(old, asIs);
    return next === undefined || next === old ? next : NAME.test(next.toUpperCase()) ? next.toUpperCase() : undefined;
  };
  const name = oldName === "" ? "" : mapName(oldName);
  if (name === undefined) return undefined;
  let stop = false;
  const rule = breakRule(line, head);
  const params = line.slice(nameEnd, head).replace(PARAM, (whole: string, param: string | undefined, sep: string, value: string, at: number) => {
    if (param !== undefined) {
      const back = stop ? undefined : mapName(param);
      if (back === undefined) { stop = true; return whole; }
      return `;${back}`;
    }
    const quoted = value.startsWith('"');
    const inner = quoted ? value.slice(1, -1) : value;
    const from = nameEnd + at + whole.indexOf(inner, 1);
    const plain = inner.replace(PAIR, (pair: string, k: number) => (rule(pair, from + k) ? "\n" : pair === "^^" ? "^" : pair === "^'" ? '"' : pair));
    const link = /^data:(?![^,]*;base64)[^,]*,/i.exec(plain)?.[0] ?? "";
    const text = link === "" ? undefined : readCoded(plain.slice(link.length));
    const read = text ?? plain;
    const back = stop ? undefined : fn(read, edged(asIs, read));
    const next = text === undefined || back === undefined ? back : back === text ? plain : link + writeCoded(back, plain.slice(link.length));
    if (next === undefined) { stop = true; return whole; }
    if (next === plain) return whole;
    const coded = maskAt(next.replace(/\^([\^'nN])?/g, (m, pair?: string) => (pair !== undefined && !/\^[\^'nN]/.test(plain) ? m : `^^${pair ?? ""}`)).replace(/"/g, "^'"), Infinity, inner, rule, from);
    return `${sep}${quoted || /[,;:]/.test(coded) ? `"${coded}"` : coded}`;
  });
  if (stop) return undefined;
  const oldValue = line.slice(head);
  const open = openAt(oldValue, inValue);
  const next = fn(open, edged(mask(line, head, open, own.bits), open));
  if (next === undefined) return undefined;
  return name + params + (next === open ? oldValue : maskAt(next, 0, oldValue, inValue));
}

/** Setzt Werte in den Rohtext ein, ohne dessen Form zu brechen: `fn` bekommt je Inhaltszeile den Namen, jeden Parameterwert und den Wert, jeweils ohne Maskierung. Ein geänderter Parameter steht danach nach
 *  RFC 6868 maskiert da und in Anführungszeichen, wenn er Komma, Semikolon oder Doppelpunkt trägt; ein eingesetzter Wert, der `^'`, `^n` oder `^^` schon trägt (so stand der Name im Rohtext), behält sie; ein geänderter Name in Großbuchstaben. `undefined` von `fn` bricht ab, ebenso ein Name, der keiner
 *  ist. Den Text eines Verweises (`data:text/html,…`) bekommt `fn` dekodiert. Was `fn` nicht ändert, bleibt zeichengleich. Komma, Semikolon und Rückstrich des Werts stehen schon maskiert da; was `fn` dort einsetzt, führt es durch `mask`, sonst endet ein Text beim nächsten Lesen am
 *  ersten Komma. `stored`: der Rohtext, in dem die Werte einmal ersetzt wurden. Was dort schon mit demselben Namen und Wert steht, hat niemand geschrieben, und `mask` lässt es, wie es ist: ein Trennzeichen im
 *  Wert stand dort so. Nur in einer Zeile aus einem einzigen Text wird es auch dann maskiert, dort kann es nichts trennen. Trägt die Zeile dort `OWN_VALUE`, gilt das je Stelle, auch wenn die geschriebene Zeile den
 *  Parameter verloren hat. In eine neue Zeile kommt ein Wert, den `stored` so kennzeichnet, mit genauer Maskierung; jeder andere Platzhalter kann aus einer älteren Tabelle stammen, sein Wert ist dann schon
 *  maskiert. Erwartet entfalteten Text. */
export function mapRawValues(raw: string, fn: MapValue, stored = ""): string | undefined {
  const card = /^BEGIN:VCARD/im.test(raw);
  const before = new Map<string, (string | undefined)[]>();
  /** Je Feld und Platzhalter, in der Reihenfolge der Stellen: ob der Wert in der Schreibweise des Servers in der Tabelle steht. Nur aus gekennzeichneten Zeilen. */
  const fields = new Map<string, Map<string, boolean[]>>();
  const own = new Set<string>();
  const add = <K, V>(map: Map<K, V[]>, key: K, v: V): void => { const list = map.get(key); if (list === undefined) map.set(key, [v]); else list.push(v); };
  const fieldOf = (line: string): string => line.slice(0, Math.max(0, line.search(/[;:]/))).toUpperCase();
  for (const line of (stored === "" ? raw : stored).split(/\r?\n/)) {
    const { bits } = ownValue(line.slice(0, headEnd(line)));
    if (stored !== "") add(before, nameAndValue(line), bits);
    if (bits === undefined) continue;
    const field = fields.get(fieldOf(line)) ?? new Map<string, boolean[]>();
    fields.set(fieldOf(line), field);
    loosePlaceholders(openAt(line.slice(headEnd(line)), inValue)).forEach((p, nth) => {
      const served = servedAt(bits, nth);
      add(field, p.raw, served);
      if (!served) own.add(p.raw);
    });
  }
  const seen = new Map<string, number>();
  const mask = (line: string, head: number, open: string, bits?: string): Mask => {
    const key = nameAndValue(line);
    const same = before.get(key);
    const turn = seen.get(key) ?? 0;
    seen.set(key, turn + 1);
    const marks = same === undefined ? (stored === "" ? bits : undefined) : same[Math.min(turn, same.length - 1)];
    const rule = maskFor(line, head, card);
    const usual = same !== undefined && !SINGLE_TEXT.test(line) ? asIs : rule;
    const plain = maskPlainText(line, card);
    if (marks === undefined && (same !== undefined || rule === asIs)) return usual;
    const count = new Map<string, number>();
    const spots = new Map(loosePlaceholders(open).map((p, nth) => {
      const k = count.get(p.raw) ?? 0;
      count.set(p.raw, k + 1);
      return [p.start, { nth, k, raw: p.raw }];
    }));
    return (inserted, holder, at) => {
      const spot = at === undefined ? undefined : spots.get(at);
      if (marks !== undefined) return ((spot === undefined ? marks !== "0" : servedAt(marks, spot.nth)) ? usual : plain)(inserted);
      const name = spot !== undefined && own.has(spot.raw) ? spot.raw : holder ?? "";
      const here = fields.get(fieldOf(line))?.get(name)?.[spot?.k ?? 0];
      if (here === true) return (SINGLE_TEXT.test(line) ? rule : asIs)(inserted);
      return (own.has(name) ? plain : rule)(inserted);
    };
  };
  const pieces = withoutStop(raw).split(/(\r?\n)/);
  for (let i = 0; i < pieces.length; i += 2) {
    const next = mapValues(pieces[i] ?? "", fn, mask);
    if (next === undefined) return undefined;
    pieces[i] = next;
  }
  return pieces.join("");
}

const FOLD_AT = 75;
const octets = (ch: string): number => { const c = ch.codePointAt(0) ?? 0; return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; };

/** Faltet jede Zeile auf höchstens 75 Oktette (RFC 5545 3.1, RFC 6350 3.2), nie mitten in einem Zeichen. Gegenstück zu `unfoldLines`. */
export function foldLines(raw: string): string {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  return raw.split(/(\r?\n)/).map((line, i) => {
    if (i % 2 === 1 || line.length * 3 <= FOLD_AT) return line;
    let out = "";
    let used = 0;
    for (const ch of line) {
      const n = octets(ch);
      if (used + n > FOLD_AT) { out += `${eol} `; used = 1; }
      out += ch;
      used += n;
    }
    return out;
  }).join("");
}

/** Regeln schreibt iCalendar groß; ein zurückgesetzter Name („Mo“ statt `MO`) trägt die Schreibweise der Person. */
const RULE_LINE = new RegExp(`${PREFIX}(?:${RULE_NAMES})[;:]`, "i");

/** Setzt Platzhalter in Zeit-, Regel- und Zahlenzeilen eines gespeicherten Rohtexts zurück, der noch ganz durch die Erkennung ging (`DTSTART;VALUE=DATE:Telefon_…`). `reveal`: der Rückweg für eine Zeile,
 *  `undefined`, wenn er sie nicht auflösen kann. Eine Zeile, die danach nicht lesbar ist, bleibt, wie sie war; jede andere Zeile bleibt immer. Gibt es nichts zu heilen, kommt `raw` selbst zurück, sonst der entfaltete Text. */
export function restoreDataLines(raw: string, reveal: (line: string) => string | undefined): string {
  const flat = unfoldLines(raw); // eine Faltung kann mitten im Platzhalter liegen
  if (findPlaceholders(flat).length === 0) return raw;
  const healed = mapRawLines(flat, (line) => {
    if (dataLine(line) !== "unreadable" || findPlaceholders(line).length === 0) return line;
    const back = reveal(line);
    const next = back !== undefined && RULE_LINE.test(line) ? back.toUpperCase() : back;
    return next !== undefined && dataLine(next) === "readable" ? next : line;
  });
  return healed !== undefined && healed !== flat ? healed : raw;
}

const MARKUP = /[`#$%<>[\]!_~|]/g;
/** Wo die unsichtbaren Gegenstücke stehen: im Unicode-Block „Tags“, oder, wenn der Text dort schon etwas trägt, im Bereich für eigene Zeichen. */
const HIDING_BLOCKS = [0xe0000, 0xf0000] as const;
const hidingRange = (block: number): RegExp => new RegExp(`[${[..."`#$%<>[]!_~|"].map((c) => `\\u{${(block + c.charCodeAt(0)).toString(16)}}`).join("")}]`, "gu");

/** Der Weg, die Zeichen am Rand eines Namens zu verstecken und zurückzuholen, für alle Texte eines Objekts derselbe. `texts`: der Text, wie der Server ihn schickt; ein Zeichen, das er selbst trägt, bleibt so unberührt. */
export function markupHider(texts: readonly string[]): { hide: (name: string) => string; hideInNames: (raw: string) => string; show: (text: string) => string } {
  const block = HIDING_BLOCKS.find((b) => { const range = hidingRange(b); return !texts.some((t) => t.search(range) >= 0); }) ?? HIDING_BLOCKS[0];
  const range = hidingRange(block);
  /** Ein Name ohne die Zeichen am Rand, die Markdown als Auszeichnung liest: Der Pseudonymizer spart `#Muster` als Tag und Code zwischen Backticks aus, in einem Namensfeld ist beides aber ein Name. Im Inneren des
   *  Namens bleibt alles, wie es ist, sonst stünde das Gegenstück in der Tabelle. */
  const hide = (name: string): string => {
    const core = findableName(name);
    const at = core === "" ? -1 : name.indexOf(core);
    const edge = (text: string): string => text.replace(MARKUP, (c) => String.fromCodePoint(block + c.charCodeAt(0)));
    return at < 0 ? name : edge(name.slice(0, at)) + core + edge(name.slice(at + core.length));
  };
  return {
    hide,
    /** Jedes Namensfeld eines entfalteten Rohtexts: `FN`, `N`, `NICKNAME`, verwandte Personen und `CN` der Teilnehmenden. */
    hideInNames: (raw) => raw.split(/(\r?\n)/).map((line) => {
      if (/^(?:ATTENDEE|ORGANIZER);/i.test(line)) return line.replace(/(;CN=)("[^"]*"|[^";:]*)/gi, (_all, name: string, value: string) => name + (value.startsWith('"') ? `"${hide(value.slice(1, -1))}"` : hide(value)));
      if (!CARD_NAME.test(line)) return line;
      const head = headEnd(line);
      return line.slice(0, head + 1) + cutValue(line.slice(head + 1), separatorsOf(line, line.slice(head + 1))).map((p) => (p.length > 1 ? hide(p) : p)).join("");
    }).join(""),
    show: (text) => text.replace(range, (c) => String.fromCharCode((c.codePointAt(0) ?? block) - block)),
  };
}

const CARD_NAME = new RegExp(`${PREFIX}(?:FN|N|NICKNAME|RELATED|X-ABRELATEDNAMES)[;:]`, "i");

const hasOldMask = (v: unknown): boolean => (typeof v === "string" ? v.includes("\\;") : Array.isArray(v) && v.some(hasOldMask));
const withoutOldMask = (v: unknown): unknown => (typeof v === "string" ? v.replace(/\\;/g, ";") : Array.isArray(v) ? v.map(withoutOldMask) : v);

/** Ein gespeicherter Kontaktwert (Text oder Liste), wie er heute gelesen würde: Bis code-kit 0.146 las der Kontaktleser ein maskiertes Semikolon samt Rückstrich, Notizen und Stände von damals tragen `A\; B`, wo jetzt
 *  `A; B` gelesen wird. Führt der Server den Rückstrich wirklich (`server`), bleibt er: wer ihn in der Notiz entfernt, hat etwas geändert. */
export const asReadNow = (v: unknown, server: unknown): unknown => (hasOldMask(server) ? v : withoutOldMask(v));

/** Der Rohtext eines Objekts, wie ihn ein Befehl zurückließe, der nichts daran ändert: `ical.js` schreibt einzelne Zeilen in anderer Schreibweise (`\N` als `\n`, `\;` als `;`). `write`: lesen und unverändert schreiben,
 *  je Art. Leer, wenn der Rohtext nicht lesbar ist. */
export function rewrittenRaw(raw: string, write: { card: (raw: string) => string; calendar: (raw: string) => string }): string {
  try {
    return (/^BEGIN:VCARD/im.test(raw) ? write.card : write.calendar)(raw);
  } catch {
    return "";
  }
}
