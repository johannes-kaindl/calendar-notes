// vendored from code-kit@0.148.2, src/ts/pure/visible-line.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** A line of text from somebody else for a place where it is shown or logged on one line: control, format and line-separator characters gone,
 *  runs of white space one space, at most `max` characters. A name a caller gives itself, the id an SVG element carries, a model name from a server.
 *
 *  Origin (Welle 45, k1; task of Welle 40, group b12): obsidian-kit `apps/vault-crews/core/api.ts` (`sanitizeCaller`: the three classes turn into white space,
 *  80 characters) and `apps/svg-studio/core/measure-line.ts` (`shownId`: the invisible ones are dropped, 40 characters, an ellipsis); the one that refuses instead
 *  of cleaning (`sanitizeOrigin` in settings-assistant) asks {@link hasInvisible}. The three classes are `\p{Cc}` (controls: tab, newline, escape, NUL …), `\p{Cf}`
 *  (format: the bidi marks and isolates that reorder the text around them, zero-width space and joiners, the byte-order mark, soft hyphen) and `\p{Zl}`/`\p{Zp}`
 *  (U+2028, U+2029). A bidi mark in a shown name is not a nuisance but a way to make one name read as another; this is the guard for it, not a sanitizer for
 *  markup (nothing here escapes `<`, `&` or a backtick).
 *
 *  Decisions:
 *  - **What a control or separator turns into: a space.** `a\nb` is two words, never `ab`. The format characters (`\p{Cf}`) are dropped by default (`a<ZWSP>b` →
 *    `ab`, a bidi mark in the middle of a word does not split it); `format: "space"` makes them a space like the rest (the old `sanitizeCaller`).
 *  - **U+200D (zero-width joiner) stays between two pictographs and nowhere else.** `\p{Cf}` hits it too and took a family emoji apart (it came out as three
 *    people). Between pictographs it joins glyphs and hides nothing; anywhere else it is invisible and goes with the other format characters. `emojiJoiner: false`
 *    drops it everywhere. U+200C (non-joiner) is dropped always: Persian and Indic text uses it, but a line for display survives without.
 *  - **`max` counts code points**, not UTF-16 units and not grapheme clusters. A cut can split a cluster; a joiner left dangling at the cut is removed, a combining mark
 *    after the last base character stays. With `ellipsis` a text that had to be cut ends in `…` and is still `max` characters long; the part before it never ends in a space.
 *  - **Nothing left is the empty string**, not `null`: the caller knows whether an empty name is an error (`sanitizeCaller` → `null`) or a gap.
 *  Pure, linear in the length of the text. */
export interface VisibleLineOptions {
  /** What a format character (`\p{Cf}`) becomes: `"remove"` (default) or `"space"`. Controls and separators are always a space. */
  format?: "remove" | "space";
  /** Mark a cut with `…` (default false: the text is cut at `max` and trimmed). */
  ellipsis?: boolean;
  /** Keep U+200D between two pictographs (default true). */
  emojiJoiner?: boolean;
}

const CLEAN = /(\p{Extended_Pictographic}️?)\u200D(?=\p{Extended_Pictographic})|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]/gu;
const FORMAT_CHAR = /^\p{Cf}$/u;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const ELLIPSIS = "…";

/** Does the text hold a control, format or line-separator character? (Tab and newline count: they are `\p{Cc}`.) For a caller that refuses such a text instead of cleaning it. */
export function hasInvisible(text: string): boolean {
  return INVISIBLE.test(text);
}

export function visibleLine(text: string, max: number, opts: VisibleLineOptions = {}): string {
  if (!(typeof max === "number" && Number.isFinite(max) && max >= 1)) throw new RangeError("visibleLine: max has to be a number of at least 1");
  const limit = Math.floor(max);
  const formatAsSpace = opts.format === "space";
  const joiner = opts.emojiJoiner !== false;
  const flat = text
    .replace(CLEAN, (m, pictograph: string | undefined) => {
      if (pictograph !== undefined) return joiner ? m : pictograph;
      return FORMAT_CHAR.test(m) && !formatAsSpace ? "" : " ";
    })
    .replace(/ {2,}/g, " ")
    .trim();
  const chars = Array.from(flat);
  if (chars.length <= limit) return flat;
  if (opts.ellipsis === true) {
    if (limit === 1) return ELLIPSIS;
    return cut(chars.slice(0, limit - 1)) + ELLIPSIS;
  }
  return cut(chars.slice(0, limit));
}

/** The kept characters as text: a joiner dangling at the end and the white space before the cut are removed. */
function cut(chars: string[]): string {
  return chars.join("").replace(/\u200D+$/, "").trimEnd();
}

/** `text` on one line: every run of white space one space, the ends trimmed. With `onlyBreaks` only the runs that hold a line break are folded, so
 *  indentation and double spaces inside a line stay. Unlike {@link visibleLine} it removes nothing else and has no length: for your own text, not for a
 *  name or message from somebody else. Linear (one pass over each run; the `\s*\n\s*` form of this is quadratic).
 *  Origin (Welle 47): koda-agent `core/tools/list.ts` `collapse` and `obsidian/vault-tools.ts` `oneLine` (`onlyBreaks`), diachronic `core/commit-note.ts`
 *  and ghostline `obsidian/fim-client.ts` `oneLine` (all runs). */
export function oneLine(text: string, opts: { onlyBreaks?: boolean } = {}): string {
  return text.trim().replace(/\s+/g, (run) => (opts.onlyBreaks !== true || /[\n\r\u2028\u2029]/.test(run) ? " " : run));
}
