// vendored from obsidian-kit@0.171.1, src/pure/quiet-code.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Fremder Text (Modell, Server, Dokument), der in einer Notiz steht und dort Text bleiben soll.
 *
 *  Code, dessen getrimmter Text mit `=` oder `$=` beginnt, und ein Zaun mit einer der Sprachen in `LANGUAGE` bekommen ein unsichtbares U+2060. `trim()` nimmt es
 *  nicht weg. Hintergrund: Cockpit obsidian-kit.
 *
 *  - {@link quietBlock}, {@link quietSpan}: Inhalt eines Codeblocks oder zwischen Backticks, die der Aufrufer selbst schreibt.
 *  - {@link quietMarkdown}: ganzer Text, der Markdown bleiben soll. Findet die Stellen selbst und trennt auch die Zeichenfolge, die `quietMarks` trennt.
 *  - {@link quietQueries}: dasselbe ohne `quietMarks`, für einen Feldwert (`quiet-marks`).
 *
 *  Nur für Text, der Text ist. Ein Block, den ein Leser wieder zerlegt (`svg`, `mermaid`, JSON), bekommt es nicht: dort stünde ein Zeichen zu viel. Für HTML gibt es {@link quietHtmlBlock}, für eine Sprache mit `#`-Kommentaren {@link quietHashBlock}.
 *  Gilt für genau diese Anfänge und Sprachnamen. */
import { decodeEntities } from "../code-kit/decode-entities";
import { listAllFences } from "../code-kit/fences";
import { quietMarks, unquietMarks } from "../code-kit/quiet-text";
import { escapeRegExp } from "../code-kit/regexp-escape";

// Fließtext und sein Rückweg liegen in code-kit, damit `safe-markdown` und `markdown-table` sie dort selbst aufrufen. Für einen Feldwert ist `unquietValue` da (`quiet-marks`).
export { quietMarks, unquietMarks };

const HOLD = "\u2060";
/** `\s` und `trim()` meinen dieselben Zeichen (auch NBSP und BOM). U+0000 dazu: es kommt bis in den Codeblock, erst der HTML-Leser lässt es weg. */
const READ_AS_EXPRESSION = /^[\s\0]*(?:\$\0*)?=/;

/** Der Inhalt eines Codeblocks. Das Zeichen steht in einer eigenen Zeile darüber, der Text selbst bleibt Zeichen für Zeichen gleich. */
export function quietBlock(text: string): string {
  return READ_AS_EXPRESSION.test(text) ? `${HOLD}\n${text}` : text;
}

/** Der Inhalt eines Codeblocks mit HTML, den ein Leser wieder zerlegt. Davor steht ein leerer Kommentar in einer eigenen Zeile: er bringt kein sichtbares Zeichen in die Seite. */
export function quietHtmlBlock(html: string): string {
  return READ_AS_EXPRESSION.test(html) ? `<!-- -->\n${html}` : html;
}

/** Dasselbe für eine Sprache, in der `#` eine Kommentarzeile beginnt: davor steht eine solche Zeile ohne Text. */
export function quietHashBlock(text: string): string {
  return READ_AS_EXPRESSION.test(text) ? `#\n${text}` : text;
}

/** Der Inhalt zwischen Backticks. Das Zeichen steht direkt davor. */
export function quietSpan(text: string): string {
  return READ_AS_EXPRESSION.test(text) ? `${HOLD}${text}` : text;
}

// ---- ganzer Text --------------------------------------------------------------------------------------------------
//
// Der Text wird nicht wie im Renderer gelesen, sondern vorsichtig: Eine Stelle bleibt nur dann unberührt, wenn sie in jeder denkbaren Lesart harmlos ist. Im
// Zweifel steht ein unsichtbares Zeichen zu viel da, nie eines zu wenig. Zu viel schadet nur, wo jemand Code kopiert; deshalb sind die häufigen Fälle genau:
// ein Zaun am Zeilenanfang (`sureFences`) und ein schließender Backtick (`Backticks`).

/** Was vor `=` und `$=` stehen darf, ohne dass der Codetext anders beginnt. */
const BLANK = "[\\s\\0]";
/** Ein Ausdruck. Folgt noch ein `=` oder schon das Zeichen, ist es keiner (`==`, `===`, Unterstrich einer Überschrift). */
const EXPRESSION = `(?:\\$\\0*)?=(?!\\0*[=${HOLD}])`;
/** Sprachen, vor deren Namen im Zaun das Zeichen steht (dieselben wie in code-kit `safe-markdown`). */
const LANGUAGE = "dataview(?:js)?|js-engine";
const EXPRESSION_LINE = new RegExp(`^${BLANK}*${EXPRESSION}`);
const LANGUAGE_FENCE = new RegExp(`^(\`{3,}|~{3,})[ \\t]*(?:${LANGUAGE})(?![\\w-])`, "i");

export interface QuietMarkdownOptions {
  /** Der Text, den `text` ersetzt: eine Abfrage, die darin wörtlich als Abfrage stand (samt Backticks oder Zaun), bleibt eine, und ein `<% … %>` bleibt, wie es war.
   *  Für den Fall, dass ein Modell eine Notiz überarbeitet, deren Abfragen dem Nutzer gehören. Was darin nur als Text oder schon stillgelegt vorkam, zählt nicht. */
  keep?: string;
  /** Was in der Notiz vor und hinter `text` steht, wenn er nur ein Stück davon ersetzt (eine Markierung). Gelesen wird dann alles, eingefügt nur in `text`: ob ein
   *  Backtick öffnet oder schließt, entscheidet, was davor steht. */
  around?: { before: string; after: string };
}

/** Fremder Text, der Markdown bleiben soll: nur seine Abfragen werden Text. Fügt ausschließlich U+2060 ein und nur dort, wo eine Abfrage beginnt;
 *  alles andere bleibt Zeichen für Zeichen gleich. Ein zweites Mal angewendet ändert sich nichts. Auf die fertigen Zeilen anwenden (nach dem Einrücken
 *  und nach `> `). Bilder, HTML und Formeln entschärft das nicht, dafür sind code-kit `safe-markdown` und der Aufrufer da. */
export function quietMarkdown(text: string, opts: QuietMarkdownOptions = {}): string {
  return quietAt(text, opts, true);
}

