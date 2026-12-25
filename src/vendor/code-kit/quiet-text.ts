// vendored from code-kit@0.148.2, src/ts/pure/quiet-text.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Origin: obsidian-plugins `obsidian-kit/src/pure/quiet-marks.ts` (`quietMarks`, `unquietMarks`), code unchanged.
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

/** Takes the character of {@link quietMarks} out again: before a value is compared with its source, and before it goes back there. */
export function unquietMarks(text: string): string {
  return text.replace(QUIET_MARK, "$1");
}
