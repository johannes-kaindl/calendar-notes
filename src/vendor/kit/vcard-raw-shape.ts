// vendored from obsidian-kit@0.169.0, src/pure/vcard-raw-shape.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Rohtext von vCard und iCalendar vor und nach dem Pseudonymisieren (Welle 48, p-cal; Erstverbraucher calendar-notes). Obsidian-frei und ohne Vault-Annahme: Kandidat für code-kit, sobald dort ein Tag ansteht.
//
// Gegliederte Anschrift im Rohtext: `ADR:;;Straße;Ort;;PLZ;` trägt Ort und Postleitzahl durch Semikolon getrennt, und die Erkennung des Pseudonymizers findet sie nur zusammen im
// Fließtext („10115 Berlin“). Vor der Erkennung setzt `shapeAdr` PLZ und Ort zu „PLZ Ort“ im Ortsfeld zusammen und markiert das PLZ-Feld mit `ADR_MARK`; nach dem Zurücksetzen teilt `unshapeAdr` das
// Ortsfeld am ersten Leerzeichen wieder auf. Beides ist verlustfrei, solange die PLZ kein Leerzeichen trägt und `ADR_MARK` im Text sonst nicht vorkommt; sonst bleibt die Zeile, wie sie ist (Rest bleibt
// stehen, wird nicht still falsch). Escape-bewusst: `\;` trennt nicht. Kein Lookbehind (iOS Safari vor 16.4).

import { findPlaceholders } from "../code-kit/placeholder";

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

/** Gegenstück zu `shapeAdr`, auf dem zurückgesetzten Text. */
export function unshapeAdr(text: string): string {
  if (!text.includes(ADR_MARK)) return text;
  return mapAdrLines(text, (f) => {
    if (f[ZIP] !== ADR_MARK) return null;
    const joined = f[CITY] ?? "";
    const at = joined.indexOf(" ");
    if (at <= 0) return null;
    const next = [...f];
    next[ZIP] = joined.slice(0, at);
    next[CITY] = joined.slice(at + 1);
    return next;
  });
}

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
// Im Rohtext heißt ein Umbruch im Wert `\n` oder `\N` (Rückstrich und n), in einem Parameter auch `^n` (RFC 6868) oder mit zwei Rückstrichen (Apple). Für eine Erkennung klebt das n am Wort danach: „\nAnna Muster“ ist kein Name,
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
const isBreak = (pair: string, inHead: boolean): boolean => pair === "\\n" || pair === "\\N" || (inHead && /^(?:\^n|\\\\[nN])$/.test(pair));

const openAt = (line: string, head: number): string => line.replace(PAIR, (pair: string, at: number) => (isBreak(pair, at < head) ? "\n" : pair));