/** Wie {@link quietMarkdown}, ohne {@link quietMarks}: nur die Abfragen. Für einen Wert, in dem die andere Zeichenfolge anders geschrieben wird (`quietHead`). */
export function quietQueries(text: string): string {
  return quietAt(text, {}, false);
}

function quietAt(text: string, opts: QuietMarkdownOptions, marks: boolean): string {
  const { before, after } = opts.around ?? { before: "", after: "" };
  if (text === "") return text;
  const all = before + text + after;
  const at = new Set<number>();
  if (MAY_MATTER.test(all)) findQueries(all, at);
  const own = opts.keep === undefined ? [...at] : withoutKept(all, at, opts.keep);
  if (marks) own.push(...markStops(all, opts.keep).filter((i) => !at.has(i)));
  const stops = own.filter((i) => i >= before.length && i <= before.length + text.length && all.charAt(i - 1) !== HOLD).map((i) => i - before.length).sort((a, b) => a - b);
  let out = "";
  let last = 0;
  for (const i of stops) {
    out += text.slice(last, i) + HOLD;
    last = i;
  }
  return out + text.slice(last);
}

/** Die Stellen, an denen `quietMarks` das Zeichen einfügt, mit `source` ohne die, die darin wörtlich standen (`quietNewMarks`). */
function markStops(text: string, source: string | undefined): number[] {
  const quiet = source === undefined ? quietMarks(text) : quietNewMarks(text, source);
  const stops: number[] = [];
  // Bis `k` ist `quiet` um die schon gefundenen Zeichen länger. Steht im Text an der Stelle dasselbe Zeichen, war es schon da.
  for (let k = quiet.indexOf(HOLD); k >= 0; k = quiet.indexOf(HOLD, k + 1)) if (text.charAt(k - stops.length) !== HOLD) stops.push(k - stops.length);
  return stops;
}

