// vendored from obsidian-kit@0.171.2, src/pure/link-target.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Splits the text of an Obsidian link into the path to resolve, the subpath (`#Heading`, `#^block`), the alias and the size of an
 *  embedded image, for every form in which a plugin meets a link: a wikilink (`[[…]]`, `![[…]]`), a Markdown link (`[…](…)`,
 *  `![…](…)`) and the bare text an `src` attribute, a frontmatter value or a code-block parameter carries. Pure: it never reads a
 *  vault; {@link resolveLinkTarget} in `obsidian/resolve-link` hands the result to `metadataCache.getFirstLinkpathDest`.
 *
 *  Why it is not code-kit: the contract is Obsidian's link syntax (`|` alias, `#^` block, size in the alias of an embed, `\|` inside
 *  a table, the file-name characters Obsidian forbids). Why not Obsidian's `parseLinktext`: it splits at `#` only, the alias, the
 *  brackets, the Markdown form, the percent encoding and `./` stay with the caller, and that is the part the ten carriers wrote ten
 *  times (Divergenz-Lauf 2026-11-25, Weg A). Best exemplar: hypertext-exporter `src/obsidian/render.ts:221` (`parseLinktext`, an
 *  empty path means the note that holds the link). The other carriers, each with its own split: 3d-codeblocks
 *  `src/obsidian/file-source.ts:14`, obsidian-letterhead `src/obsidian/main.ts:379` (src raw, `%20` lost), obsidian-paperize
 *  `src/obsidian/main.ts:241` (decode, `./`), svg-studio `src/main.ts:179` (regex on `#|?`), json-editor
 *  `src/obsidian/FileEmbedProcessor.ts:24` (split on `|` and `#`), hypertext-exporter `src/obsidian/collect.ts:36` (split on `#`),
 *  slide-deck `src/adapter.ts:21` (`embedPath`, `\|`), mailstone `src/obsidian/thread-index.ts:17` (regex), epub-exporter
 *  `src/obsidian/deps.ts:45` (decode, `./`), image-to-markdown `src/img_to_md.ts:54` (split, no decoding).
 *
 *  Contract:
 *  - `path` is the link path as written, without brackets, alias and subpath; `""` means the note that holds the link
 *    (`[[#Heading]]`). `subpath` starts with `#` or is `""`, as in `parseLinktext`.
 *  - `candidates` is the list of paths a resolver tries, in order, without duplicates. Percent decoding: a Markdown link is
 *    percent-encoded by definition (CommonMark), so its decoded path comes first and the raw one second; a wikilink and bare text
 *    are literal, so the raw path comes first and the decoded one second (an `src` attribute or a value copied from a URL may still
 *    carry `%20`; letterhead lost such an image). A path that starts with `./` gets its form without `./` as a further candidate.
 *    A stray `%` that does not decode keeps the raw text.
 *  - A `?` stays in `path` and in the first candidates: macOS, iOS and Linux allow it in a file name (pilot `notiz-ziel`, Obsidian 1.15.1
 *    macOS: `Frage?.md` is created, and `getFirstLinkpathDest("Frage?")` finds it next to `Frage.md`). The form without the query
 *    (`?…` cut off, as svg-studio did for `bild.svg?v=2`) follows as a fallback behind them, so an `src` with a cache-buster still finds its file.
 *  - The size (`|100`, `|100x80`) is read only for an embed (`!`): in `[[2024|2025]]` the `2025` is an alias. With a size the alias
 *    is the text before it, or `null`.
 *  - A text with a URL scheme (`https://`, `app://`, `capacitor://`, `data:`, `mailto:`, `blob:`, `file:` …) is `kind: "external"`,
 *    with the text as `path` and no candidates; a wikilink is never external (`[[Meeting: notes]]`).
 *  - `null` for an empty text, `[[]]` and `[]()`.
 *
 *  Not here, named bound: quotes around a code-block parameter (3d-codeblocks `stripDecoration`) belong to that block's syntax, not
 *  to the link; the caller strips them before the call. */

export type LinkSyntax = "wikilink" | "markdown" | "bare";

export interface LinkSize {
  width: number;
  height: number | null;
}

export interface LinkTarget {
  /** `"vault"` for a path to resolve, `"external"` for a URL (then `path` is the URL as written and `candidates` is empty). */
  kind: "vault" | "external";
  syntax: LinkSyntax;
  /** The link starts with `!` (`![[…]]`, `![…](…)`). Bare text is never an embed. */
  embed: boolean;
  /** The link path as written (trimmed), without alias and subpath; a `?` stays. `""` is the note that holds the link. */
  path: string;
  /** `""` or the part from the first `#` on (`#Heading`, `#Heading#Sub`, `#^block`), decoded for a Markdown link. */
  subpath: string;
  alias: string | null;
  size: LinkSize | null;
  /** The paths to try, in order, without duplicates; empty for `path === ""` and for `kind: "external"`. */
  candidates: string[];
}

const URL_SCHEME = /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:data|mailto|blob|file|tel|javascript):)/i;
const WIKILINK = /^(!?)\[\[([\s\S]*)\]\]$/;
const MARKDOWN = /^(!?)\[((?:\\[\s\S]|[^\]\\])*)\]\(([\s\S]*)\)$/;
const SIZE = /^\s*(\d+)(?:\s*x\s*(\d+))?\s*$/;

