// vendored from obsidian-kit@0.172.0, src/pure/editor-write.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// In einen Editor schreiben, ohne Zeilen anzufassen, die das Plugin nicht ändern will. Zwei Teile: der Anlass, mit dem geschrieben wird, und das Ersetzen Stück für Stück.
//
// Der Anlass (`origin`, in CodeMirror `userEvent`) ist der letzte Wert von `editor.replaceRange`, `editor.replaceSelection` und `editor.transaction`. Ohne ihn zählt Obsidian bei „Intelligente Listen“ (ab Werk an)
// die nummerierten Zeilen in und direkt hinter der Änderung neu, auch solche, die das Plugin nicht anfasst: Aus „24. Dezember“ wurde beim Einfügen darüber „6. Dezember“, und das Plugin meldete Erfolg
// (gemessen in Obsidian 1.16.2, Welle 50). Beide Namen stehen nicht in Obsidians Doku, sie sind in `app.js` 1.16.2 gelesen und stehen nur hier. Kennt eine spätere Fassung sie nicht mehr, zählt sie wieder;
// `note-edit` vergleicht deshalb nach dem Schreiben.
import { diffTokens, type WordToken } from "../code-kit/word-diff";
import type { EditorHandle } from "./block-writer";

/** Für jeden Schreibzug eines Plugins in einen Editor. So nennt Obsidian sein eigenes Neuzählen, deshalb zählt es danach nicht noch einmal. Es sichert die Notiz wie nach einer Eingabe. Steht die Schreibmarke
 *  direkt hinter `[[` oder `#`, kann dabei die Vorschlagsliste aufgehen. */
export const KEEP_LISTS = "input.renumber";

/** Nur für den Schreiber in `note-edit`: So setzt Obsidian einen Text von der Platte in die Ansicht. Kein eigener Filter Obsidians schreibt mit, aber es merkt die Notiz auch nicht zum Sichern vor. */
export const FROM_DISK = "set";

interface Span { from: number; to: number; text: string }

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** Die Spanne, in der sich `cur` und `next` unterscheiden. Die Grenzen liegen nie mitten in einem Surrogatpaar (eine Ersetzung dort zerrisse das Zeichen). */
function trim(cur: string, next: string, offset: number): Span {
  let a = 0;
  const max = Math.min(cur.length, next.length);
  while (a < max && cur.charCodeAt(a) === next.charCodeAt(a)) a++;
  // Der gemeinsame Anfang endet zwischen hohem und niedrigem Teil eines Paars: das Paar gehört ganz in die Spanne.
  if (a > 0 && isHigh(cur.charCodeAt(a - 1))) a--;
  let b = 0;
  while (b < max - a && cur.charCodeAt(cur.length - 1 - b) === next.charCodeAt(next.length - 1 - b)) b++;
  // Der gemeinsame Schluss beginnt mit dem niedrigen Teil eines Paars, dessen hoher Teil in der Spanne liegt.
  if (b > 0 && isLow(cur.charCodeAt(cur.length - b))) b--;
  return { from: offset + a, to: offset + cur.length - b, text: next.slice(a, next.length - b) };
}

/** Jede Zeile samt ihrem Zeilenende: So ergeben die Stücke aneinandergesetzt genau den Text, auch wenn nur der letzte Umbruch wegfällt. */
function lineTokens(text: string): WordToken[] {
  const out: WordToken[] = [];
  for (let start = 0; start < text.length;) {
    const nl = text.indexOf("\n", start);
    const end = nl === -1 ? text.length : nl + 1;
    out.push({ text: text.slice(start, end), start, end, kind: "word" });
    start = end;
  }
  return out;
}

/** Striche und Umbrüche je für sich, dazwischen der Inhalt der Zellen. Ein maskierter Strich (`[[Notiz\\|Alias]]`) gehört zum Inhalt. */
const cellTokens = (text: string): WordToken[] => Array.from(text.matchAll(/[|\n]|(?:\\[^\n]|[^|\n\\])+|\\/g), (m) => ({ text: m[0], start: m.index, end: m.index + m[0].length, kind: "word" }));

/** Je Stück aufeinanderfolgender geänderter Zeilen eine Spanne, aufsteigend, Positionen in `cur`; in Tabellenzeilen je geänderte Zelle eine. Sonst wäre eine Spalte mit Namen ein Stück über alle Zellgrenzen, Obsidian
 *  zeichnete die Tabelle neu, und die Zelle, in der jemand tippt, ginge zu. Feiner wird es nicht: Je Wort ergab ein neu geschriebener Absatz fast tausend Stücke. Liegen die erste und die letzte geänderte Zeile rund
 *  2000 Zeilen oder mehr auseinander, bleibt alles dazwischen eine Spanne; ebenso geänderte Tabellenzeilen am Stück mit zusammen rund 1000 Zellen oder mehr. */
function spans(cur: string, next: string): Span[] {
  return diffTokens(lineTokens(cur), lineTokens(next), { mergeGapTokens: 0 }).changes.flatMap((c) => {
    const a = cur.slice(c.oldStart, c.oldEnd), b = next.slice(c.newStart, c.newEnd);
    if (!a.includes("|") || !b.includes("|")) return [trim(a, b, c.oldStart)];
    return diffTokens(cellTokens(a), cellTokens(b), { mergeGapTokens: 0 }).changes.map((w) => trim(a.slice(w.oldStart, w.oldEnd), b.slice(w.newStart, w.newEnd), c.oldStart + w.oldStart));
  }).filter((s) => s.from < s.to || s.text !== "");
}