/** Alle Stellen, vor denen das Zeichen stehen muss. */
function findQueries(text: string, at: Set<number>): void {
  const sure = sureFences(text);
  for (const fence of sure) quietSureFence(text, fence, at);
  const parts: Part[] = [];
  let from = 0;
  for (const fence of [...sure, { start: text.length, end: text.length }]) {
    if (fence.start > from) parts.push(readBackticks(text, from, fence.start));
    from = fence.end;
  }
  const html = codeTags(text, parts);
  for (const part of parts) quietPart(text, part, html, at);
  // Zwischen zwei `$` allein entstünde eine Formel, hinter der das `=` wieder vorn stünde.
  for (const i of [...at]) if (text.charAt(i) === "$" && /(?:\$|&dollar;?|&#0*36;?|&#x0*24;?)$/i.test(text.slice(Math.max(0, i - 16), i))) at.add(i + 1);
}

/** Ohne `=` (auch als Entity) und ohne eine der Sprachen gibt es nichts zu tun. */
const MAY_MATTER = /[=&]|dataview|js-engine/i;

interface Range { start: number; end: number }

/** `at` ohne die Stellen, die in einer Abfrage der Vorlage liegen: ganze Zäune (auch verschachtelte) und ganze Backtick-Spannen, im Wortlaut. */
function withoutKept(text: string, at: ReadonlySet<number>, source: string): number[] {
  const { fences, spans } = activeQueries(source);
  const kept: Range[] = [];
  for (const fence of fences) {
    const re = new RegExp(`^${escapeRegExp(fence).replace(/\n/g, "\\r?\\n")}(?=\\r?$)`, "gm");
    for (const m of text.matchAll(re)) kept.push({ start: m.index, end: m.index + m[0].length });
  }
  if (spans.size > 0) for (const span of spansIn(text).values()) if (spans.has(text.slice(span.start, span.end))) kept.push(span);
  if (kept.length === 0) return [...at];
  kept.sort((a, b) => a.start - b.start);
  let k = 0;
  let end = -1;
  return [...at].sort((a, b) => a - b).filter((i) => {
    for (let range = kept[k]; range !== undefined && range.start < i; range = kept[++k]) end = Math.max(end, range.end);
    return i >= end;
  });
}

/** Die Abfragen, die in `source` wirklich welche sind. */
function activeQueries(source: string): { fences: ReadonlySet<string>; spans: ReadonlySet<string> } {
  const text = source.replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const starts: number[] = [];
  let pos = 0;
  for (const line of lines) { starts.push(pos); pos += line.length + 1; }
  const all = listAllFences(text);
  const hidden = hiddenRanges(text, all.map((f) => ({ start: starts[f.openLine] ?? 0, end: (starts[f.closeLine] ?? 0) + (lines[f.closeLine]?.length ?? 0) })));
  const fences = all.filter((f, k) => f.closed && !hidden.has(k) && (new RegExp(`^(?:${LANGUAGE})$`, "i").test(f.lang) || EXPRESSION_LINE.test(f.body)))
    .map((f) => lines.slice(f.openLine, f.closeLine + 1).join("\n"));
  // Was Kommentar, Formel oder Zaun ist, ist keine Abfrage. Gleich lang ersetzt, damit die Stellen stimmen.
  const prose = text.split("");
  const blankOut = (from: number, to: number): void => { for (let i = from; i < to; i++) if (prose[i] !== "\n") prose[i] = " "; };
  for (const f of all) {
    // Ein offener Zaun in einer Liste kann die Zeilen darunter noch mitnehmen, bis zur nächsten Leerzeile.
    let last = f.closeLine;
    if (!f.closed) while ((lines[last + 1] ?? "").trim() !== "") last++;
    blankOut(starts[f.openLine] ?? 0, (starts[last] ?? 0) + (lines[last]?.length ?? 0));
  }
  for (const m of text.matchAll(/%%[^]*?(?:%%|$)|<!--[^]*?(?:-->|$)|\$\$[^]*?(?:\$\$|$)/g)) blankOut(m.index, m.index + m[0].length);
  let list = false;
  lines.forEach((line, i) => {
    if (/^(?: {4}|\t)/.test(line) && !list && (lines[i - 1] ?? "").trim() === "") blankOut(starts[i] ?? 0, (starts[i] ?? 0) + line.length);
    if (/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/.test(line)) list = true;
    else if (/^\S/.test(line)) list = false;
  });
  const clean = prose.join("");
  const spans = new Set<string>();
  const candidates = spansIn(clean);
  const formulas = clean.includes("$");
  for (const run of readBackticks(clean, 0, clean.length).runs.values()) {
    const range = run.sure ? candidates.get(run.start) : undefined;
    if (range === undefined) continue;
    const span = clean.slice(range.start, range.end);
    if (EXPRESSION_LINE.test(span.slice(run.end - run.start)) && !(formulas && inFormula(clean, run.start))) spans.add(span);
  }
  return { fences: new Set(fences), spans };
}

/** Welche der Zäune (nach ihrer Nummer) in einem Kommentar oder einer Formel liegen. Die können über Zäune hinweg reichen und enden auch darin. */
function hiddenRanges(text: string, fences: readonly Range[]): ReadonlySet<number> {
  const out = new Set<number>();
  const re = /^[ \t>]*(%%|\$\$)[^]*?(?:\1|$(?![^]))|(%%|\$\$)(?:(?!\n[ \t]*\n)[^])*?\2|<!--[^]*?(?:-->|$(?![^]))/gm;
  let k = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    while ((fences[k]?.end ?? Infinity) <= m.index) k++;
    const at = fences[k];
    // Was in einem Zaun beginnt, ist keiner.
    if (at !== undefined && at.start <= m.index) { re.lastIndex = at.end; continue; }
    for (; (fences[k]?.start ?? Infinity) < re.lastIndex; k++) out.add(k);
  }
  return out;
}

/** Kann der Backtick bei `i` in einer Formel stehen (`$…$` im selben Absatz, die vor ihm beginnt)? */
function inFormula(text: string, i: number): boolean {
  const before = text.slice(Math.max(0, i - 2000), i).split(/\n[ \t>]*\n/).pop()?.replace(/(`+)[^`]+\1/g, "x") ?? "";
  const after = text.slice(i, i + 2000).split(/\n[ \t>]*\n/)[0] ?? "";
  return /\$(?=[^ \t$]|$)/.test(before) && /\S\$(?!\d)/.test(after);
}

// ---- Zäune, die in jeder Lesart welche sind -----------------------------------------------------------------------

/** Zäune ganz am Zeilenanfang, mit Schlusszeile, vor denen nichts steht, was sie verschlucken könnte. In ihnen zählt nur, womit sie beginnen; ihr Inhalt bleibt
 *  sonst unberührt. Beim ersten Zweifel hört die Liste auf, der Rest des Textes wird dann wie Fließtext geprüft. */
function sureFences(text: string): Range[] {
  if (/\r(?!\n)/.test(text)) return [];
  const lines = text.split("\n");
  const out: Range[] = [];
  let pos = 0;
  let i = 0;
  const step = (): void => { pos += (lines[i] ?? "").length + 1; i++; };
  if (/^---[ \t]*\r?$/.test(lines[0] ?? "")) {
    let end = 1;
    while (end < lines.length && /^(?:[\w-]+:(?:[ \t].*)?|[ \t]*- .*|[ \t]*)\r?$/.test(lines[end] ?? "")) end++;
    if (!/^---[ \t]*\r?$/.test(lines[end] ?? "")) return [];
    while (i <= end) step();
  }
  let tag = false;
  while (i < lines.length) {
    // Ein ganzer Kommentar in einer Zeile (Seitenmarke) verschluckt nichts.
    const line = (lines[i] ?? "").replace(/\r$/, "").replace(/<!--[^<>-]*(?:-[^<>-]+)*-->/g, "-");
    if (line.trim() === "") { tag = false; step(); continue; }
    const run = /^(`{3,})[^`]*$/.exec(line)?.[1] ?? /^(~{3,})/.exec(line)?.[1];
    if (run !== undefined && !tag) {
      const mark = run.charAt(0);
      const close = new RegExp(`^${mark}{${run.length},}[ \\t]*\\r?$`);
      const maybe = new RegExp(`^[^\\p{L}\\p{N}]*${mark}{${run.length},}`, "u");
      let j = i + 1;
      while (j < lines.length && !maybe.test(lines[j] ?? "")) j++;
      if (j >= lines.length || !close.test(lines[j] ?? "")) return out;
      const start = pos;
      while (i < j) step();
      out.push({ start, end: pos + (lines[j] ?? "").length });
      step();
      continue;
    }
    if (/^\$\$[ \t]*$/.test(line) && !tag) {
      let j = i + 1;
      while (j < lines.length && (lines[j] ?? "").trim() !== "" && !(lines[j] ?? "").includes("$$")) j++;
      if (!/^\$\$[ \t]*\r?$/.test(lines[j] ?? "")) return out;
      while (i <= j) step();
      continue;
    }
    if (line.split("$$").length % 2 === 0 || line.split("%%").length % 2 === 0 || /`{3}|~{3}|<(?:!|\?|pre|script|style|textarea)/i.test(line)) return out;
    // Eine Marke oder ein Verweisziel kann in die nächste Zeile reichen, aber nicht über eine Leerzeile.
    if (/<|\]:|\[[^\]]*$/.test(line)) tag = true;
    step();
  }
  return out;
}

function quietSureFence(text: string, fence: Range, at: Set<number>): void {
  const raw = text.slice(fence.start, fence.end);
  const eol = raw.indexOf("\n");
  const info = new Plain(text, fence.start, fence.start + eol);
  const lang = LANGUAGE_FENCE.exec(info.chars);
  if (lang) at.add(info.raw(info.chars.search(/[^`~ \t]/)));
  quietClasses(info, at);
  const body = raw.slice(eol + 1);
  const m = EXPRESSION_LINE.exec(body);
  if (m) at.add(fence.start + eol + 1 + body.search(/[^\s\0]/));
}

// ---- der übrige Text ----------------------------------------------------------------------------------------------

