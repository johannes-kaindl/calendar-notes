// vendored from code-kit@0.145.0, src/ts/pure/text-clip.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Cut a text to a budget and say so with a marker: {@link capText} (marker on top of the budget), {@link clipWithin} and {@link truncateMiddle}
 *  (marker inside it). Pure: no I/O.
 *
 *  Origin: transmute `core/llm/prompt.ts` `sampleForPrompt` (obsidian-kit `src/apps/transmute`, Welle 42; the reviewer of the
 *  Bibliothek-Gate refused the app-local copy: the same three lines stood in a dozen places).
 *
 *  Neighbours with another promise: `clip-context` cuts around a hit on both sides; `filename-template` `clipText` trims the cut and sets no
 *  marker; `chat-archive` `chatTitle` counts code points and keeps the marker inside the limit. */

/** `text` unchanged when it has at most `maxChars` UTF-16 code units, else its first `maxChars` units followed by `marker`.
 *  The marker comes ON TOP of the budget: the result may be `maxChars + marker.length` long. A budget below zero counts as zero.
 *  The cut is at code units and can split a surrogate pair. A budget of `NaN` is no budget: the text comes back.
 *  @example capText("abcdef", 3)          // → "abc…"
 *  @example capText("abcdef", 3, "\n…")   // → "abc\n…" */
export function capText(text: string, maxChars: number, marker = "…"): string {
  // Written this way round so that `NaN`, which compares false with everything, cuts nothing.
  if (!(text.length > maxChars)) return text;
  return `${text.slice(0, Math.max(0, maxChars))}${marker}`;
}

/** The first `count` code points of `text`. */
function head(text: string, count: number): string {
  let end = 0;
  for (let n = 0; n < count && end < text.length; n++) end += (text.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
  return text.slice(0, end);
}

/** The last `count` code points of `text`. */
function tail(text: string, count: number): string {
  let start = text.length;
  for (let n = 0; n < count && start > 0; n++) start -= start > 1 && (text.codePointAt(start - 2) ?? 0) > 0xffff ? 2 : 1;
  return text.slice(start);
}

/** `text` unchanged when it has at most `max` code points, else cut so that the result **including** `marker` has `max`. Unlike {@link capText} the marker
 *  counts, and no surrogate pair is split (a grapheme of several code points can be). A limit below the marker gives the first `max` code points of the marker,
 *  zero or less gives `""`; `NaN` is no limit, as in {@link capText}. White space and line breaks stay — for one visible line use `visibleLine`
 *  (`visible-line`, its `ellipsis` option counts inside the limit too).
 *  Origin (Welle 47): six app copies of `slice(0, max - 1) + "…"` (diachronic, finance-ledger, ghostline, json-editor, koda-agent, vault-retrieval) and the
 *  code-point variant of koda-agent `core/tools/list.ts`.
 *  @example clipWithin("abcdef", 4) // → "abc…" */
export function clipWithin(text: string, max: number, marker = "…"): string {
  // `head(text, max)` is the whole text exactly when it fits; `NaN` compares false and cuts nothing.
  if (Number.isNaN(max) || head(text, max).length === text.length) return text;
  const kept = max - [...marker].length;
  return kept >= 0 ? head(text, kept) + marker : head(marker, max);
}

/** Like {@link clipWithin}, but the marker stands in the middle and both ends stay (file names, ids): the head gets the odd code point.
 *  Origin (Welle 47): image-to-markdown `core/img-to-md.ts` `truncateMiddle`, which counted code units (same answers on plain text) and returned the marker at `max: 0`.
 *  @example truncateMiddle("abcdefgh", 5) // → "ab…gh" */
export function truncateMiddle(text: string, max: number, marker = "…"): string {
  if (Number.isNaN(max) || head(text, max).length === text.length) return text;
  const kept = max - [...marker].length;
  if (kept < 0) return head(marker, max);
  return head(text, Math.ceil(kept / 2)) + marker + tail(text, Math.floor(kept / 2));
}