/** Der erste Buchstabe einer Zeile zwischen `from` und `to`, hinter dem noch etwas steht: Reicht ein Stück bis an das Ende der Zeile über einer Tabelle, fügt Obsidian dort eine Leerzeile ein. `rows`: auch in Tabellenzeilen. */
function letter(cur: string, from: number, to: number, rows: boolean): Span | null {
  for (let at = from; at < to;) {
    const nl = cur.indexOf("\n", at), end = nl === -1 || nl > to ? to : nl, line = cur.slice(at, end), m = rows || !line.includes("|") ? /\p{L}(?=.)/u.exec(line) : null;
    if (m !== null) return { from: at + m.index, to: at + m.index + m[0].length, text: m[0] };
    at = end + 1;
  }
  return null;
}

/** Ein Buchstabe, der durch sich selbst ersetzt wird, als zweites Stück neben dem einzigen in einer Tabellenzeile; `null`, wenn es dort keins ist oder keinen gibt. Tippt jemand in der geänderten Zelle, hält Obsidian
 *  einen Zug zurück, der nur in ihr liegt, und reicht ihn erst danach an den kleinen Editor der Zelle weiter (`cellSanitizerPlugin`, gelesen und gemessen in 1.16.2). Bis dahin steht noch der alte Text da, `note-edit`
 *  hielt das für abgelehnt und setzte die Ansicht neu: Die Zelle ging zu, und was man weitertippte, kam nirgends an. Mit einem Stück daneben gilt der ganze Zug sofort. Gesucht wird erst außerhalb der Tabelle, dann in
 *  ihren anderen Zeilen, nie in den Eigenschaften. */
function besideCell(cur: string, s: Span): Span | null {
  const row = cur.lastIndexOf("\n", s.from - 1) + 1, nl = cur.indexOf("\n", s.to), rowEnd = nl === -1 ? cur.length : nl;
  if (!cur.slice(row, rowEnd).includes("|")) return null;
  const close = cur.startsWith("---\n") ? cur.indexOf("\n---\n", 3) : -1, head = close === -1 ? 0 : close + 5;
  const above = Math.max(head, cur.lastIndexOf("\n\n", row)), gap = cur.indexOf("\n\n", s.to), below = gap === -1 ? cur.length : gap;
  return letter(cur, below, cur.length, false) ?? letter(cur, head, above, false) ?? letter(cur, rowEnd, below, true) ?? letter(cur, above, row, true);
}

/** Ersetzt im Editor nur, worin sich `cur` (sein jetziger Text) und `next` unterscheiden, jedes Stück für sich und alles in einem Zug: ein Strg+Z nimmt es zurück. Was dazwischen steht, wird nicht angefasst, auch
 *  Schreibmarke und Auswahl dort nicht. Eine einzige Spanne vom ersten bis zum letzten Unterschied genügt nicht: Wer unter „Notizen“ schrieb, während ein Umzug den Kopf darüber und den Link darunter änderte,
 *  tippte danach im Kopf weiter (Welle 50). Ohne `transaction` (eine Attrappe) geht es von hinten nach vorn, damit die Positionen stimmen.
 *
 *  Steht die Schreibmarke in oder vor den Eigenschaften, verwirft Obsidian den ganzen Zug, sobald ein Stück ganz in ihnen liegt (gelesen in 1.16.2; nicht beim Anlass `set`, betroffen ist also die Canvas-Karte). Eine
 *  Spanne, die darüber hinausreicht, lässt es durch. Steht nach dem Zug noch genau `cur` da, geht es deshalb so.
 *
 *  Liegt das einzige Stück in einer Tabellenzeile, geht beim Anlass `KEEP_LISTS` ein unveränderter Buchstabe daneben mit (`besideCell`). */
export function replaceDiff(editor: EditorHandle, cur: string, next: string, origin: string): void {
  let line = 0, start = 0; // `pos` geht nur vorwärts
  const pos = (offset: number): { line: number; ch: number } => {
    for (let nl = cur.indexOf("\n", start); nl !== -1 && nl < offset; nl = cur.indexOf("\n", start)) { line++; start = nl + 1; }
    return { line, ch: offset - start };
  };
  const found = spans(cur, next), only = found.length === 1 && origin === KEEP_LISTS && editor.transaction !== undefined ? found[0] : undefined, beside = only === undefined ? null : besideCell(cur, only);
  const changes = (beside === null ? found : [...found, beside].sort((a, b) => a.from - b.from)).map((s) => ({ from: pos(s.from), to: pos(s.to), text: s.text }));
  if (changes.length < 2 || editor.transaction === undefined) { for (const c of changes.reverse()) editor.replaceRange(c.text, c.from, c.to, origin); return; }
  editor.transaction({ changes }, origin);
  if (editor.getValue() !== cur) return;
  const whole = trim(cur, next, 0);
  line = 0; start = 0;
  editor.replaceRange(whole.text, pos(whole.from), pos(whole.to), origin);
}