/** Ein Stück Text mit aufgelösten Entities und Escapes, und zu jedem Zeichen, wo es im Original beginnt. */
class Plain {
  readonly chars: string;
  private readonly at: number[] | null;
  private readonly coded: ReadonlySet<number>;
  constructor(text: string, private readonly from: number, private readonly to: number) {
    const part = text.slice(from, to);
    const re = /&(?:#\d{1,10}|#x[\da-f]{1,8}|[a-z][a-z\d]{1,30});?|\\[!-/:-@[-`{-~]/gi;
    const coded = new Set<number>();
    this.coded = coded;
    if (!/[&\\]/.test(part)) { this.chars = part; this.at = null; return; }
    const at: number[] = [];
    let out = "";
    const plain = (a: number, b: number): void => { for (let i = a; i < b; i++) at.push(from + i); out += part.slice(a, b); };
    let last = 0;
    for (const m of part.matchAll(re)) {
      const char = m[0].startsWith("\\") ? m[0].slice(1) : decodeReference(m[0]);
      if (char === null) continue;
      plain(last, m.index);
      for (let i = 0; i < char.length; i++) { coded.add(at.length); at.push(from + m.index); }
      out += char;
      last = m.index + m[0].length;
    }
    plain(last, part.length);
    this.chars = out;
    this.at = at;
  }
  /** Wo das Zeichen `i` im Original beginnt. */
  raw(i: number): number { return this.at === null ? this.from + i : (this.at[i] ?? this.to); }
  /** Steht in `[a, b)` etwas als Entity oder hinter einem Backslash? */
  written(a: number, b: number): boolean {
    if (this.coded.size === 0) return false;
    for (let i = a; i < b; i++) if (this.coded.has(i)) return true;
    return false;
  }
}

const SPACE_NAMES = /^&(?:nbsp|nonbreakingspace|e[mn]sp(?:1[34])?|thinsp|hairsp|numsp|puncsp|(?:medium|thick|thin|verythin)space);?$/i;
function decodeReference(ref: string): string | null {
  if (SPACE_NAMES.test(ref)) return " ";
  if (/^&diacriticalgrave;$/i.test(ref)) return "`";
  const char = decodeEntities(ref, "html");
  return char === ref ? null : char;
}

/** Zwei Doppelpunkte, auch mit etwas dazwischen, das beim Zeichnen verschwindet. Nur dann kann ein Feld entstehen, dessen Wert ein zweites Mal gezeichnet wird:
 *  dann zählt auch, was beim ersten Zeichnen noch Text ist (Entities, Escapes, Backticks in Code). */
const FIELD = /:(?:\0|%%[^%]{0,1000}%%|<!--[^>]{0,1000}-->)*:/;
/** Ein `<` in einem Linktitel, einem Attribut oder einem Verweisziel: ein Feld, das dort beginnt oder endet, machte daraus eine Marke. */
const MARK_IN_ATTRIBUTE = [
  /\]\([ \t\n]*(?:<[^<>\n]*>|(?:\([^\s()]*\)|[^\s()])*)\s+["'(][^)]{0,2000}?<[a-z!/?]/i,
  /^[ \t>]*\[[^\]\n]{1,1000}\]:\s*\S+\s+["'(].{0,2000}?<[a-z!/?]/im,
  /<[a-z][^<>]{0,2000}=\s*(?:"[^"]{0,2000}?|'[^']{0,2000}?)<[a-z!/?]/i,
  /!\[[^\]]{0,1000}<[a-z!/?]|\[\[[^\]]{0,1000}<[a-z!/?]/i,
];

/** Ein Umbruch oder Seitenvorschub im Sprachnamen (`js&#10;language-dataview`) trennt im HTML zwei Klassen, die zweite zählt wie eine eigene Sprache. */
function quietClasses(plain: Plain, at: Set<number>): void {
  for (const m of plain.chars.matchAll(new RegExp(`(?:[\\f\\r\\n])language-(?=(?:${LANGUAGE})(?![\\w-]))`, "gi"))) at.add(plain.raw(m.index + m[0].length));
}

function quietPart(text: string, part: Part, html: CodeTags, at: Set<number>): void {
  const { start: from, end: to } = part;
  const plain = new Plain(text, from, to);
  const { chars } = plain;
  const expressions = chars.includes("=");
  const field = FIELD.test(chars);
  if (expressions) {
    quietBackticks(text, part.runs, plain, field, at);
    quietLines(plain, field, from > 0, at);
    if (html !== "none") quietCodeTags(text, from, to, plain, html === "open", at);
  }
  // Zäune mit einer der Sprachen aus `LANGUAGE`, auch verschachtelt, und dieselbe Sprache als Klasse an einem Code-Element.
  let headEnd = headFrom(chars, 0);
  for (const m of chars.matchAll(new RegExp(`[\\r\\n]|%%|(\`{3,}|~{3,})[^\\S\\r\\n]*(?=(?:${LANGUAGE})(?![\\w-]))|\`+|~+`, "gi"))) {
    // Jeder andere Lauf wird am Stück überlesen, sonst begänne die Suche an jedem seiner Zeichen neu.
    if (/^[`~]/.test(m[0]) && m[1] === undefined) continue;
    if (m[1] === undefined) { headEnd = headFrom(chars, m.index + m[0].length); continue; }
    // Mitten in der Zeile beginnt ein Zaun nur in einem Wert, der ein zweites Mal gezeichnet wird.
    if ((headEnd < m.index || plain.written(m.index, m.index + m[1].length)) && !field) continue;
    at.add(plain.raw(m.index + m[0].length));
  }
  if (html !== "none") for (const m of chars.matchAll(new RegExp(`language-(?=(?:${LANGUAGE})(?![\\w-]))`, "gi"))) at.add(plain.raw(m.index + m[0].length));
  else quietClasses(plain, at);
  if (!field) return;
  for (const m of chars.matchAll(/!(?=\[)/g)) if (plain.written(m.index, m.index + 2)) at.add(plain.raw(m.index + 1));
  if (chars.includes("<") && chars.split(/\n[ \t>]*\r?\n/).some((block) => MARK_IN_ATTRIBUTE.some((re) => re.test(block)))) for (const m of chars.matchAll(new RegExp(FIELD.source.replace(/:$/, "(?=:)"), "g"))) at.add(plain.raw(m.index + m[0].length));
}

/** Was in Code noch Text ist und beim zweiten Zeichnen (im Wert eines Felds) verschwinden kann: Bilder, Links, Auszeichnung, Formeln. */
const FADES = /!?\[[^\]\n]{0,1000}\]\([^)\n]{0,1000}\)|!?\[\[[^\]\n]{0,1000}\]\]|[*_~]+|==(?=[^\n]{1,1000}?==)|\$[^$\n]{1,1000}\$/y;

/** Fragt: Beginnt ab `i` ein Ausdruck, wenn man überliest, was beim Zeichnen verschwindet? Die Stelle, sonst -1. Die Fragen kommen von links nach rechts. */
function expressionFinder(plain: Plain, field: boolean): (i: number) => number {
  const { chars } = plain;
  const lastPercent = chars.lastIndexOf("%%");
  let commentEnd = 0;
  return (from) => {
    let i = from;
    for (;;) {
      const c = chars.charAt(i);
      if (c === "\n" || c === "\r") {
        const quote = /(?:[ \t]*>)*/y;
        quote.lastIndex = i + 1;
        i = i + 1 + (quote.exec(chars)?.[0].length ?? 0);
      } else if (c !== "" && /[\s\0]/.test(c)) i++;
      else if (c === "%" && i + 2 <= lastPercent && chars.startsWith("%%", i)) i = chars.indexOf("%%", i + 2) + 2;
      else if (c === "<" && chars.startsWith("<!--", i)) {
        if (commentEnd >= 0 && commentEnd < i + 4) commentEnd = chars.indexOf("-->", i + 4);
        if (commentEnd < 0) break;
        i = commentEnd + 3;
      } else if (isExpression(plain, i)) return i;
      else if (field && /[![*_~=$]/.test(c)) {
        FADES.lastIndex = i;
        const end = FADES.test(chars) ? FADES.lastIndex : i;
        if (end === i) break;
        i = end;
      } else if (c === "<" && chars.charAt(i + 1) === "/" && /^<\/[^<>]{0,1000}>/.test(chars.slice(i, i + 1003))) i = chars.indexOf(">", i) + 1;
      else break;
    }
    return isExpression(plain, i) ? i : -1;
  };
}

/** Beginnt bei `i` ein Ausdruck? Wie {@link EXPRESSION}; ein zweites `=`, das als Entity oder hinter einem Backslash steht, ist in Code keines. */
function isExpression(plain: Plain, i: number): boolean {
  const { chars } = plain;
  let k = i;
  if (chars.charAt(k) === "$") { k++; while (chars.charAt(k) === "\0") k++; }
  if (chars.charAt(k) !== "=") return false;
  k++;
  while (chars.charAt(k) === "\0") k++;
  return chars.charAt(k) !== HOLD && (chars.charAt(k) !== "=" || plain.written(k, k + 1));
}

function quietBackticks(text: string, runs: ReadonlyMap<number, Run>, plain: Plain, field: boolean, at: Set<number>): void {
  const { chars } = plain;
  const expressionAt = expressionFinder(plain, field);
  /** Beginnt in dieser Zeile vor dem Backtick ein Feld? Im Editor liest es jemand aus der rohen Zeile, ob es in Code steht oder nicht. */
  let line = 0, seen = 0, opened = false, inField = false;
  const fieldBefore = (k: number): boolean => {
    for (; seen < k; seen++) {
      const c = chars.charAt(seen);
      if (c === "\n" || c === "\r") { line = seen + 1; opened = inField = false; }
      else if (c === "[" || c === "(") opened = true;
      else if (c === ":" && opened && seen > line && chars.charAt(seen - 1) === ":") inField = true;
    }
    return inField;
  };
  for (let k = chars.indexOf("`"); k >= 0; k = chars.indexOf("`", k + 1)) {
    if (chars.charAt(k + 1) === "`") continue;
    const e = expressionAt(k + 1);
    if (e < 0) continue;
    if (!plain.written(k, k + 1)) {
      if (namesFence(text, plain.raw(k))) continue;
      const run = runs.get(plain.raw(k));
      if ((run?.role === "closes" && !(field && fieldBefore(k))) || (run?.role === "inside" && !field)) continue;
      if (run && isEmpty(text, run)) continue;
    } else if (!field) continue;
    // In derselben Zeile gleich hinter dem Backtick, nicht erst vor dem Ausdruck: ein `$` mit Leerraum davor schließt keine Formel und soll es auch jetzt nicht.
    at.add(plain.raw(/[\r\n]/.test(chars.slice(k + 1, e)) ? e : k + 1));
  }
}

/** Gehört, was hinter dem Backtick an der Stelle `k` steht, zur Kopfzeile eines Zauns? Dann ist es der Name einer Sprache. */
function namesFence(text: string, k: number): boolean {
  let start = k;
  while (text.charAt(start - 1) === "`") start--;
  if (k - start < 2 || !/(?:^|[\r\n]) {0,3}$/.test(text.slice(Math.max(0, start - 4), start))) return false;
  return !/^[^\r\n]*`/.test(text.slice(k + 1, k + 1 + 2000));
}

/** Zu jedem Lauf aus Backticks (Schlüssel: sein Anfang) die Spanne bis zum nächsten gleich langen, samt Backticks. Sehr lange zählen nicht. */
function spansIn(text: string): Map<number, Range> {
  const out = new Map<number, Range>();
  const open = new Map<number, number>();
  for (const m of text.matchAll(/`+/g)) {
    const n = m[0].length, start = open.get(n);
    if (start !== undefined && m.index - start < 10_000) out.set(start, { start, end: m.index + n });
    open.set(n, m.index);
  }
  return out;
}

/** Steht in der Spanne nur das `=` selbst (wer über den Operator schreibt)? Dann gibt es nichts auszuführen. */
function isEmpty(text: string, run: Run): boolean {
  const m = /[ \t]*\$?=[ \t]*(`+)/y;
  m.lastIndex = run.end;
  return m.exec(text)?.[1]?.length === run.end - run.start;
}

/** `sure`: öffnet in jeder Lesart und schließt in derselben Zeile. */
interface Run extends Range { role: "opens" | "closes" | "inside"; sure: boolean }

/** Ein Stück Fließtext zwischen sicheren Zäunen. `codeTags`: Stellen von `<code`, die nicht sicher in Backticks stehen. */
interface Part extends Range { runs: ReadonlyMap<number, Run>; codeTags: readonly number[] }

/** Welche Backticks sicher schließen. Mitgeführt werden alle Zustände, in denen der Leser sein könnte: 0 ist außerhalb, n ist in einer Spanne aus n Backticks. Wo ein
 *  neuer Block beginnen kann (Zeile, Tabellenzelle) oder etwas endet, das Backticks verschluckt (Link, Marke, Formel, Kommentar), kommt 0 dazu. Ein Lauf schließt nur
 *  dann sicher, wenn 0 nicht dabei ist. Findet ein Lauf in seiner Zeile keinen gleich langen, kann er Text sein oder mit weniger Backticks öffnen (so liest es
 *  Obsidian). Schlüssel ist die Stelle des letzten Backticks. */
function readBackticks(text: string, from: number, to: number): Part {
  const out = new Map<number, Run>();
  const codeTags: number[] = [];
  const part = text.slice(from, to);
  const table = /^(?=[^\n]*-)(?=[^\n]*\|)[ \t>|:+*\d.)-]+\r?$/m.test(part);
  const re = /\n(?:[ \t>]*\r?\n)*|\r|(\\*)(`+)|\\+|<(?=[a-z!/?])|\*+|_+|~~|==|>|\]\(|\[|\]|\)|\$+|%%|\||:\/\/|www\./gi;
  const closesInLine = sameLine(part, table);
  let states = new Set([0]);
  /** Zu viele Möglichkeiten: bis zur nächsten Leerzeile ist nichts mehr sicher. */
  let lost = false;
  let link = false, tag = false, math = false, list = false;
  /** Beginnt eine Zeile des Absatzes mit einer Marke, ist er vielleicht ein HTML-Block: Backticks sind dann Text. */
  const block = /[ \t>]*(?:(?:[-*+]|\d{1,9}[.)]|\[[^\]\n]{0,1000}\][-+:]?)[ \t]*)*<[a-z!/?]/iy;
  const startsBlock = (i: number): boolean => { block.lastIndex = i; return block.test(part); };
  let html = startsBlock(0);
  /** Offene eckige Klammern und offene Auszeichnung (Zeichen und wie es begann; `""`, wenn mehrere offen sind). */
  let brackets = 0;
  const style = new Map<string, string>();
  const restart = (): void => { states = new Set([0]); lost = link = tag = math = false; brackets = 0; style.clear(); };
  let urlEnd = -1;
  /** Bis hierher steht in der laufenden Adresse kein Backtick. */
  let urlClean = 0;
  const outside = (): void => { states.add(0); };
  const simple = (pattern: RegExp, i: number): boolean => { pattern.lastIndex = i; return pattern.test(part); };
  for (let m = re.exec(part); m !== null; m = re.exec(part)) {
    const token = m[0];
    const i = m.index;
    if (urlEnd >= 0 && i >= urlEnd) { outside(); urlEnd = -1; }
    const ticks = m[2];
    if (ticks !== undefined) {
      const start = i + (m[1] ?? "").length;
      const escaped = (m[1] ?? "").length % 2 === 1;
      const opening = ticks.length - (escaped ? 1 : 0);
      const role = states.has(0) && opening > 0 ? "opens" : states.has(0) || !states.has(ticks.length) ? "inside" : "closes";
      out.set(from + start + ticks.length - 1, { start: from + start + (escaped && states.has(0) ? 1 : 0), end: from + start + ticks.length, role, sure: !html && urlEnd < 0 && role === "opens" && states.size === 1 && closesInLine(start + ticks.length, ticks.length) });
      const next = new Set<number>();
      for (const s of states) if (s !== 0) next.add(s === ticks.length ? 0 : s);
      if (states.has(0)) {
        next.add(opening);
        if (!closesInLine(start + ticks.length, opening)) for (let n = 0; n < Math.min(opening, MOST_STATES + 1); n++) next.add(n);
      }
      if (next.size > MOST_STATES) lost = true;
      states = lost ? new Set([0]) : next;
      continue;
    }
    if (token.startsWith("\n") || token === "\r") {
      // Eine Leerzeile beendet den Absatz und alles, was in ihm offen ist.
      if (token.length > 1) { restart(); html = false; } else outside();
      if (startsItem(part, i + token.length, list)) { restart(); list = true; } else if (token.length > 1) list = false;
      html ||= startsBlock(i + token.length);
    } else if (token === "%%" || (token === "$" ? math : token.startsWith("$$"))) outside();
    else if (token === "|") { if (table) outside(); }
    else if (token === ")") { if (link) outside(); }
    else if (token === "]" || token === "](") {
      if (brackets > 0 && states.size === 1 && states.has(0) && part.charAt(i - 1) !== "\\" && token === "]") brackets--;
      else if (brackets > 0) outside();
    }
    else if (token === ">") { if (tag || /--|\?|\]\]|<\/(?:pre|script|style|textarea)\s*$/i.test(part.slice(Math.max(0, i - 14), i))) outside(); }
    else if (/^[*_~=]/.test(token) && style.has(token.charAt(0))) {
      if (states.size === 1 && states.has(0) && style.get(token.charAt(0)) === token && /^(?:\s|$)/.test(part.slice(i + token.length, i + token.length + 1))) style.delete(token.charAt(0));
      // Ein einzelner `_` mitten im Wort (`a_b`) schließt nichts.
      else if (token !== "_" || !/^[\p{L}\p{N}]/u.test(part.slice(i + 1, i + 3))) outside();
    }
    // Eine Klammer oder Auszeichnung, die mitten in der Spanne endet, löst die Spanne auf.
    if (token === "<" && (html || states.has(0) || brackets > 0 || style.size > 0) && /^<(?:code|pre)(?![\w-])/i.test(part.slice(i, i + 6))) codeTags.push(from + i);
    if (!states.has(0)) continue;
    if (token === "](") { if (!simple(/\]\([^\s()`<>"'\\]*\)/y, i)) link = true; }
    else if (token === "[") { if (!simple(/\[[^[\]`\n]*\]/y, i)) brackets++; }
    else if (token === "<") { if (!simple(/<[a-z!/?][^<>`"'\n]*>/iy, i)) tag = true; }
    else if (token.startsWith("$")) math = true;
    // Von `**` vor einem Leerraum kann noch das erste Zeichen allein öffnen.
    else if (/^(?:\*\*|__)/.test(token) && !/^\S/.test(part.slice(i + token.length, i + token.length + 1))) style.set(token.charAt(0), "");
    else if (/^[*_~=]/.test(token) && /^\S/.test(part.slice(i + token.length, i + token.length + 1))) {
      const pair = /(?=(\*+|_+|~~|==))\1[^`\n*_~=<]+\1/y;
      pair.lastIndex = i;
      if (pair.test(part)) re.lastIndex = pair.lastIndex;
      else style.set(token.charAt(0), style.has(token.charAt(0)) ? "" : token);
    }
    else if (urlEnd < 0 && i >= urlClean && (token === "://" || token.toLowerCase() === "www.")) {
      const word = /[^\s`<]*(`[^\s<]*)?/y;
      word.lastIndex = i;
      const url = word.exec(part);
      const end = i + (url?.[0].length ?? 0);
      if (url?.[1] === undefined) urlClean = end; else urlEnd = end;
    }
  }
  return { start: from, end: to, runs: out, codeTags };
}

