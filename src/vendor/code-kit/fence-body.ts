// vendored from code-kit@0.152.0, src/ts/pure/fence-body.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Replace the body of a fenced code block, or a run of whole lines, in the text of a note, but only while the place still holds what the
 *  caller saw. A rendered position goes stale when somebody types in between; writing by position alone overwrites foreign lines, so every
 *  replacement is decided by comparing first. Pure: text in, text or `null` out; the writing belongs to the caller.
 *
 *  Origin: obsidian-kit `src/pure/block-writer.ts` (from 3d-codeblocks, lifted there 2026-11-02), whose `writeBlockBody` and `replaceLines`
 *  keep the writing and call this. Lifted in Welle 42 so that json-editor's repair at the cursor asks the same question instead of its own
 *  `spliceFence` (which let trailing blanks differ and never looked at the fence).
 *
 *  Two rules are new against the origin, both for `replaceFenceBody` only:
 *  - **the line at `lineEnd` has to end the block** (a fence of the opening character, at least as long, nothing but blanks behind it),
 *    or be the empty last line of a note whose block is never closed. The origin compared the lines in front of it only, so a block that
 *    had grown by a line still matched and the replacement went in front of that line.
 *  - **no line of the new body may end the block** (the same test, at any indent). Otherwise the body leaves the block and the rest of it
 *    is rendered as Markdown of the note: a model's JSONC answer that hides a fence in a comment parses, and carried images with foreign
 *    addresses out of the block (Opus review of Welle 42, F1). A caller that wants to say why asks `fences` `closesFence` first.
 *
 *  Line ends: the comparison ignores `\r\n` against `\n` and a stray `\r` (what is left when a fragment is cut out of a CRLF note); the new
 *  lines take the style of the place. Lines outside the replaced run stay byte for byte.
 *
 *  Limits: the opening line has to begin with the fence after its indent (a fence behind a list marker or in a quote is refused).
 *  `replaceLinesIfUnchanged` does not look into its `replacement`: it replaces fences on purpose, so the caller builds that text. */

/** A block by its fence lines (0-based) and the language of the opening one. */
export interface FenceLocation {
  lineStart: number;
  lineEnd: number;
  /** The first word of the info string, compared without case. It also tells two blocks with an empty body apart. */
  fence: string;
}

const BOM = "\uFEFF";

/** An opening fence: the run and the info string. Backticks and tildes; `\s*` also takes a byte order mark. */
const FENCE_LINE = /^\s*(`{3,}|~{3,})(.*)$/;
/** A closing fence: the run and nothing but blanks. */
const CLOSING_LINE = /^\s*(`{3,}|~{3,})[ \t]*$/;

/** `\r\n` to `\n`, then any stray `\r` away: the line count stays, so positions stay valid. For comparing and for building new lines. */
function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "");
}

function stripBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

type LineEndingStyle = "crlf" | "lf";

/** The style a text shows, `null` when it shows none. A single line cut out of a CRLF note keeps its `\r` as a suffix. */
function lineEndingSignal(text: string): LineEndingStyle | null {
  if (text.includes("\r\n") || text.endsWith("\r")) return "crlf";
  return text.includes("\n") ? "lf" : null;
}

/** `text` as lines of the style. With CRLF every line carries its own `\r`, because the lines are joined with `\n` alone. */
function styledLines(text: string, style: LineEndingStyle): string[] {
  const lines = normalizeLineEndings(text).split("\n");
  return style === "lf" ? lines : lines.map((line) => `${line}\r`);
}

/** Would `line` close the block that the run `marker` opened: the same character, at least as long, nothing but blanks behind it. The
 *  indent is not measured, so a fence inside a list item counts too. */
function closes(line: string, marker: string): boolean {
  const run = CLOSING_LINE.exec(line)?.[1];
  return run !== undefined && run[0] === marker[0] && run.length >= marker.length;
}

/** Does `lines[lineEnd]` end the block that `marker` opened? */
function endsBlock(lines: readonly string[], lineEnd: number, marker: string): boolean {
  return closes(lines[lineEnd] ?? "", marker) || (lineEnd === lines.length - 1 && lines[lineEnd] === "");
}

/** `content` with the lines between the fences of the block at `loc` replaced by `nextBody` (given with `\n`; it takes the line ends of
 *  the place). `null`, and nothing to write, when the place is no block of that language any more, its body is not `expectedBody`, it does
 *  not end at `lineEnd`, or a line of `nextBody` would end it. An empty `nextBody` leaves one empty line.
 *  @example replaceFenceBody("```json\n{,}\n```", { lineStart: 0, lineEnd: 2, fence: "json" }, "{,}", "{}") // → "```json\n{}\n```" */
export function replaceFenceBody(content: string, loc: FenceLocation, expectedBody: string, nextBody: string): string | null {
  const { lineStart, lineEnd } = loc;
  const seen = normalizeLineEndings(content).split("\n");
  // A negative or fractional index would make `slice` count from the end instead of refusing the place.
  if (!Number.isInteger(lineStart) || !Number.isInteger(lineEnd) || lineStart < 0 || lineEnd >= seen.length || lineStart >= lineEnd) return null;
  const open = FENCE_LINE.exec(seen[lineStart] ?? "");
  if (open === null) return null;
  const lang = (open[2] ?? "").trim().split(/\s+/)[0] ?? "";
  if (lang.toLowerCase() !== loc.fence.trim().toLowerCase()) return null;
  if (seen.slice(lineStart + 1, lineEnd).join("\n") !== normalizeLineEndings(expectedBody)) return null;
  const marker = open[1] ?? "";
  if (!endsBlock(seen, lineEnd, marker)) return null;
  // Checked on the lines as they will be written (without any `\r`).
  if (styledLines(nextBody, "lf").some((line) => closes(line, marker))) return null;
  const lines = content.split("\n");
  const style = lineEndingSignal(lines.slice(lineStart + 1, lineEnd).join("\n")) ?? lineEndingSignal(content) ?? "lf";
  return [...lines.slice(0, lineStart + 1), ...styledLines(nextBody, style), ...lines.slice(lineEnd)].join("\n");
}

/** `content` with the whole lines `from..to` (0-based, both included) replaced by `replacement`, for a change a body replacement cannot
 *  make (another fence language). `null` when those lines are not `expected`. Only the comparison ignores a byte order mark; the written
 *  text keeps it. The new lines take the style of the note (any `\r\n` in it means CRLF); a last line without a line end gets none. An
 *  empty `replacement` leaves ONE empty line. */
export function replaceLinesIfUnchanged(content: string, from: number, to: number, expected: string, replacement: string): string | null {
  const seen = stripBom(normalizeLineEndings(content)).split("\n");
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= seen.length) return null;
  if (seen.slice(from, to + 1).join("\n") !== stripBom(normalizeLineEndings(expected))) return null;
  const lines = content.split("\n");
  const next = styledLines(replacement, lineEndingSignal(content) ?? "lf");
  if (to === lines.length - 1 && !(lines[to] ?? "").endsWith("\r")) next[next.length - 1] = (next[next.length - 1] ?? "").replace(/\r$/, "");
  if (from === 0 && (lines[0] ?? "").startsWith(BOM)) next[0] = BOM + (next[0] ?? "");
  return [...lines.slice(0, from), ...next, ...lines.slice(to + 1)].join("\n");
}
