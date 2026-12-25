// vendored from obsidian-kit@0.171.1, src/pure/quiet-marks.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// quiet-marks.ts — fremder Text (Mail, Einladung, Dokument vom Server, Antwort eines Modells) bleibt in einer Notiz Text. Kein obsidian-Import. Hintergrund: Cockpit obsidian-kit.
//
// Nach dem Durchgang stehen `<` und `%` aus fremdem Text nirgends mehr nebeneinander:
//   · Text: ein unsichtbares Zeichen (U+2060) dazwischen. Es wird nur eingefügt.
//   · Kopf: `\x3C%` in doppelten Anführungszeichen. YAML liest daraus wieder genau `<%`, der Wert bleibt zeichengleich. Nur ein Wert, in dem auch ein `+` steht oder den `quietQueries` ändert, bekommt das unsichtbare Zeichen selbst.
//     Wer Werte aus der Notiz vergleicht, als Kennung nimmt oder zurückschickt, liest sie durch `unquietValue`.
// Anwenden auf den FERTIGEN Text, nicht auf die Teile: `Ada <` und eine Adresse `%…` ergeben erst zusammen die Zeichenfolge.
//
// ⚠️ Nach jedem eigenen Schreiben über `processFrontMatter` gehört `quietHead` noch einmal über den Kopf.
import { doubleQuoted, locateFrontmatter, quoteScalar } from "./frontmatter";
import { quietMarkdown, quietMarks, quietQueries, unquietMarks } from "./quiet-code";

export { quietMarks, quietNewMarks, unquietMarks } from "./quiet-code";

const MARK = "<%";
// Eine Stelle, an der `quietMarks` sein Zeichen gesetzt hat, samt dem `<` davor (auch als Entität).
const QUIET_MARK = new RegExp("(?:&[a-z0-9#]+;?|[<>])\\u2060(?=[\\\\\\0]*[%&])", "gi");
const HOLD = "\u2060";
const PLUS = /\+|&plus;|&#0*43;?|&#x0*2b;?/i;

/** Ein Text, eine Liste oder ein Objekt, jeder Text darin durch `fn`. */
function mapText(v: unknown, fn: (text: string) => string): unknown {
  if (typeof v === "string") return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapText(x, fn));
  const fields = asRecord(v);
  return fields === null ? v : Object.fromEntries(Object.entries(fields).map(([k, x]) => [fn(k), mapText(x, fn)]));
}

/** Ein Text, wie er als Feldwert steht: `quietQueries`, und wo `<%` und irgendwo ein `+` stehen, auch `quietMarks`. */
const quietText = (text: string): string => (PLUS.test(text) ? quietMarkdown(text) : quietQueries(text));

/** Gegenstück zu `quietText`. Das Zeichen fällt an den Stellen weg, an denen es für den Text ohne jedes Zeichen stünde, und wie bei `unquietMarks` immer zwischen `<` und `%`; an jeder anderen gehört es zum Text und bleibt. Ausgangspunkt ist der geschützte Text:
 *  so kommt für einen Text und seine geschützte Fassung dasselbe heraus, auch wenn er das Zeichen schon mitbrachte. */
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
  return unquietMarks(out);
}

/** Ein Feldwert, auch in Listen und Verschachteltem: steht darin eine Abfrage oder `<%` mit irgendwo einem `+`, bekommt er das unsichtbare Zeichen. Jeder andere bleibt zeichengleich, und ein zweiter Durchgang ändert nichts.
 *  `quietHead` macht das selbst; einzeln nur für einen Wert, der über Obsidian in den Kopf geht (`processFrontMatter`). */
