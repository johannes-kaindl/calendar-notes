// vendored from code-kit@0.152.0, src/ts/pure/marker-zone.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Finds, wraps and defends a **managed zone** in a note: a block between two marker lines that a sync or an importer owns and
 *  replaces, with text before and after it that belongs to the user.
 *
 *  Origin: calendar-notes `src/core/mirror/body.ts` (`splitBody`, `%% dav:begin %%`), mailstone `src/core/merge/fences.ts`
 *  (`splitBody`, `wrapBlock`, `%% mailstone:begin %%`) and finance-ledger `src/core/notes/markers.ts` (`splitBody`,
 *  `<!-- BEGIN: AUTO-GENERATED -->`). Three copies of one idea (five, with the two in yijing-oracle) with different answers to the same questions. What is fixed
 *  here, and why:
 *
 *  0. Five copies exist, not three: yijing-oracle `src/core/llm/insert.ts` and `src/core/artwork.ts` find a zone with `indexOf` on
 *     both markers and append a second one when it is incomplete — the same loss as in 2 below.
 *  1. **Which END closes the zone.** calendar-notes took the first END after the BEGIN, finance-ledger the first of the whole
 *     text, mailstone the **last**. First (after the BEGIN) is the default: with the markers neutralized in everything the zone
 *     is built from ({@link neutralizeMarkers}), a second END can only be the user's, and the user's text after the zone must stay
 *     the user's — "last" would put it INSIDE the zone, and the next sync replaces it. Measured 2026-10-16 on calendar-notes'
 *     `mergeBody`: an event description holding `%% dav:end %%` (it comes from the server) made the note grow by 33 characters
 *     per sync, because the rest of the description fell out of the zone. Both ends of that are closed together: neutralize what
 *     goes in, read the first END. A BEGIN or END quoted by the user is the limit of that: `nestedBegins` and `strayEnds` make it
 *     visible, and a caller that sees either refuses to write. `{ end: "last" }` is mailstone's rule for its existing notes and is kept as an option; the
 *     END markers left over after a "first" read are counted in `strayEnds`, so a caller can warn.
 *  2. **A BEGIN without its END (or an END alone) is not "no zone".** calendar-notes and mailstone returned `block: null` and
 *     appended a second zone; the next merge then read a zone from the orphan BEGIN to the new END and replaced everything
 *     between — measured 2026-10-16 on calendar-notes: text the user wrote under a BEGIN whose END they had deleted was gone after
 *     the second sync. finance-ledger threw (`MarkerError`: "whoever guesses at an asymmetry risks exactly the loss the markers
 *     are there to prevent"). Here it is a value, `{ kind: "broken", reason }`, which the caller must handle — refuse to write and
 *     say so — and nothing is thrown. An END that stands before the BEGIN while a proper pair follows is the user's text
 *     (a quotation) and not a break.
 *  3. **Whitespace.** The inner text loses one line break (`\n` or `\r\n`) at each end: calendar-notes and mailstone did, and
 *     {@link wrapZone} puts exactly those back, so `splitZone(wrapZone(x)).block === x` for every `x` that holds no marker (also with
 *     blank lines or a lone `\r` at its ends; in a CRLF note the block comes back with CRLF). The line end the zone was written
 *     with is the one after the BEGIN — an LF zone does not eat a `\r` that belongs to the block. finance-ledger kept the inner text raw and trimmed at assembly; that and the other merge policies (calendar-notes
 *     `mergeBody`: where an absent zone is appended, how the seam collapses on removal; finance-ledger `assembleBody`: header
 *     trimmed right, user part dropped when blank; mailstone `zoneHash`: a hash over the zone with the line ends unified) stay
 *     with the plugins — three byte-stable contracts, each pinned by that plugin's tests, built on this split.
 *
 *  **Writing the zone** ({@link upsertZone}, Welle 47): calendar-notes `mergeBody` is the model (append after one blank line, close the seam on removal,
 *  the note's line end, refuse a broken zone), with the insert places of yijing-oracle (`core/llm/insert.ts`, `core/artwork.ts`) as `anchor`.
 *
 *  The markers are plain strings, matched exactly and case-sensitively (mailstone's `renderMessageBlock` neutralizes more broadly —
 *  any case, any spacing between the `%%` and the word — which is a superset and stays with it). Pure, no I/O; linear in the text
 *  (searches by `indexOf`, apart from two fixed trim patterns; tested at 1 000 / 10 000 / 50 000 repetitions of markers, marker prefixes and percent signs). */

import { detectEol } from "./text-window";

export interface ZoneMarkers { begin: string; end: string }

/** A BEGIN with no END after it. (An END with no BEGIN is not a break: see {@link splitZone}.) */
export type ZoneBroken = "begin-without-end";

export type ZoneSplit =
  /** No marker at all. `before` is the whole text. */
  | { kind: "none"; before: string }
  /** `block` is the inner text without one line break at each end. `strayEnds`: END markers in `after` (always 0 for `end: "last"`).
   *  `nestedBegins`: BEGIN markers inside the block — a BEGIN quoted in the text before the zone makes the first BEGIN the wrong
   *  one, and everything between it and the real zone is "block". Non-zero is a reason to refuse to write. */
  | { kind: "zone"; before: string; block: string; after: string; strayEnds: number; nestedBegins: number }
  /** A BEGIN that no END follows: appending a second zone would make the next sync read one zone from the orphan to the new END and
   *  replace whatever the user wrote in between. Do not write; tell the user. */
  | { kind: "broken"; reason: ZoneBroken };

export interface SplitZoneOptions {
  /** Which END closes the zone: the first one after the BEGIN (default) or the last one of the text. */
  end?: "first" | "last";
}

function checkMarkers(m: ZoneMarkers): void {
  if (m.begin === "" || m.end === "" || m.begin.includes(m.end) || m.end.includes(m.begin)) {
    throw new RangeError("zone markers must be two non-empty strings, neither inside the other");
  }
}

export function splitZone(body: string, markers: ZoneMarkers, opts: SplitZoneOptions = {}): ZoneSplit {
  checkMarkers(markers);
  const { begin, end } = markers;
  const b = body.indexOf(begin);
  // An END without any BEGIN is no zone and no break: a zone appended after it is read correctly on the next sync.
  if (b < 0) return { kind: "none", before: body };
  const from = b + begin.length;
  const j = opts.end === "last" ? body.lastIndexOf(end) : body.indexOf(end, from);
  if (j < from) return { kind: "broken", reason: "begin-without-end" };
  const raw = body.slice(from, j);
  // The line end the zone was written with is the one after the BEGIN: an LF zone gives back a lone `\r` at the end of the block.
  const inner = raw.replace(/^\r?\n/, "").replace(raw.startsWith("\n") ? /\n$/ : /\r?\n$/, "");
  let nestedBegins = 0;
  for (let k = raw.indexOf(begin); k >= 0; k = raw.indexOf(begin, k + begin.length)) nestedBegins++;
  const after = body.slice(j + end.length);
  let strayEnds = 0;
  for (let k = after.indexOf(end); k >= 0; k = after.indexOf(end, k + end.length)) strayEnds++;
  return { kind: "zone", before: body.slice(0, b), block: inner, after, strayEnds, nestedBegins };
}

/** The zone as it goes into the note. `eol` is the note's line end: the rest of a note is rewritten with its own, and a zone that
 *  mixed `\n` into a CRLF note would make every sync a change. The block arrives with LF (or CRLF) and is converted. */
export function wrapZone(block: string, markers: ZoneMarkers, eol: "\n" | "\r\n" = "\n"): string {
  checkMarkers(markers);
  const inner = eol === "\n" ? block : block.replace(/\r?\n/g, eol);
  return `${markers.begin}${eol}${inner}${eol}${markers.end}`;
}

/** Replaces both markers in text that is about to go INTO a zone (a mail body, an event description): such text cannot close the
 *  zone early. Exact matches only; the replacement must not be empty or hold a marker. Idempotent, and the result holds no marker
 *  (it repeats until none is left). Every call ends: a replacement that keeps rebuilding a marker with its neighbours is refused with a `RangeError`, after twice the text length in
 *  passes or as soon as the text is longer than replacing alone explains, so the memory stays bounded. The limit can also refuse a long text whose passes would have come to an end. A replacement whose first and last character occur in neither marker, like the
 *  default, cannot rebuild one, whatever the text says: choose one of that kind. */
export function neutralizeMarkers(text: string, markers: ZoneMarkers, replacement = "(marker removed)"): string {
  checkMarkers(markers);
  if (replacement === "" || replacement.includes(markers.begin) || replacement.includes(markers.end)) {
    throw new RangeError("the replacement must be non-empty and must not contain a marker");
  }
  let out = text;
  // One pass is enough for any replacement that cannot join with its neighbours into a marker; the cap is for one that can.
  const cap = text.length * 2 + 64;
  const longest = (text.length + 1024) * replacement.length;
  for (let pass = 0; out.includes(markers.begin) || out.includes(markers.end); pass++) {
    if (pass >= cap || (pass > 0 && out.length > longest)) throw new RangeError("the replacement rebuilds a marker with its neighbours");
    out = out.split(markers.begin).join(replacement).split(markers.end).join(replacement);
  }
  return out;
}

/** Where {@link upsertZone} puts a zone that the text does not have yet. `"end"`: at the end, after one blank line. `{ after }`: one blank line behind the
 *  first occurrence of that text (another zone's END marker). `{ beforeLine }`: before the first line that starts with it (`"## "`), a blank line on each
 *  side. `"never"`: not at all, the result is `no-zone` (a note that the plugin created with a zone and must not get a second one). */
export type ZoneAnchor = "end" | "never" | { after: string } | { beforeLine: string };

export interface UpsertZoneOptions extends SplitZoneOptions {
  /** One place or a list tried in order; when no text of the list is found the zone goes to the end. Default `"end"`. */
  anchor?: ZoneAnchor | readonly ZoneAnchor[];
  /** The line end to write. Default: the one of `body` ({@link detectEol}). */
  eol?: "\n" | "\r\n";
  /** What a marker inside `block` is replaced by ({@link neutralizeMarkers}). */
  replacement?: string;
}

/** `ok: false` carries no text, so a caller cannot write by mistake. */
export type ZoneUpsert =
  | { ok: true; action: "inserted" | "replaced" | "removed" | "unchanged"; body: string }
  | { ok: false; reason: ZoneBroken | "nested-begin" | "nested-end" | "second-zone" | "no-zone" };

// Loops, not `/[\r\n]+$/`: that pattern is quadratic on a long run of line ends in the middle of a text.
function dropLineEndsAtEnd(text: string): string {
  let n = text.length;
  while (n > 0 && (text[n - 1] === "\n" || text[n - 1] === "\r")) n--;
  return text.slice(0, n);
}

function dropLineEndsAtStart(text: string): string {
  let n = 0;
  while (n < text.length && (text[n] === "\n" || text[n] === "\r")) n++;
  return text.slice(n);
}

/** The offset of the first line that starts with `prefix`, or -1. */
function lineStartingWith(text: string, prefix: string): number {
  for (let at = text.indexOf(prefix); at >= 0; at = text.indexOf(prefix, at + 1)) {
    if (at === 0 || text[at - 1] === "\n") return at;
  }
  return -1;
}

function insertZone(body: string, wrapped: string, anchors: readonly ZoneAnchor[], eol: string): string | null {
  for (const anchor of anchors) {
    if (anchor === "never") return null;
    if (anchor === "end") break;
    if ("after" in anchor) {
      const at = anchor.after === "" ? -1 : body.indexOf(anchor.after);
      if (at >= 0) return `${body.slice(0, at + anchor.after.length)}${eol}${eol}${wrapped}${body.slice(at + anchor.after.length)}`;
    } else {
      const at = lineStartingWith(body, anchor.beforeLine);
      if (at >= 0) {
        const head = dropLineEndsAtEnd(body.slice(0, at));
        return `${head === "" ? "" : `${head}${eol}${eol}`}${wrapped}${eol}${eol}${body.slice(at)}`;
      }
    }
  }
  // Only line ends go: trailing blanks are a Markdown line break, and a lone BOM is part of the file.
  const head = dropLineEndsAtEnd(body);
  return `${head === "" ? "" : `${head}${eol}${eol}`}${wrapped}${eol}`;
}

/** A BEGIN with an END behind it. */
function holdsAZone(text: string, markers: ZoneMarkers): boolean {
  const at = text.indexOf(markers.begin);
  return at >= 0 && text.indexOf(markers.end, at + markers.begin.length) >= 0;
}

/** Sets, replaces or (with `block: null`) removes the managed zone of `body`. Text outside the zone stays byte for byte; only the seam of a removal is
 *  closed. Markers inside `block` are neutralized. In doubt nothing is written (`{ ok: false }`): a BEGIN without END, a second BEGIN inside the
 *  zone, a second complete zone behind it (the first one may be a quotation of the user), and with `end: "last"` an END inside the zone (what lies
 *  between the two may be the user's). `block: ""` writes an empty zone; to remove it pass `null`. */
export function upsertZone(body: string, markers: ZoneMarkers, block: string | null, opts: UpsertZoneOptions = {}): ZoneUpsert {
  const zone = splitZone(body, markers, opts);
  if (zone.kind === "broken") return { ok: false, reason: zone.reason };
  if (zone.kind === "zone" && zone.nestedBegins > 0) return { ok: false, reason: "nested-begin" };
  if (zone.kind === "zone" && opts.end === "last" && zone.block.includes(markers.end)) return { ok: false, reason: "nested-end" };
  if (zone.kind === "zone" && holdsAZone(zone.after, markers)) return { ok: false, reason: "second-zone" };
  const unchanged: ZoneUpsert = { ok: true, action: "unchanged", body };
  const eol = opts.eol ?? detectEol(body);

  if (block === null) {
    if (zone.kind === "none") return unchanged;
    const head = dropLineEndsAtEnd(zone.before);
    const tail = dropLineEndsAtStart(zone.after);
    const before = head === zone.before ? head : `${head}${eol}`;
    const after = tail === zone.after ? tail : `${eol}${tail}`;
    const joined = `${before}${after}`;
    return { ok: true, action: "removed", body: zone.before === "" ? dropLineEndsAtStart(joined) : joined };
  }

  const wrapped = wrapZone(neutralizeMarkers(block, markers, opts.replacement), markers, eol);
  if (zone.kind === "zone") {
    const out = `${zone.before}${wrapped}${zone.after}`;
    return out === body ? unchanged : { ok: true, action: "replaced", body: out };
  }
  const anchor = opts.anchor ?? "end";
  const out = insertZone(body, wrapped, Array.isArray(anchor) ? (anchor as readonly ZoneAnchor[]) : [anchor as ZoneAnchor], eol);
  return out === null ? { ok: false, reason: "no-zone" } : { ok: true, action: "inserted", body: out };
}