/** `line`: der Text vor dem Öffnen. Trägt `text` noch gleich viele Umbrüche, bekommt jeder seine alte Schreibweise, sonst `\n` und im Kopf `^n`. */
function maskAt(text: string, head: number, line: string, lineHead: number): string {
  const forms = [...line.matchAll(/\\\\[nN]|\\[\s\S]|\^[n^']|\r/g)].filter((m) => m[0] === "\r" || isBreak(m[0], m.index < lineHead)).map((m) => m[0]);
  const same = (text.match(LINE_BREAK)?.length ?? 0) === forms.length;
  let next = 0;
  return text.replace(LINE_BREAK, (_break: string, at: number) => (same ? forms[next++] ?? "\\n" : at < head ? "^n" : "\\n"));
}

/** Öffnet die maskierten Umbrüche EINER Inhaltszeile. `\\n` (Rückstrich, dann n) ist keiner, `^n` nur vor dem Doppelpunkt. */
export function openBreaks(line: string): string {
  return openAt(line, headEnd(line));
}

/** Gegenstück zu `openBreaks`: maskiert jeden Umbruch des Textes. `line`: die Zeile vor `openBreaks`, damit jeder Umbruch seine Schreibweise behält. */
export function maskBreaks(text: string, line: string): string {
  return maskAt(text, headEnd(text), line, headEnd(line));
}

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
  const mine = unfoldLines(raw).split(/(\r?\n)/);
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
  return mine.join("");
}

/** Auszeichnung, die Markdown über das Zeilenende hinaus liest: Code, Kommentar, Formel. Ein einzelner Rückstrich im Titel versteckte sonst alles bis zum nächsten vor der Erkennung, auch Teilnehmende. */
const CROSSES_LINES = /[`]|~~~|<!--|%%|\$\$/;

/** Zeile, die im gemeinsamen Teil für eine herausgenommene steht. */
const STAND_IN = "X-OWN-PART-";

/** Teilt den entfalteten Rohtext für eine Erkennung, die Markdown liest: zuerst der Text, dann jede Zeile mit einem Umbruch im Wert oder zeilenübergreifender Auszeichnung für sich, mit echten Umbrüchen; im Text
 *  steht für sie eine Ersatzzeile. Lesbare Zeilen mit Zeit, Regel, Zahl oder festem Wort (`dataLine`) stehen in keinem Teil: ein Datum ohne Uhrzeit gälte als Telefonnummer, ein Wochentag als Name. Ebenso fehlen die
 *  Bytes von Foto, Anhang und Kartenverweis. `join` setzt beides unverändert wieder ein und die (ersetzten) Teile wieder zusammen; `undefined`, wenn eine Ersatzzeile oder die Stelle der Bytes fehlt. */
export function splitRaw(raw: string): { parts: string[]; join: (parts: readonly string[]) => string | undefined } {
  /** `part`: die Stelle in `parts`; ohne sie ist die Zeile zurückgehalten. */
  const own: { line: string; part?: number; bytes?: string }[] = [];
  const sent: string[] = [];
  const eachLine = (text: string, fn: (line: string) => string): string => text.split(/(\r?\n)/).map((x, i) => (i % 2 === 1 ? x : fn(x))).join("");
  const shared = eachLine(raw, (line) => {
    const cut = cutBytes(line);
    if (cut !== undefined) own.push({ ...cut, part: sent.push(openBreaks(cut.line)) });
    else if (dataLine(line) === "readable") own.push({ line });
    else if (openBreaks(line) === line && !CROSSES_LINES.test(line) && !line.startsWith(STAND_IN)) return line;
    else own.push({ line, part: sent.push(openBreaks(line)) });
    return `${STAND_IN}${String(own.length)}:`;
  });
  return {
    parts: [shared, ...sent],
    join: (parts) => {
      let next = 0;
      let lost = false;
      const out = eachLine(parts[0] ?? "", (line) => {
        const o = own[next];
        if (o === undefined || line !== `${STAND_IN}${String(next + 1)}:`) return line;
        next++;
        if (o.part === undefined) return o.line;
        const text = maskBreaks(parts[o.part] ?? "", o.line);
        if (o.bytes === undefined) return text;
        const at = text.indexOf(ADR_MARK);
        lost ||= at < 0;
        return text.slice(0, at) + o.bytes + text.slice(at + 1);
      });
      return next === own.length && !lost ? out : undefined;
    },
  };
}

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

function mapValues(line: string, fn: (value: string) => string | undefined): string | undefined {
  const head = headEnd(line);
  const nameEnd = head === 0 ? 0 : line.search(/[;:]/);
  const oldName = line.slice(0, nameEnd);
  /** Ein Kontakt „Role“ oder „CN“ steht auch als Name im Rohtext; zurück muss er in Großbuchstaben. */
  const mapName = (old: string): string | undefined => {
    const next = fn(old);
    return next === undefined || next === old ? next : NAME.test(next.toUpperCase()) ? next.toUpperCase() : undefined;
  };
  const name = oldName === "" ? "" : mapName(oldName);
  if (name === undefined) return undefined;
  let stop = false;
  const params = line.slice(nameEnd, head).replace(PARAM, (whole: string, param: string | undefined, sep: string, value: string) => {
    if (param !== undefined) {
      const back = stop ? undefined : mapName(param);
      if (back === undefined) { stop = true; return whole; }
      return `;${back}`;
    }
    const quoted = value.startsWith('"');
    const inner = quoted ? value.slice(1, -1) : value;
    const plain = inner.replace(PAIR, (pair: string) => (isBreak(pair, true) ? "\n" : pair === "^^" ? "^" : pair === "^'" ? '"' : pair));
    const next = stop ? undefined : fn(plain);
    if (next === undefined) { stop = true; return whole; }
    if (next === plain) return whole;
    const coded = maskAt(next.replace(/\^/g, "^^").replace(/"/g, "^'"), Infinity, inner, Infinity);
    return `${sep}${quoted || /[,;:]/.test(coded) ? `"${coded}"` : coded}`;
  });
  if (stop) return undefined;
  const oldValue = line.slice(head);
  const open = openAt(oldValue, 0);
  const next = fn(open);
  if (next === undefined) return undefined;
  return name + params + (next === open ? oldValue : maskAt(next, 0, oldValue, 0));
}

/** Setzt Werte in den Rohtext ein, ohne dessen Form zu brechen: `fn` bekommt je Inhaltszeile den Namen, jeden Parameterwert und den Wert, jeweils ohne Maskierung. Ein geänderter Parameter steht danach nach
 *  RFC 6868 maskiert da und in Anführungszeichen, wenn er Komma, Semikolon oder Doppelpunkt trägt; ein geänderter Name in Großbuchstaben. `undefined` von `fn` bricht ab, ebenso ein Name, der keiner
 *  ist. Was `fn` nicht ändert, bleibt zeichengleich. Erwartet entfalteten Text. */
export function mapRawValues(raw: string, fn: (value: string) => string | undefined): string | undefined {
  const pieces = raw.split(/(\r?\n)/);
  for (let i = 0; i < pieces.length; i += 2) {
    const next = mapValues(pieces[i] ?? "", fn);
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