const MOST_STATES = 16;

/** Beginnt bei `start` sicher ein neuer Listenpunkt? Bis dahin ist alles Offene zu Ende. Eine Nummer außer 1 setzt eine Liste nur fort. */
function startsItem(part: string, start: number, list: boolean): boolean {
  const m = /^ {0,3}(?:[-*+]|(\d{1,9})[.)])[ \t]+\S/.exec(part.slice(start, start + 40));
  return m !== null && (m[1] === undefined || m[1] === "1" || list);
}

/** Fragt: Steht ab `i` in derselben Zeile (bei Tabellen: in derselben Zelle) noch ein Lauf aus genau `n` Backticks? */
function sameLine(part: string, table: boolean): (i: number, n: number) => boolean {
  /** Je Zeile: ihr Ende und zu jeder Länge der letzte Lauf. */
  const lines: { end: number; last: Map<number, number> }[] = [];
  let last = new Map<number, number>();
  for (const m of part.matchAll(table ? /`+|[\r\n|]|$/g : /`+|[\r\n]|$/g)) {
    if (m[0].startsWith("`")) { last.set(m[0].length, m.index); continue; }
    lines.push({ end: m.index, last });
    last = new Map();
  }
  let line = 0;
  return (i, n) => {
    while (line < lines.length - 1 && (lines[line]?.end ?? 0) < i) line++;
    return (lines[line]?.last.get(n) ?? -1) >= i;
  };
}

