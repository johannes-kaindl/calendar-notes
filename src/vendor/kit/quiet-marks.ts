// vendored from obsidian-kit@0.171.2, src/pure/quiet-marks.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// quiet-marks.ts — fremder Text (Mail, Einladung, Dokument vom Server, Antwort eines Modells) bleibt in einer Notiz Text. Kein obsidian-Import. Hintergrund: Cockpit obsidian-kit.
//
// Nach dem Durchgang stehen `<` und `%` aus fremdem Text nirgends mehr nebeneinander:
//   · Text: ein unsichtbares Zeichen (U+2060) dazwischen. Es wird nur eingefügt.
//   · Kopf: dasselbe Zeichen im Wert selbst. So bleibt er geschützt, auch wenn Obsidian oder ein anderes Plugin den Kopf neu schreibt.
//     Wer Werte aus der Notiz vergleicht, als Kennung nimmt oder zurückschickt, liest sie durch `unquietValue`.
//     Bis 0.171.1 stand ein Teil der Werte als `\x3C%` in doppelten Anführungszeichen da. `quietHead` liest das weiter und schreibt es um.
// Anwenden auf den FERTIGEN Text, nicht auf die Teile: `Ada <` und eine Adresse `%…` ergeben erst zusammen die Zeichenfolge.
//
// ⚠️ Schreibt eine App selbst fremde Werte über `processFrontMatter`, gehen sie vorher durch `quietValue`, oder `quietHead` geht danach noch einmal über den Kopf.
import { doubleQuoted, locateFrontmatter, quoteScalar } from "./frontmatter";
import { quietMarkdown, quietMarks, unquietMarks } from "./quiet-code";

export { quietMarks, quietNewMarks, unquietMarks } from "./quiet-code";