export function quietValue(value: string): string;
export function quietValue(value: unknown): unknown;
export function quietValue(value: unknown): unknown {
  return mapText(value, quietText);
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

/** In doppelten Anführungszeichen ist `\x3C` das `<`. Davor steht nie ein halbes Escape: `doubleQuoted` und `JSON.stringify` schreiben `\` immer als `\\`. */
const escaped = (quoted: string): string => quoted.replaceAll(MARK, "\\x3C%");

/** Ein Wert in YAML. `quiet`: mit `\x3C%`; sonst bleibt `<%`, wie es ist, denn dann gehört es der Person. */
function scalar(v: unknown, quiet: boolean): string {
  if (typeof v === "string" && !v.includes(MARK)) return v === "" || /[\][{}]/.test(v) ? doubleQuoted(v) : quoteScalar(v);
  // JSON ist YAML: Zahlen, Wahrheitswerte, `null` und Verschachteltes; jeder Text darin steht in doppelten Anführungszeichen.
  const quoted = typeof v === "string" ? doubleQuoted(v) : JSON.stringify(v ?? null);
  return quiet ? escaped(quoted) : quoted;
}

const entry = (key: string, v: unknown, quiet: boolean): string => `${quoteScalar(key)}: ${Array.isArray(v) ? `[${v.map((x) => scalar(x, quiet)).join(", ")}]` : scalar(v, quiet)}`;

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
function entriesOf(raw: string): string[] {
  const out: string[] = [];
  for (const line of raw.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (out.length === 0 || !/^(?:[ \t#]|-(?:[ \t]|\r?\n|$)|\r?\n|$)/.test(line)) out.push(line);
    else out[out.length - 1] += line;
  }
  return out;
}

/** Nur ein Eintrag, der eins davon enthält, wird überhaupt gelesen. */
const SUSPECT = /[<&=]|\\x3C|dataview|js-engine/i;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Der Kopf einer ganzen Notiz: jeder Eintrag aus `foreign` (Groß-/Kleinschreibung egal), dessen Rohtext `<%` enthält, steht danach mit `\x3C%` da, eine Liste einzeilig. Gelesen ergibt er denselben Wert.
 * Nur ein Wert, in dem auch ein `+` steht oder den `quietQueries` ändert, bekommt das unsichtbare Zeichen (`quietValue`); `unquietValue` nimmt es wieder heraus. Brachte ein Wert das Zeichen an
 * derselben Stelle schon mit, ist es davon nicht zu unterscheiden: es bleibt in der Notiz stehen, und zwei Werte vergleicht man deshalb erst, wenn beide durch `unquietValue` gegangen sind.
 * Alles andere bleibt Byte für Byte: der Text, die übrigen Einträge und damit auch ein `<%`, das jemand selbst als Anlage-Wert eingetragen hat. Ein Kommentar in den Zeilen eines umgeschriebenen Werts geht verloren.
 * Das Ergebnis hängt nur am Wert, nicht an der Schreibweise davor; ein zweiter Durchgang ändert nichts.
 *
 * `parse`: in Obsidian `parseYaml`. Es muss derselbe Leser sein, der die Notiz später liest.
 * Liest `parse` den Kopf im Ganzen nicht, dann jeden Eintrag für sich; ab dem ersten, der auch so nicht geht, bekommt der Rest das unsichtbare Zeichen (`quietMarks`), denn dort ist nicht mehr zu sagen, wem eine Zeile gehört.
 */
export function quietHead(note: string, foreign: readonly string[], parse: ParseYaml): string {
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
    if (!names.has(key.toLowerCase())) return text;
    const quieted = quietValue(value);
    return text.includes(MARK) || !same(quieted, value) ? entry(key, quieted, true) + restOf(text) : text;
  };
  // Mit dem Zeilenende vor dem Schlusszaun, das `raw` nicht enthält: bei einem Blockskalar (`|`, `|+`) gehört es zum Wert.
  const head = span.raw + eol, entries = entriesOf(head), all = read(head);
  const rebuild = (quieted: string): string => span.open + quieted.slice(0, -eol.length) + span.close + note.slice(span.bodyFrom);
  const out: string[] = [];
  for (const [i, text] of entries.entries()) {
    const field = all !== null && !SUSPECT.test(text) ? null : single(text);
    if (all === null) {
      if (field === null) return rebuild(out.join("") + quietMarks(entries.slice(i).join("")));
      out.push(quiet(text, ...field));
    } else if (!SUSPECT.test(text)) out.push(text);
    else if (field !== null && Object.hasOwn(all, field[0]) && same(all[field[0]], field[1])) out.push(quiet(text, ...field));
    // Der Eintrag bedeutet für sich etwas anderes als im Ganzen (Wert über mehrere Zeilen ohne Einzug, Anker): dann jeder Eintrag neu, aus dem ganzen Kopf.
    else if (span.raw.includes(MARK) || Object.entries(all).some(([k, v]) => names.has(k.toLowerCase()) && !same(quietValue(v), v)))
      return rebuild(Object.entries(all).map(([k, v]) => (names.has(k.toLowerCase()) ? entry(k, quietValue(v), true) : entry(k, v, false)) + eol).join(""));
    else return note;
  }
  return rebuild(out.join(""));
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