/** Marken und Leerraum am Anfang einer Zeile (Zitat, Liste, Kästchen, Callout, Fußnote), wie code-kit `safe-markdown` sie liest. */
const HEAD = /(?:[^\S\r\n]|[\0>]|(?:[-+*]|\d{1,9}[.)]|\[[^\r\n]\]|\[![^\]\r\n]{0,1000}\][-+]?)(?=[\s\0])|\[\^[^\]\r\n]{0,1000}\]:)*/y;
function headFrom(chars: string, start: number): number {
  HEAD.lastIndex = start;
  return start + (HEAD.exec(chars)?.[0].length ?? 0);
}
/** Sicher Fließtext: hinter Zitat- und Listenmarken steht ein Buchstabe, eine Zahl oder ein Zeichen, das keinen Block beginnt. Die nächste Zeile setzt ihn dann
 *  fort, auch wenn sie eingerückt ist. */
const PROSE_LINE = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]{1,4}(?:\[[ xX]\][ \t])?)*(?!\d{1,9}[.)][ \t])(?:[\p{L}\p{N}"'(„“‚‘»«€]|\\[a-z]|\u2060?=+[ \t]*[^\s=])/iu;

function quietLines(plain: Plain, field: boolean, afterFence: boolean, at: Set<number>): void {
  const { chars } = plain;
  /** Letzte Zeile mit Inhalt und letzte Zeile überhaupt. */
  let content = "";
  let previous = "";
  /** Die vorige Zeile, wie sie dasteht: ein Umbruch als Entity gehört dazu. */
  let row = "";
  /** Im laufenden Absatz stand schon ein Lauf aus drei: im Editor kann jede Zeile darunter Code sein. */
  let run = false;
  /** Zitattiefe des laufenden Absatzes; `null` nach einer Leerzeile, `NaN` bei wechselnder Tiefe (dann setzt keine Zeile sicher fort). */
  let level: number | null = null;
  const expressionAt = expressionFinder(plain, field);
  // Der Wert eines Felds wird für sich gezeichnet: hinter `::` und hinter dem Anführungszeichen eines Texts beginnt er wie eine Zeile.
  const starts = field ? /\r\n?|[\n:"]|%%/g : /\r\n?|\n|%%/g;
  /** War die vorige Zeile vielleicht eingerückter Code? Dann ist es diese auch, und der Editor führt jede für sich. */
  let coded = false;
  const continuesRow = (head: string): boolean => !/[-+*\d[]/.test(head) && PROSE_LINE.test(row) && !/[|<]|%%|\$\$|`{3}|~{3}/.test(row) && depth(head) === level;
  const isGap = (head: string): boolean => /[^\S\r\n]{4}|\t/.test(head.replace(/\0/g, ""));
  const check = (start: number, line: boolean): void => {
    const headEnd = headFrom(chars, start);
    // Hinter einem `%%` am Anfang der Zeile zählt ihr Einzug.
    const head = chars.slice(!line && /^\s*%%$/.test(chars.slice(lineStart, Math.min(start, lineStart + 200))) ? lineStart : start, headEnd);
    const e = field ? expressionAt(headEnd) : isExpression(plain, headEnd) ? headEnd : -1;
    if (e < 0) return;
    if (plain.written(Math.max(0, start - 1), e) && !field) return;
    const fence = /`{3}|~{3}/.test(content);
    const gap = isGap(head);
    const continues = !coded && continuesRow(head);
    // Im Wert eines Felds kann jede Zeile hinter einem Backtick davor die erste des Codes sein.
    if (fence || run || (field && line) || (gap && !continues) || /^[\s\0>]*---\s*$/.test(content)) at.add(plain.raw(e));
  };
  let lineStart = 0;
  if (!afterFence) check(0, true);
  let rowStart = 0;
  for (let m = starts.exec(chars); m !== null; m = starts.exec(chars)) {
    if (/[\r\n]/.test(m[0])) {
      previous = chars.slice(lineStart, m.index);
      const head = chars.slice(lineStart, headFrom(chars, lineStart));
      coded = previous.trim() !== "" && isGap(head) && (coded || !continuesRow(head));
      // Ein Umbruch, der als Entity dasteht, beginnt erst beim zweiten Zeichnen eine Zeile: der Zaun davor gilt bis dahin weiter.
      row = chars.slice(rowStart, m.index);
      if (/[^\s\0>]/.test(previous)) content = row;
      run = previous.trim() !== "" && (run || /`{3}|~{3}/.test(previous));
      level = previous.trim() === "" ? null : level === null || level === depth(previous) ? depth(previous) : NaN;
      lineStart = m.index + m[0].length;
      if (!plain.written(m.index, lineStart)) rowStart = lineStart;
    }
    check(m.index + m[0].length, /[\r\n]/.test(m[0]));
  }
}

const depth = (line: string): number => (/^[ \t>]*/.exec(line)?.[0].match(/>/g) ?? []).length;

// ---- Code als HTML ------------------------------------------------------------------------------------------------

/** Ein Code-Element ohne Verschachtelung in einer Zeile: sein Inhalt ist genau das, was dasteht. */
const SIMPLE_CODE = /<code(?:\s+[a-z-]+(?:="[^"<>`]*")?)*\s*>([^<`\r\n$%[\]\\]*)<\/code>/gi;

type CodeTags = "none" | "simple" | "open";
/** Code-Elemente im Text: keine, nur einfache ({@link SIMPLE_CODE}) oder auch andere. Ein offenes Element reicht über Absätze hinweg, bis in die Fußnoten. */
function codeTags(text: string, parts: readonly Part[]): CodeTags {
  const found = parts.flatMap((part) => part.codeTags);
  if (found.length === 0) return "none";
  const simple = new Set([...text.matchAll(SIMPLE_CODE)].map((m) => m.index));
  return found.every((i) => simple.has(i)) ? "simple" : "open";
}

function quietCodeTags(text: string, from: number, to: number, plain: Plain, open: boolean, at: Set<number>): void {
  const { chars } = plain;
  for (const m of text.slice(from, to).matchAll(SIMPLE_CODE)) {
    const end = from + m.index + m[0].length - "</code>".length;
    const inner = new Plain(text, end - (m[1] ?? "").length, end);
    const lead = /^[^\p{L}\p{N}=$\u2060]*/u.exec(inner.chars)?.[0].length ?? 0;
    if (isExpression(inner, lead)) at.add(inner.raw(lead));
  }
  if (!open) return;
  /** Wo in dieser Zeile die Zeichen enden, die einen Block beginnen (Liste, Überschrift, Zitat). */
  const marks = /[\s\0>\-+*#\d.)[\]]*/y;
  const marksFrom = (start: number): number => { marks.lastIndex = headFrom(chars, start); return marks.lastIndex + (marks.exec(chars)?.[0].length ?? 0); };
  let marksEnd = marksFrom(0);
  for (const { 0: found, index: e } of chars.matchAll(/[\r\n=]|%%/g)) {
    if (found !== "=") { marksEnd = marksFrom(e + found.length); continue; }
    // Von zwei `=` nebeneinander beginnt keines einen Ausdruck, bei dreien kann `==` eine Markierung schließen.
    if (chars.charAt(e - 1) === "=") { if (chars.charAt(e - 2) === "=" && isExpression(plain, e)) at.add(plain.raw(e)); continue; }
    let s = e;
    while (s > 0 && chars.charAt(s - 1) === "\0") s--;
    s = chars.charAt(s - 1) === "$" ? s - 1 : e;
    if (!isExpression(plain, s)) continue;
    let p = s - 1;
    while (p >= 0 && /[^\S\r\n]|\0/.test(chars.charAt(p))) p--;
    const before = chars.charAt(p);
    // Davor steht etwas, das beim Zeichnen verschwindet, oder die Zeile beginnt hier: dann kann der Codetext mit dem Ausdruck beginnen.
    if (p < 0 || s <= marksEnd || /[\r\n*_~=[\])`%$|]/.test(before) || (before === ">" && !plain.written(p, p + 1))) {
      at.add(plain.raw(s));
      // `$=…$` kann eine Formel sein, deren Inhalt mit dem `=` beginnt.
      at.add(plain.raw(e));
    }
  }
}

// ---- `<%` ----------------------------------------------------------------------------------------------------------

const MARK = "<%";

/** So viele Zeichen werden mindestens verglichen, bei langem Text das Vierfache seiner Länge. Danach gilt keine Stelle mehr als eigene: Teilen sich viele Marken ein Ende, wüchse die Arbeit sonst mit dem Quadrat der Länge. */
const MIN_BUDGET = 1_000_000;

/** Die Stellen, an denen `quietMarks` das Zeichen einsetzt, je mit ihrem Wortlaut: bis zum nächsten `%>`, ohne Ende bis zum Schluss. Was erst beim Zeichnen entsteht, endet auch an `%&gt;`. */
function markedParts(text: string): { at: number; wording: string }[] {
  const quiet = quietMarks(text);
  if (quiet === text) return [];
  const ends = (re: RegExp): number[] => [...text.matchAll(re)].map((m) => m.index);
  const raw = ends(/%>/g), drawn = ends(/%(?:>|&gt;?|&#0*62;?|&#x0*3e;?)/gi);
  const next = (list: number[], from: { i: number }, at: number): number => { while (from.i < list.length && (list[from.i] ?? 0) <= at) from.i++; return list[from.i] ?? text.length; };
  let budget = Math.max(MIN_BUDGET, 4 * text.length);
  const r = { i: 0 }, d = { i: 0 }, out: { at: number; wording: string }[] = [];
  for (let at = 0, added = 0; at < text.length; at++) {
    if (quiet[at + added] === text[at]) continue;
    added++;
    const open = text.startsWith(MARK, at - 1);
    const end = open ? next(raw, r, at) : next(drawn, d, at);
    budget -= end - at;
    out.push({ at, wording: budget < 0 ? "" : `${open ? "<" : "&"}${text.slice(at, end + 2).replaceAll("\r\n", "\n")}` });
  }
  return out;
}

/** Wie {@link quietMarks} für einen Text, der `before` ersetzt: Eine Stelle, die im ganzen Wortlaut schon in `before` steht, gehört dem Nutzer und bleibt. CRLF und LF gelten als gleich. `quietNewMarks(x, x)` ist `x`, solange das Budget (`MIN_BUDGET`) reicht. */
export function quietNewMarks(text: string, before: string): string {
  const own = new Set(markedParts(before).map((p) => p.wording));
  own.delete("");
  let out = "", from = 0;
  for (const { at, wording } of markedParts(text)) {
    if (own.has(wording)) continue;
    out += `${text.slice(from, at)}\u2060`;
    from = at;
  }
  return out + text.slice(from);
}
