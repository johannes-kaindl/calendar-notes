// vendored from obsidian-kit@0.173.0, src/pure/quiet-places.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Welche Abfragen und Befehle in einer geänderten Notiz weiter der Person gehören: Es zählt der Ort, nicht der Wortlaut. Kern von `quiet-note` und `quiet-hits`.
 *
 *  `quietMarkdown` mit `keep` erkennt Eigenes am Wortlaut und nur, wo sicher ist, dass es eine Abfrage war. Hinter HTML, zwischen zwei `$` oder in einer Tabelle ist es das nicht, und die Person verlöre ihre Abfrage, sobald
 *  jemand anderes nur eine Zeile anhängt. Hier bleibt eine Stelle deshalb auch dann, wenn sie von ihrem alten Ort kommt. Rein, eingefügt wird nur U+2060, ein zweiter Durchgang ändert nichts. */
import { listAllFences } from "../code-kit/fences";
import { keptLines } from "../code-kit/kept-lines";
import { diffWords } from "../code-kit/word-diff";
import { quietMarkdown, quietMarks } from "./quiet-code";

/** Was in der Notiz vor und hinter einem Stück steht. */
export interface Around { before: string; after: string }

/** Ein geändertes Stück im neuen Text und um wie viel es länger ist als das alte. */
export interface Piece { from: number; to: number; grown: number }

/** Das Stück ohne das, was vorn und hinten gleich blieb: Trifft eine Regel eine ganze Vorlagenstelle, um darin ein Wort zu ändern, ist nur das Wort neu. */
export function pieceOf(from: number, was: string, now: string): Piece {
  const most = Math.min(was.length, now.length);
  let a = 0, b = 0;
  while (a < most && was[a] === now[a]) a++;
  while (b < most - a && was[was.length - 1 - b] === now[now.length - 1 - b]) b++;
  return { from: from + a, to: from + now.length - b, grown: now.length - was.length };
}

/** Die geänderten Stücke von `was` zu `now`: erst die Zeilen, die sicher dieselben sind, dazwischen Wort für Wort. */
export function piecesOf(was: string, now: string): Piece[] {
  const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const old = linesOf(was), next = linesOf(now), to = keptLines(old, next);
  const pieces: Piece[] = [];
  const gap = (oldText: string, newText: string, at: number): void => {
    if (oldText === newText) return;
    for (const c of diffWords(oldText, newText).changes) pieces.push(pieceOf(at + c.newStart, oldText.slice(c.oldStart, c.oldEnd), newText.slice(c.newStart, c.newEnd)));
  };
  let j = 0, wasFrom = 0, wasAt = 0, nowFrom = 0, nowAt = 0;
  old.forEach((line, i) => {
    const kept = to[i] ?? -1;
    if (kept >= j) {
      for (; j < kept; j++) nowAt += (next[j] ?? "").length;
      gap(was.slice(wasFrom, wasAt), now.slice(nowFrom, nowAt), nowFrom);
      j = kept + 1;
      wasFrom = wasAt + line.length;
      nowAt += line.length;
      nowFrom = nowAt;
    }
    wasAt += line.length;
  });
  gap(was.slice(wasFrom), now.slice(nowFrom), nowFrom);
  return pieces;
}

/** Die Stellen in `text`, vor denen `quiet` das unsichtbare Zeichen trägt, auch ganz am Ende: Der Text dahinter kann dort weitergehen. */
function stops(text: string, quiet: string): number[] {
  const out: number[] = [];
  if (quiet !== text) for (let at = 0; at <= text.length; at++) if (quiet[at + out.length] !== text[at]) out.push(at);
  return out;
}

/** Der Schluss einer Stelle: von wo bis wo er steht. `null`: Sie hat keinen und reicht bis zum Ende des Textes. `block`: Sie liegt in einem Codeblock, der auch ohne Schluss einer ist. */
type Close = { from: number; to: number; block?: true } | null;