const MARK = "<%";
// Eine Stelle, an der `quietMarks` sein Zeichen gesetzt hat, samt dem `<` davor (auch als Entität).
const QUIET_MARK = new RegExp("(?:&[a-z0-9#]+;?|[<>])\\u2060(?=[\\\\\\0]*[%&])", "gi");
const HOLD = "\u2060";
// Wo nur der Schutz das Zeichen setzt: gleich hinter Backticks, `~~~` oder `<code …>`, und vor `=` oder `$=` (auch als Entität). Der zweite Ausdruck beginnt am Zeichen davor, damit eine lange Reihe nur einmal gelesen wird.
const HOLD_BEHIND = /(`|~~~|<code\b[^<>]*>)\u2060+/gi;
const HOLD_BEFORE = /(^|[^\u2060])\u2060+(?=\\?(?:\$|&dollar;|&#0*36;?|&#x0*24;?)?\\?(?:=|&#0*61;?|&#x0*3d;?|&equals;))/gi;

/** Ein Text, eine Liste oder ein Objekt, jeder Text darin durch `fn`. */
function mapText(v: unknown, fn: (text: string) => string): unknown {
  if (typeof v === "string") return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapText(x, fn));
  // Ein Datum (js-yaml liest eins aus `2026-08-29`) ist kein Objekt mit Feldern.
  const fields = v instanceof Date ? null : asRecord(v);
  return fields === null ? v : Object.fromEntries(Object.entries(fields).map(([k, x]) => [fn(k), mapText(x, fn)]));
}

/** Ein Text, wie er als Feldwert steht. */
const quietText = (text: string): string => quietMarkdown(text);

/** Gegenstück zu `quietText`. Das Zeichen fällt an den Stellen weg, an denen es für den Text ohne jedes Zeichen stünde, und wie bei `unquietMarks` immer zwischen `<` und `%`; an jeder anderen gehört es zum Text und bleibt. Ausgangspunkt ist der geschützte Text:
 *  so kommt für einen Text und seine geschützte Fassung dasselbe heraus, auch wenn er das Zeichen schon mitbrachte.
 *  Wer ein geschütztes Feld von Hand weiterschreibt, verschiebt solche Stellen: Deshalb fällt es zuletzt auch dort weg, wo nur der Schutz es setzt. */
function unquietText(text: string): string {
  if (!text.includes(HOLD)) return text;
  const pieces = quietText(text).split(HOLD);
  const again = quietText(pieces.join(""));
  let out = "", k = 0;
  for (const [i, piece] of pieces.entries()) {
    // `k`: dieselbe Stelle in `again`, vor einem Zeichen, das dort steht.
    if (i > 0 && again.charAt(k) !== HOLD) out += HOLD;
    for (const c of piece) {
      if (again.charAt(k) === HOLD) k++;
      k += c.length;
    }
    out += piece;
  }
  return unquietMarks(out).replace(HOLD_BEHIND, "$1").replace(HOLD_BEFORE, "$1");
}

/** Ein Feldwert, auch in Listen und Verschachteltem: steht darin eine Abfrage oder `<%`, bekommt er das unsichtbare Zeichen. Jeder andere bleibt zeichengleich, und ein zweiter Durchgang ändert nichts.
 *  `quietHead` macht das selbst; einzeln nur für einen Wert, der über Obsidian in den Kopf geht (`processFrontMatter`). */
export function quietValue(value: string): string;
export function quietValue(value: unknown): unknown;
export function quietValue(value: unknown): unknown {
  return mapText(value, quietText);
}

/** Alle Texte in einem Wert. */
function textsIn(value: unknown): string[] {
  const out: string[] = [];
  mapText(value, (text) => { out.push(text); return text; });
  return out;
}

/** Ohne die Zeichen, mit denen YAML einen Text umschreibt oder umbricht. Aus `\x3C%` wird so kein `<%`. */
const bareYaml = (text: string): string => text.replace(/\\|'(?=')|\s+/g, "");

/** `quietValue` für einen Wert, der in einer Notiz `was` ersetzt: Eine Abfrage oder ein `<% … %>`, das in `was` stand, gehört der Person und bleibt, auch in einer Liste, zu der ein fremder Eintrag dazukommt.
 *  `head`: der Rohtext des alten Kopfs. Was dort nur umschrieben dastand (`\x3C%`, so schützte `quietHead` bis 0.171.1), ist fremd und bekommt das Zeichen. Ein zweiter Durchgang ändert nichts. */
export function quietNewValue(value: unknown, was: unknown, head: string): unknown {
  const raw = bareYaml(head);
  const own = textsIn(was).filter((text) => [...text.matchAll(/<%(?:(?!%>)[^])*/g)].every((m) => raw.includes(bareYaml(m[0]))));
  if (own.length === 0) return quietValue(value);
  const known = new Set(own), keep = own.join("\n\n");
  return mapText(value, (text) => (known.has(text) ? text : quietMarkdown(text, { keep })));
}

/** Gegenstück zu `quietValue`: der Wert, wie er vor dem Schutz war. Für jeden Wert, der aus einer Notiz gelesen und verglichen, als Kennung genommen oder zurückgeschickt wird, und für den Wert, mit dem er verglichen wird. */
export function unquietValue(value: string): string;
export function unquietValue(value: unknown): unknown;
export function unquietValue(value: unknown): unknown {
  return mapText(value, unquietText);
}

/** Liest YAML zu einem Objekt; darf werfen. In Obsidian `parseYaml`. */
export type ParseYaml = (yaml: string) => unknown;

const asRecord = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Ein Wert in YAML. Ein `<%` darin bleibt, wie es ist: es gehört der Person, fremde Werte sind vorher durch `quietValue` gegangen. */
function scalar(v: unknown): string {
  if (typeof v === "string" && !v.includes(MARK)) return v === "" || /[\][{}]/.test(v) ? doubleQuoted(v) : quoteScalar(v);
  // JSON ist YAML: Zahlen, Wahrheitswerte, `null` und Verschachteltes; jeder Text darin steht in doppelten Anführungszeichen.
  return typeof v === "string" ? doubleQuoted(v) : JSON.stringify(v ?? null);
}

const entry = (key: string, v: unknown): string => `${quoteScalar(key)}: ${Array.isArray(v) ? `[${v.map(scalar).join(", ")}]` : scalar(v)}`;

/** Was hinter dem Wert eines Eintrags steht: Zeilenende, Leerzeilen und Kommentare auf Spalte 0. */
function restOf(text: string): string {
  let from = text.length;
  for (;;) {
    const nl = text.lastIndexOf("\n", from - 1);
    if (nl === -1 || !/^(?:#|\r?$)/.test(text.slice(nl + 1, from))) return text.slice(from);
    from = text[nl - 1] === "\r" ? nl - 1 : nl;
  }
}

/** Die Einträge des Kopfs: jeder beginnt mit einer Zeile auf Spalte 0, die weder Kommentar noch Listenpunkt ist. */
export function entriesOf(raw: string): string[] {
  const out: string[] = [];
  for (const line of raw.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (out.length === 0 || !/^(?:[ \t#]|-(?:[ \t]|\r?\n|$)|\r?\n|$)/.test(line)) out.push(line);
    else out[out.length - 1] += line;
  }
  return out;
}

/** Nur ein Eintrag, der eins davon enthält, wird überhaupt gelesen. Der Rückstrich, weil YAML jedes Zeichen auch als `\x3C`, `\u003C` oder `\U0000003C` schreiben kann. */
const SUSPECT = /[<&=\\]|dataview|js-engine/i;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Der Kopf einer ganzen Notiz: jeder Eintrag aus `foreign` (Groß-/Kleinschreibung egal), dessen Wert `<%` oder eine Abfrage enthält, bekommt das unsichtbare Zeichen (`quietValue`), eine Liste steht danach einzeilig.
 * `unquietValue` nimmt es wieder heraus. Brachte ein Wert das Zeichen an derselben Stelle schon mit, ist es davon nicht zu unterscheiden: es bleibt in der Notiz stehen, und zwei Werte vergleicht man deshalb
 * erst, wenn beide durch `unquietValue` gegangen sind.
 * Alles andere bleibt Byte für Byte: der Text, die übrigen Einträge und damit auch ein `<%`, das jemand selbst als Anlage-Wert eingetragen hat. Ein Kommentar in den Zeilen eines umgeschriebenen Werts geht verloren.
 * Das Ergebnis hängt nur am Wert, nicht an der Schreibweise davor; ein zweiter Durchgang ändert nichts.
 *
 * `parse`: in Obsidian `parseYaml`. Es muss derselbe Leser sein, der die Notiz später liest.
 * `quieted`: wie der geschützte Wert eines Felds aus `foreign` aussieht (`quietNewValue`, wo Eigenes in demselben Feld bleiben soll). Es läuft je Feld mehrmals und muss für sein eigenes Ergebnis dasselbe liefern; der Name
 * kommt, wie er in der Notiz steht. Ab einem Eintrag, der nicht zu lesen ist, wird es nicht gefragt: Dort bekommt alles das Zeichen, auch ein eigener Befehl.
 * Liest `parse` den Kopf im Ganzen nicht, dann jeden Eintrag für sich; ab dem ersten, der auch so nicht geht, bekommt der Rest das unsichtbare Zeichen (`quietMarks`), denn dort ist nicht mehr zu sagen, wem eine Zeile gehört.
 */
export function quietHead(note: string, foreign: readonly string[], parse: ParseYaml, quieted: (key: string, value: unknown) => unknown = (_key, value) => quietValue(value)): string {
  // Leerraum hinter dem Schlusszaun: `getFrontMatterInfo` und der `metadataCache` lesen das als Kopf.
  const span = locateFrontmatter(note, { lenientClose: true });
  if (!span || !SUSPECT.test(span.raw)) return note;
  const names = new Set(foreign.map((k) => k.toLowerCase()));
  const eol = span.open.endsWith("\r\n") ? "\r\n" : "\n";
  const read = (yaml: string): Record<string, unknown> | null => {
    try {
      return asRecord(parse(yaml));
    } catch {
      return null;
    }
  };
  /** Der Eintrag für sich gelesen, wenn genau ein Feld darin steht. */
  const single = (text: string): [string, unknown] | null => {
    const [first, ...more] = Object.entries(read(text) ?? {});
    return first !== undefined && more.length === 0 ? first : null;
  };
  const quiet = (text: string, key: string, value: unknown): string => {
    if (!isForeign(key)) return text;
    const next = quieted(key, value);
    // Ein eigener Befehl, der bleibt, soll auch seine Schreibweise behalten: neu geschrieben wird nur, was sich ändert oder offen dasteht, obwohl es im Wert das Zeichen trägt.
    return !same(next, value) || (text.includes(MARK) && !JSON.stringify(next).includes(MARK)) ? entry(key, next) + restOf(text) : text;
  };
  // Mit dem Zeilenende vor dem Schlusszaun, das `raw` nicht enthält: bei einem Blockskalar (`|`, `|+`) gehört es zum Wert.
  const head = span.raw + eol, entries = entriesOf(head), all = read(head);
  const rebuild = (text: string): string => span.open + text.slice(0, -eol.length) + span.close + note.slice(span.bodyFrom);
  const isForeign = (key: string): boolean => names.has(key.toLowerCase());
  /** Jeder Eintrag neu, aus dem ganzen Kopf. Hat ein eigenes Feld die Zeichenfolge nur über einen Verweis oder eine Umschreibung, stünde sie erst durch das Ausschreiben offen da: Dann bekommt es das Zeichen auch. */
  const whole = (fields: Record<string, unknown>): string => {
    const indirect = new Set(entries.filter((e) => !e.includes(MARK) && /\\|[\s[{,]\*[^\s*]/.test(e)).map((e) => e.slice(0, Math.max(0, e.indexOf(":"))).trim().replace(/^(["'])(.*)\1$/, "$2")));
    return rebuild(Object.entries(fields).map(([k, v]) => entry(k, isForeign(k) ? quieted(k, v) : indirect.has(k) ? quietValue(v) : v) + eol).join(""));
  };
  const out: string[] = [];
  for (const [i, text] of entries.entries()) {
    const field = all !== null && !SUSPECT.test(text) ? null : single(text);
    if (all === null) {
      if (field === null) return rebuild(out.join("") + quietMarks(entries.slice(i).join("")));
      out.push(quiet(text, ...field));
    } else if (!SUSPECT.test(text)) out.push(text);
    else if (field !== null && Object.hasOwn(all, field[0]) && same(all[field[0]], field[1])) out.push(quiet(text, ...field));
    // Der Eintrag bedeutet für sich etwas anderes als im Ganzen (Wert über mehrere Zeilen ohne Einzug, Verweis auf einen Anker).
    else if (span.raw.includes(MARK) || Object.entries(all).some(([k, v]) => isForeign(k) && !same(quieted(k, v), v))) return whole(all);
    else return note;
  }
  const written = out.join("");
  if (all === null) return rebuild(written);
  // Anker und Verweise: trug ein umgeschriebener Eintrag den Anker, liest sich der Kopf nicht mehr; ein Verweis auf ein eigenes Feld steht noch so da wie vorher.
  const want = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, isForeign(k) ? quieted(k, v) : v]));
  return same(written === head ? all : read(written), want) ? rebuild(written) : whole(all);
}

/** Wie oft die Zeichenfolge offen im Rohtext steht. */
const openMarks = (text: string): number => text.split(MARK).length - 1;

/** Ob das Feld `key` im Wert `<%` trägt, im Rohtext aber nicht: so schrieb es `quietHead` bis 0.171.1. Wer den Kopf neu ausschreibt (`stringifyYaml`), fragt das vorher und nennt `quietHead` diese Felder. */
export function isEscapedField(note: string, key: string, value: unknown, parse: ParseYaml): boolean {
  return JSON.stringify(value)?.includes(MARK) === true && openMarks(quietHead(note, [key], parse)) >= openMarks(note);
}

/**
 * Der Name, unter dem eine fremde Datei (Anhang, Download) gespeichert wird. Aus dem `<` vor einem `%` wird `_`: ein Link auf die Datei steht im Text einer Notiz und muss passen, ein unsichtbares Zeichen taugt dort nicht.
 * Eine Notiz (`.md`), deren Inhalt die Zeichenfolge enthält, bekommt `.txt` angehängt: so bleibt der Inhalt Byte für Byte. Der Name steht vor dem Anlegen fest, nicht erst durch ein Umbenennen danach.
 * Anwenden auf den ENDGÜLTIGEN Namen: nimmt danach noch jemand einen Punkt oder ein Leerzeichen vom Ende (`x.md.`), entsteht doch eine `.md`.
 */
export function quietFileName(name: string, data: ArrayBuffer | Uint8Array): string {
  const safe = quietMarks(name).replace(QUIET_MARK, "_");
  if (!/\.md$/i.test(safe)) return safe;
  const text = new TextDecoder().decode(data);
  return quietMarks(text) === text ? safe : `${safe}.txt`;
}
