// vendored from code-kit@0.149.2, src/ts/pure/quiet-text.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Origin: obsidian-plugins `obsidian-kit/src/pure/quiet-marks.ts` and `quiet-code.ts` (`quietMarks`, `quietNewMarks`, `unquietMarks`), code unchanged.
// The name differs on purpose: many plugins vendor both libraries into one folder, and obsidian-kit keeps a `quiet-marks` of its own.
/** Foreign text stays text in a note. An invisible U+2060 goes in at rare places, {@link unquietMarks} takes it out again. Apply it to the finished
 *  text, not to its parts.
 *
 *  `neutralizeModelMarkdown` (`safe-markdown`) and `neutralizeCellText` (`markdown-table`) call it themselves.
 *  Pure, linear. The price: whoever copies such a passage copies the character too. */

// `<` and `%` in every way of writing them: entities (also without the semicolon) and a backslash in front of the `%` resolve, a NUL is dropped by the HTML parser.
const LESS = "(?:<|&lt;?|&#0*60;?|&#x0*3c;?)";
const PERCENT = "(?:%|&percnt;|&#0*37;?|&#x0*25;?)";
const DRAWN_MARK = new RegExp(`${LESS}(?=[\\\\\\0]*${PERCENT})`, "gi");
// A surplus HTML tag between the two (`<</b>%`) is dropped by the HTML parser as well.
const BEFORE_TAG = new RegExp(`${LESS}\\0*<[/a-z!?]`, "i");
const BEHIND_TAG = new RegExp(`>(?=[\\\\\\0]*${PERCENT})`, "gi");
const QUIET_MARK = new RegExp(`(${LESS}|>)\\u2060(?=[\\\\\\0]*${PERCENT})`, "gi");

/** Foreign text for a note, with the character where the patterns above say. Everything else stays; a second pass changes nothing. */
export function quietMarks(text: string): string {
  const quiet = text.replace(DRAWN_MARK, "$&\u2060");
  const from = quiet.search(BEFORE_TAG);
  return from === -1 ? quiet : quiet.slice(0, from) + quiet.slice(from).replace(BEHIND_TAG, ">\u2060");
}

/** At least this many characters are compared, four times the length for a long text. Behind that no place counts as known any more: with many places
 *  that share one end the work would grow with the square of the length. */
const MIN_BUDGET = 1_000_000;

/** The places where {@link quietMarks} puts the character, each with its wording up to the next closing mark, or to the end of the text. A place that
 *  only appears when the text is drawn ends at a closing mark written with entities as well. */
function markedParts(text: string): { at: number; wording: string }[] {
  const quiet = quietMarks(text);
  if (quiet === text) return [];
  const ends = (re: RegExp): number[] => [...text.matchAll(re)].map((m) => m.index);
  const raw = ends(/%>/g);
  const drawn = ends(/%(?:>|&gt;?|&#0*62;?|&#x0*3e;?)/gi);
  const next = (list: number[], from: { i: number }, at: number): number => {
    while (from.i < list.length && (list[from.i] ?? 0) <= at) from.i++;
    return list[from.i] ?? text.length;
  };
  let budget = Math.max(MIN_BUDGET, 4 * text.length);
  const inRaw = { i: 0 };
  const inDrawn = { i: 0 };
  const out: { at: number; wording: string }[] = [];
  for (let at = 0, added = 0; at < text.length; at++) {
    if (quiet[at + added] === text[at]) continue;
    added++;
    const plain = text[at - 1] === "<" && text[at] === "%";
    const end = plain ? next(raw, inRaw, at) : next(drawn, inDrawn, at);
    budget -= end - at;
    out.push({ at, wording: budget < 0 ? "" : `${plain ? "<" : "&"}${text.slice(at, end + 2).replaceAll("\r\n", "\n")}` });
  }
  return out;
}

/** Like {@link quietMarks} for a text that replaces `before`: a place whose whole wording stands in `before` already belongs to the user and stays.
 *  CRLF and LF count as the same. `quietNewMarks(x, x)` is `x` as long as the budget lasts. */
export function quietNewMarks(text: string, before: string): string {
  const own = new Set(markedParts(before).map((part) => part.wording));
  own.delete("");
  let out = "";
  let from = 0;
  for (const { at, wording } of markedParts(text)) {
    if (own.has(wording)) continue;
    out += `${text.slice(from, at)}\u2060`;
    from = at;
  }
  return out + text.slice(from);
}

/** Takes the character of {@link quietMarks} out again: before a value is compared with its source, and before it goes back there. */
export function unquietMarks(text: string): string {
  return text.replace(QUIET_MARK, "$1");
}