/** Das Ende eines Befehls, auch in einer anderen Schreibweise. Schließen kann nur `%>` selbst; ein fremdes wird in jeder zu Text. */
const COMMAND_END = /%(?:>|&gt;?|&#0*62;?|&#x0*3e;?)/gi;

/** Wie viele Einträge vor dem ersten stehen, für den `past` gilt (die Einträge sind danach geordnet). */
function countBefore<T>(items: readonly T[], past: (item: T) => boolean): number {
  let low = 0, high = items.length;
  while (low < high) { const mid = (low + high) >> 1, item = items[mid]; if (item === undefined || past(item)) high = mid; else low = mid + 1; }
  return low;
}

/** Eine Zeile eingerückter Code, auch im Zitat. In einer Liste ist weniger Einzug nötig, als hier gilt, nie mehr. */
const INDENTED = /(?:[ \t]*>)*(?: {4}| {0,3}\t)[ \t]*\S/y;
/** Was vor einem Codeblock in derselben Zeile stehen kann: Einzug, Zitat, Listenpunkt. */
const CONTAINER = /[ \t>*+\-\d.)]*/y;

/** Die Absatzenden und wie weit ein eingerückter Codeblock reicht, der dort noch offen ist: Er läuft über Leerzeilen weiter, solange dahinter wieder eingerückter Text steht. */
function paragraphEnds(text: string, textEnd: number): { at: number; code: number }[] {
  const ends = [...text.matchAll(/\n[ \t\r>]*(?=\n)/g)].map((m) => ({ at: m.index, code: m.index, next: m.index + m[0].length + 1 }));
  for (let i = ends.length - 1; i >= 0; i--) {
    const end = ends[i], later = ends[i + 1];
    if (end === undefined) continue;
    INDENTED.lastIndex = end.next;
    if (later?.at === end.next - 1) end.code = later.code > later.at ? later.code : end.at;
    else if (INDENTED.test(text)) end.code = later?.code ?? textEnd;
  }
  return ends;
}