/** Percent-decoded, or `text` unchanged where that fails. For comparing two spellings of one path, not for building a request. */
export function decodePercent(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function withoutQuery(path: string): string {
  const q = path.indexOf("?");
  return q < 0 ? path : path.slice(0, q);
}

function splitSubpath(text: string): { path: string; subpath: string } {
  const hash = text.indexOf("#");
  if (hash < 0) return { path: text.trim(), subpath: "" };
  return { path: text.slice(0, hash).trim(), subpath: text.slice(hash).trim() };
}

function readSize(alias: string | null, embed: boolean): { alias: string | null; size: LinkSize | null } {
  if (!embed || alias === null) return { alias, size: null };
  const bar = alias.lastIndexOf("|");
  const last = bar < 0 ? alias : alias.slice(bar + 1);
  const m = SIZE.exec(last);
  if (!m) return { alias, size: null };
  const size: LinkSize = { width: Number(m[1]), height: m[2] !== undefined ? Number(m[2]) : null };
  const rest = bar < 0 ? "" : alias.slice(0, bar).trim();
  return { alias: rest === "" ? null : rest, size };
}

function candidatesOf(path: string, decodedFirst: boolean): string[] {
  if (path === "") return [];
  const out: string[] = [];
  for (const written of [path, withoutQuery(path).trim()]) {
    const decoded = decodePercent(written);
    for (const p of decodedFirst ? [decoded, written] : [written, decoded]) {
      for (const c of p.startsWith("./") ? [p, p.slice(2)] : [p]) {
        if (c !== "" && !out.includes(c)) out.push(c);
      }
    }
  }
  return out;
}

/** Splits the inside of a wikilink or bare text: alias at the first `|`, a `\` right before it belongs to a table, subpath at `#`. */
function splitInner(inner: string, embed: boolean): { path: string; subpath: string; alias: string | null; size: LinkSize | null } {
  const bar = inner.indexOf("|");
  const head = bar < 0 ? inner : inner.slice(0, bar).replace(/\\$/, "");
  const rawAlias = bar < 0 ? null : inner.slice(bar + 1).trim();
  const { path, subpath } = splitSubpath(head);
  const { alias, size } = readSize(rawAlias === "" ? null : rawAlias, embed);
  return { path, subpath, alias, size };
}

function external(syntax: LinkSyntax, embed: boolean, url: string, alias: string | null): LinkTarget {
  return { kind: "external", syntax, embed, path: url, subpath: "", alias, size: null, candidates: [] };
}

/** The destination of a Markdown link: `<…>` taken whole (spaces allowed), otherwise up to the first blank (a title may follow). */
function markdownDestination(dest: string): string {
  const d = dest.trim();
  if (d.startsWith("<")) {
    const close = d.indexOf(">");
    return close < 0 ? d.slice(1) : d.slice(1, close);
  }
  const blank = d.search(/\s/);
  return blank < 0 ? d : d.slice(0, blank);
}

/** Splits a link text in any of the three forms; see the module comment for the contract. */
export function parseLinkTarget(raw: string): LinkTarget | null {
  const text = raw.trim();
  if (text === "") return null;

  const wiki = WIKILINK.exec(text);
  if (wiki) {
    const embed = wiki[1] === "!";
    const inner = wiki[2] ?? "";
    if (inner.trim() === "") return null;
    const parts = splitInner(inner, embed);
    return { kind: "vault", syntax: "wikilink", embed, ...parts, candidates: candidatesOf(parts.path, false) };
  }

  const md = MARKDOWN.exec(text);
  if (md) {
    const embed = md[1] === "!";
    const label = (md[2] ?? "").trim();
    const dest = markdownDestination(md[3] ?? "");
    const { alias, size } = readSize(label === "" ? null : label, embed);
    if (URL_SCHEME.test(dest)) return external("markdown", embed, dest, alias);
    if (dest === "") return null;
    const { path, subpath } = splitSubpath(dest);
    return {
      kind: "vault", syntax: "markdown", embed, path, subpath: decodePercent(subpath), alias, size,
      candidates: candidatesOf(path, true),
    };
  }

  const bare = text.startsWith("<") && text.endsWith(">") ? text.slice(1, -1).trim() : text;
  if (bare === "") return null;
  if (URL_SCHEME.test(bare)) return external("bare", false, bare, null);
  const parts = splitInner(bare, false);
  return { kind: "vault", syntax: "bare", embed: false, ...parts, candidates: candidatesOf(parts.path, false) };
}

/** Zeigt der Link-Wert (Wikilink, Markdown-Link oder Pfad) auf genau diese Datei? Voller Pfad oder nur der Dateiname (von Obsidian gekürzt).
 *  Gross- und Kleinschreibung zählt; aufgelöst wird nichts. */
export function linkPointsTo(value: unknown, path: string): boolean {
  if (typeof value !== "string") return false;
  const target = parseLinkTarget(value);
  return target !== null && target.kind === "vault" && (target.path === path || target.path === path.slice(path.lastIndexOf("/") + 1));
}