/** Findet zu einer Stelle ihren Schluss. Im Zweifel liegt er zu weit hinten, nie zu weit vorn. */
function closeFinder(text: string): (stop: number) => Close {
  const commands = new Set(stops(text, quietMarks(text)));
  const ends = [...text.matchAll(/%>/g)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  const starts = [0];
  for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", nl + 1)) starts.push(nl + 1);
  const lineEnd = (line: number): number => (starts[line + 1] ?? text.length + 1) - 1;
  const fences = listAllFences(text).map((f) => ({ from: starts[f.openLine] ?? 0, close: f.closed ? { from: starts[f.closeLine] ?? 0, to: lineEnd(f.closeLine), block: true as const } : null, to: f.closed ? lineEnd(f.closeLine) : text.length }));
  const runs = [...text.matchAll(/`+/g)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  /** Zu jedem Lauf der nächste gleich lange. */
  const partner = new Array<number>(runs.length).fill(-1), last = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) { const run = runs[i]; if (run === undefined) continue; partner[i] = last.get(run.to - run.from) ?? -1; last.set(run.to - run.from, i); }
  const textEnd = text.trimEnd().length, paragraphs = paragraphEnds(text, textEnd);
  const tags = [...text.matchAll(/<(\/?)code\b/gi)].map((m) => ({ from: m.index, to: m.index + m[0].length + 1, shuts: m[1] === "/" }));
  /** Je Zeile, wie weit das reicht, was vor einem Codeblock stehen kann, und ob darin sein Einzug steckt. */
  const containers = new Map<number, { to: number; deep: boolean }>();
  const indented = (stop: number): boolean => {
    const line = countBefore(starts, (at) => at > stop) - 1, from = starts[line] ?? 0;
    let container = containers.get(line);
    if (container === undefined) {
      CONTAINER.lastIndex = from;
      const head = CONTAINER.exec(text)?.[0] ?? "";
      containers.set(line, container = { to: from + head.length, deep: / {4}|\t/.test(head) });
    }
    return container.deep && stop <= container.to;
  };
  /** Steht direkt davor ein Backtick (dazwischen nur Leerraum oder ein Zitat)? Dann endet die Stelle mit dem nächsten gleich langen Lauf. */
  const inBackticks = (stop: number): boolean => { let at = stop - 1; if (text[at] === "$") at--; while (at >= 0 && /[\s\0>]/.test(text[at] ?? "")) at--; return text[at] === "`"; };
  return (stop) => {
    // Das `%`, vor dem das Zeichen stünde, ist nicht selbst der Schluss (`<%>`).
    if (commands.has(stop)) return ends[countBefore(ends, (end) => end.from > stop)] ?? null;
    const fence = fences[countBefore(fences, (f) => f.to >= stop)];
    if (fence !== undefined && fence.from <= stop) return fence.close;
    const p = countBefore(paragraphs, (end) => end.at >= stop), r = countBefore(runs, (run) => run.to > stop) - 1;
    const open = runs[r], paired = open !== undefined && open.from >= (paragraphs[p - 1]?.at ?? 0), pair = paired ? runs[partner[r] ?? -1] : undefined;
    if (paired && (pair === undefined || inBackticks(stop))) return pair ?? null;
    // HTML, eingerückter Code oder eine Zeile, die mit `=` beginnt: mindestens der ganze Absatz.
    const tag = countBefore(tags, (t) => t.from >= stop) - 1, last = paragraphs[p];
    let end = Math.max(pair?.to ?? 0, last === undefined ? textEnd : indented(stop) ? last.code : last.at);
    if (tags[tag]?.shuts === false) {
      // Ein offenes `<code>` reicht über Absätze hinweg bis zu seinem Ende. Steckt darin noch eines, bis zum Ende des Textes.
      const shut = tags[tag + 1];
      if (shut?.shuts !== true) return null;
      end = Math.max(end, shut.to);
    }
    return { from: end, to: end };
  };
}

/** `text` mit dem unsichtbaren Zeichen vor jeder der Stellen. */
function marked(text: string, at: readonly number[]): string {
  let out = "", from = 0;
  for (const stop of [...new Set(at)].sort((a, b) => a - b)) { out += `${text.slice(from, stop)}\u2060`; from = stop; }
  return out + text.slice(from);
}

export interface QuietPlacedOptions {
  /** Was in der Notiz vor und hinter dem Text steht; `was` und `now` sind dann nur das Stück dazwischen. */
  around?: Around;
  /** Was im Wortlaut eigen ist (`keep` von `quietMarkdown`). Vorgabe: `was`. */
  keep?: string;
}

/** Die neue Fassung `now` einer Notiz `was`, in der auch fremder Text steht: Nur der bekommt das unsichtbare Zeichen.
 *
 *  `origin(from, to)`: wo dieser Abschnitt von `now` in `was` stand, `null`, wenn etwas daran fremd ist oder er nicht am Stück von dort kommt. Eigen ist eine Abfrage oder ein Befehl, wenn die Stelle in `was` schon aktiv
 *  war und von ihrem Anfang bis zu ihrem Schluss von dort kommt. Ohne Schluss reicht sie bis zum Ende des Textes: Steht dahinter jetzt etwas Fremdes, liefe es mit, und sie wird Text.
 *  Wer die Stücke selbst zusammensetzt, kennt ihre Herkunft; aus einem Vergleich macht sie {@link originOf}. */
export function quietPlaced(now: string, was: string, origin: (from: number, to: number) => number | null, opts: QuietPlacedOptions = {}): string {
  const { around = { before: "", after: "" }, keep = was } = opts, lead = around.before.length;
  const found = stops(now, quietMarkdown(now, { keep, around }));
  if (found.length === 0) return closing(now, [], around, origin);
  const active = new Set(stops(was, quietMarkdown(was, { around })));
  const nowClose = closeFinder(around.before + now + around.after), wasClose = closeFinder(around.before + was + around.after);
  const own = (stop: number): boolean => {
    const a = nowClose(lead + stop), end = a === null ? now.length + around.after.length : a.to - lead;
    // Das Zeichen davor gehört dazu: Ein fremdes `<` vor einem eigenen `%` macht erst den Befehl.
    const start = Math.max(0, stop - 1), from = origin(start, Math.min(end, now.length));
    if (from === null) return false;
    const before = from + stop - start, b = wasClose(lead + before);
    if (!active.has(before) || (a === null) !== (b === null)) return false;
    // Auch der Schluss kommt von dort, wo er vorher stand. Hinter dem Ende des Stücks ist der Text der Notiz derselbe.
    const wasEnd = b === null ? was.length + around.after.length : b.to - lead, last = Math.min(end, now.length);
    return origin(last - 1, last) === Math.min(wasEnd, was.length) - 1 && end - last === Math.max(0, wasEnd - was.length);
  };
  return closing(now, found.filter((stop) => !own(stop)), around, origin);
}

/** Der Befehl, der am Ende von `before` noch offen ist, samt allem dahinter. Leer: keiner. */
export function openCommand(before: string): string {
  const open = before.lastIndexOf("<%");
  return open < 0 || before.includes("%>", open + 2) ? "" : before.slice(open);
}

/** `now` mit dem Zeichen vor den Stellen `at`. Ist vor dem Text ein eigener Befehl offen, schließt ihn das nächste Ende, auch das eines Befehls, der gerade zu Text wurde. Jedes fremde wird deshalb auch Text, bis zum ersten
 *  eigenen: Dort war er schon vorher zu Ende. Eigen ist auch das Ende eines Befehls, der im Text stehen bleibt. Ein Ende kann halb davor oder halb dahinter stehen. */
function closing(now: string, at: readonly number[], { before, after }: Around, origin: (from: number, to: number) => number | null): string {
  const open = openCommand(before);
  if (open === "") return marked(now, at);
  const quiet = new Set(at), stays = stops(now, quietMarks(now)).find((stop) => !quiet.has(stop)) ?? Infinity;
  const shift = open.length - 2, ends: number[] = [];
  for (const m of (open.slice(2) + now + after.slice(0, 16)).matchAll(COMMAND_END)) {
    const from = m.index - shift, to = from + m[0].replace(";", "").length;
    if (from >= now.length) break;
    const own = to <= 0 || from > stays || origin(Math.max(0, from), Math.min(to, now.length)) !== null;
    if (!own) ends.push(Math.max(0, from + 1));
    else if (m[0] === "%>") break;
  }
  return marked(now, [...at, ...ends]);
}

/** Das erste Stück, das nicht vor `at` endet, und wie weit der Text dort verschoben ist. */
function pieceFinder(pieces: readonly Piece[]): (at: number) => { piece: Piece | undefined; moved: number } {
  const grown = [0];
  for (const p of pieces) grown.push((grown[grown.length - 1] ?? 0) + p.grown);
  return (at) => { const i = countBefore(pieces, (p) => p.to >= at); return { piece: pieces[i], moved: grown[i] ?? 0 }; };
}

/** Die Herkunft eines Abschnitts aus einem Vergleich: `null`, sobald eine Änderung darin liegt. Das unsichtbare Zeichen zählt nicht als eine, sonst machte ein zweiter Durchgang mehr zu Text als der erste. */
export function originOf(was: string, now: string): (from: number, to: number) => number | null {
  const oldMarks = marksIn(was), newMarks = marksIn(now), bare = (text: string): string => text.replaceAll("\u2060", "");
  const at = pieceFinder(piecesOf(bare(was), bare(now))), slid = oldMarks.map((mark, i) => mark - i);
  const plain = (i: number): number => i - countBefore(newMarks, (mark) => mark >= i);
  return (from, to) => {
    const start = plain(from), { piece, moved } = at(start + 1), old = start - moved;
    return (piece?.from ?? Infinity) < plain(to) ? null : old + countBefore(slid, (mark) => mark > old);
  };
}

function marksIn(text: string): number[] {
  const at: number[] = [];
  for (let i = text.indexOf("\u2060"); i >= 0; i = text.indexOf("\u2060", i + 1)) at.push(i);
  return at;
}

/** `now` aus `was` durch die Änderungen `pieces`, die eine Person an genau dieser Stelle gesehen und bestätigt hat (Treffer einer fremden Regel). Anders als bei {@link quietPlaced} gehört ihr dann auch, was neu in einer
 *  eigenen Stelle steht. Nur ihr Schluss darf nicht aus der Änderung kommen, sonst würde aus einem offenen Backtick erst dadurch eine Abfrage. */
export function quietChanged(now: string, was: string, pieces: readonly Piece[], around: Around = { before: "", after: "" }): string {
  if (pieces.length === 0) return now;
  const lead = around.before.length, finder = pieceFinder(pieces);
  const origin = (from: number, to: number): number | null => { const { piece, moved } = finder(from + 1); return (piece?.from ?? Infinity) < to ? null : from - moved; };
  const found = stops(now, quietMarkdown(now, { keep: was, around }));
  if (found.length === 0) return closing(now, [], around, origin);
  const active = new Set(stops(was, quietMarkdown(was, { around }))), close = closeFinder(around.before + now + around.after);
  const own = (stop: number): boolean => {
    const { piece, moved } = finder(stop), end = close(lead + stop);
    return (piece?.from ?? Infinity) > stop && active.has(stop - moved) && (end === null || end.block === true || end.from - lead >= now.length || origin(end.from - lead, end.to - lead) !== null);
  };
  return closing(now, found.filter((stop) => !own(stop)), around, origin);
}
