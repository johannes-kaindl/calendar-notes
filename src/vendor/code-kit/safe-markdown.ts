// vendored from code-kit@0.152.0, src/ts/pure/safe-markdown.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// uebernommen aus settings-assistant/src/core/chat-markdown.ts, 2026-10-09
/** Neutralises Markdown from an untrusted source (a model answer) BEFORE it is handed to a
 *  Markdown renderer. Pure, no dependencies.
 *
 *  Why: Obsidian's `MarkdownRenderer.render` runs everything registered in the vault, not only
 *  the core. A model answer that contains a fenced block with a language tag
 *  (```` ```dataviewjs ````, `~~~dataview`, …) starts that plugin's code-block processor — for
 *  Dataview JS that is arbitrary code in the renderer. Inline code such as `` `$= dv.pages()` ``
 *  is executed the same way, and remote images and embeds (`![…](url)`, `![[…]]`) load on their
 *  own and can carry context out. Raw HTML (`<img>`, `<iframe>`, `<script>`) is the third door.
 *
 *  Where it applies: obsidian-kit's stable-writer calls it by default on the text it renders;
 *  a consumer that renders model output through another path calls it before the renderer.
 *  The function is idempotent, so applying it in addition to that default is safe.
 *
 *  Strategy: REMOVE instead of RECOGNISE. Any version that detects fences or code spans and
 *  rewrites them selectively eventually reads line endings (`\r`, `\r\n`), indents, backtick
 *  lengths and multi-line spans differently from the renderer. So the ability to produce code
 *  elements is removed:
 *  1. EVERY backtick (U+0060) becomes U+02CB "ˋ" — no backtick fences, no inline code spans.
 *  2. EVERY run of three or more tildes becomes as many U+02DC "˜" — no tilde fences, whatever
 *     the indent, quote or list prefix and whatever the line ending. (`~~` strikethrough stays.)
 *  3. Images become text, `![[…]]` becomes literal `[[…]]` (escaped, no link), every `<` becomes
 *     `&lt;`.
 *  4. Indented code stays readable; behind every run of blanks that can open such a block stands an invisible U+2060
 *     ({@link holdCodeText}), except in front of a capital, a digit or a mark of structure ({@link STRUCTURE}).
 *  5. Two colons in a row are held apart by the same character ({@link holdColons}), in an address by writing the second one
 *     as `%3A`: `[key:: value]` stays text. Only between brackets and in front of a blank: `std::vector` and `fe80::1` in a
 *     sentence stay as they are, so a search finds them. An IPv6 host is written out ({@link spellOutHosts}).
 *  6. The result goes through {@link quietMarks} (`quiet-text`), which uses the same character.
 *     The price of 4 to 6: whoever copies such a passage out of the rendered text copies the character too.
 *  Links stay (a click is a user action). Code formatting in chat answers is lost by this —
 *  accepted; a consumer that needs code rendering extracts and renders those blocks itself,
 *  before this function, from the raw text.
 *
 *  Residual risk: (1) post-processors that handle plain text or links (link previews, cards, tag
 *  plugins) keep running; a second line after rendering stays necessary. (2) A plugin that runs
 *  code on plain-text patterns without any code element is not covered. (3) **Math: MathJax loads on its own, so an answer that could make it do so loses all its formulas.** With the
 *  MathJax bundle and options of Obsidian 1.15.1 (MathJax 4.1.3, `safe` extension active), `\mmlToken{mglyph}[src="…"]{}`
 *  creates an `<img>` that is requested, and `\style{cursor:url(…),auto}{x}` and `\mmlToken{mi}[style=…]` request their URL
 *  too. If a text holds one of the triggers ({@link MATH_RISKY}: those two names, `\require` and its aliases, `\csname`, and
 *  every command that defines a command, because a defined one can assemble a name from pieces), EVERY `$` becomes U+FF04
 *  "＄", so the whole text is shown as it was written; any other text keeps its math byte for byte. Not per formula on
 *  purpose: that needs the formula boundaries exactly as Obsidian reads them, and a definition in one formula acts in
 *  the next. The price: a harmless `\newcommand` costs the answer its formulas, and so does an answer that only talks
 *  about `\def`. Measured 2026-12-11 in headless Chromium with that bundle, every command and environment it registers with
 *  URL-carrying arguments: only `\mmlToken` and `\style` loaded. Measured 2026-12-13 in Obsidian 1.15.1 (Reading view, request log, hover and click on `\toggle`,
 *  `\mathtip`, `\texttip`, `\href`, `\class`, `\cssId`, `\data`): no request, so none of them is a trigger. `\href` with `http:`, `file:` or a relative target
 *  makes an `<a>` without target (they stay). Where a click leads, measured 2026-12-22 (same version): `http(s):` goes the way of any external
 *  link (Obsidian's `open-url`, then the system browser); a relative path, `//host/…` and `#…` do not leave the window or open a note (`//host` is
 *  refused by the main process); `file:` was read in the main process code, not clicked: it asks or opens like a file link. `javascript:`, `data:`, `app:` and `obsidian:` targets get none. `\class` and `\cssId`
 *  keep only `mjx-` names, so no class of Obsidian can be put on a formula; `\data` keeps any `data-…` attribute (`data-href`, `data-src`, on the `mjx-` element), on
 *  which the core did nothing on hover or click. Read statically 2026-12-22 in 54 installed community plugins: none selects `[data-href]` or
 *  `[data-src]` without a tag or class that a formula does not have; code that reads the attribute by another route is not covered. Another MathJax version may bring another loading command. */

import { decodeEntities } from "./decode-entities";
import { quietMarks } from "./quiet-text";

const BACKTICK = /`/g;
const TILDE_RUN = /~{3,}/g;
/** A whole run of `!` and the `[` behind it, if there is one. The `[` is optional so that a run without it is consumed
 *  once: `!+\[` would retry it from every position (quadratic). */
const BANG_RUN = /!+(\[?)/g;

// ---- MathJax: formulas that load on their own ---------------------------------------------------------------------

/** What lets a formula load, or build the name of a command that does (module header, residual risk 3). `mmlToken` counts
 *  without its backslash. A closed list of COMMAND NAMES, not a reading of the URL: `u\72l(`, `image-set(` and entities are
 *  all the same to it. Linear: every alternative is a literal behind one backslash. */
const MATH_RISKY = /mmlToken|\\(?:style|require|RequirePackage|usepackage|csname|def|let|(?:re)?newcommand|(?:re)?newenvironment|newcolumntype|DeclareMathOperator|DeclarePairedDelimiters?(?:XPP|X)?|Newextarrow|MakeAboxedCommand|(?:re)?newtagform)(?![A-Za-z])/;

/** All or nothing: with a trigger anywhere, no `$` stays, so there is no formula whose boundaries could be read wrongly.
 *  U+0000 is dropped before the test because the HTML parser drops it too, and would join `\sty\0le` into the command. */
function disarmMath(s: string): string {
  return MATH_RISKY.test(s.split("\u0000").join("")) ? s.replace(/\$/g, "\uFF04") : s;
}

// ---- Code text and inline fields --------------------------------------------------------------------

/** WORD JOINER: takes no space, is no blank for `trim()` and joins nothing that was apart. */
const HOLD = "\u2060";
/** A character as an entity, by its numbers and names. A number needs no `;` (Obsidian reads it without one), a name does. */
const entity = (decimal: string, hex: string, names: string): string =>
  `&(?:#0*(?:${decimal})(?:;|(?!\\d))|#x0*(?:${hex})(?:;|(?![\\da-f]))|(?:${names});)`;
const COLON = entity("58", "3a", "colon");
/** Two colons that stand next to each other in the RENDERED text: written out, escaped, as an entity, or with something between
 *  them that renders to nothing (a `%%` comment, U+0000). */
const COLON_PAIR = new RegExp(`(:|${COLON})(?=\\\\?:|${COLON}|%%|\\0)`, "gi");
/** Addresses. There the second colon becomes `%3A`, which leads to the same place; {@link HOLD} would become part of the address.
 *  Behind `](` only what a `)` or a title follows is one: `[](std::string s)` is code. */
const LINK_TARGET = /(\]\([ \t\0]*(?:(?:\r\n?|\n)[ \t\0]*)?)((?:\([^\s()]*\)|[^\s)])+)(\s*["'()]?)/g;
const BARE_ADDRESS = /(?:[a-z][a-z0-9+.-]{0,30}:\/\/|www\.)(?:\([^\s()]*\)|[^\s)])+/gi;
const ADDRESS_COLON_PAIR = new RegExp(`(:|${COLON})(?:\\\\?:|${COLON})`, "gi");
/** An IPv6 address as the host of an address. */
const IP_HOST = /([a-z][a-z0-9+.-]{0,30}:\/\/\[)([0-9a-f:.]{2,45})(?=\])/gi;
/** Brackets as they stand in the rendered text: written out or as an entity. */
const OPENING = new RegExp(`[[(]|${entity("40|91", "28|5b", "lpar|lbrack|lsqb")}`, "i");
const CLOSING = new RegExp(`[\\])]|${entity("41|93", "29|5d", "rpar|rbrack|rsqb")}`, "gi");
/** What can turn into code, an image or a formula when a text is rendered twice (an escape or an entity for one of their characters), or
 *  may run across blank lines (a comment, display math). U+0000 too: an HTML parser drops it. */
const RESOLVES = /\\[[\]!`~$]|&#|&(?:tab|newline|excl|dollar|bsol|[lr]sqb|[lr]brack|grave|diacriticalgrave);|%%|\$\$|\0/i;
/** Where a `)` may be missing from the rendered text: links, footnotes, formulas, comments. */
const HIDES_BRACKETS = /\][([]|\[[[^]|\^\[|\$|%%/;
const UP_TO_BRACKET = /[^]*?\)(?=\s)|[^]+$/g;
/** Only U+000A ends a line here: Obsidian draws no new paragraph behind a lone U+000D. */
const LINES = /[^\n]*\n|[^\n]+/g;
/** A line with nothing but a tab is not one of them: Obsidian does not always end a paragraph there. */
const BLANK_LINE = /^[ \r\n>]*$/;
const LIST_ITEM = /(?:^|\r)[ \t>]*(?:[-+*]|\d{1,9}[.)])[ \t\r\n]/;
/** A line without an indent. Behind a blank line it belongs to no list item above. */
const BLOCK_START = /^(?:> ?)*(?![\s>])/;
/** A word that ends in two colons. */
const COLONS_AT_END = new RegExp(`(?::|${COLON})(?:\\\\?:|${COLON})$`, "i");
const BLANKS = /[ \t\0]+/g;
/** The gap in front of a link target. On a line behind `]:` only a full address counts as one: code is full of `x[1]:`. */
const LINK_GAP = /(\]:(?:[ \t\0]*(?:\r\n?|\n))+)([ \t\0]+)(?=[a-z][a-z0-9+.-]{0,30}:[^\s:]|\/\/|www\.)|(\](?::|\((?:[ \t\0]*(?:\r\n?|\n))?))([ \t\0]+)/gi;
/** What keeps its place behind a wide gap. A character in front of it would change the structure: line ends, headings and tags,
 *  table rows, quotes, list markers, rules, display math, commands and escapes, boxes and definitions, block ids, the hold itself.
 *  Or it would hide a name: `pii-detect` reads one only right behind the gap (`Von:      Erika`, a signature that is indented), so
 *  a capital or a digit stays as it is, also in quotes, brackets or bold, and behind the particles `pii-detect` skips. */
const STRUCTURE = /^(?:[#|>\-\\[^\u2060]|:-|\$\$|[+*](?=[ \t\r\n])|\*\*\*|___|[^\S\r\n]*[\r\n>]|[^\S\r\n]*["'„“”‚‘’»«(*_]*(?:(?:von|van|vom|de|del|della|di|dos|ten|ter)[ \u00A0]+){0,2}[\p{Lu}\p{N}])/u;
/** How far {@link STRUCTURE} may look. Bounded, so that many gaps in a row stay linear. */
const STRUCTURE_MAX = 64;

/** The head of a line: blanks and the marks of quotes, lists, boxes, callouts and footnotes. Only here a gap can open a code block.
 *  Behind the `%%` that ends a comment a line starts anew. Every blank counts: a caller may trim the text before it is drawn. */
const LINE_HEAD = /(?:^|[\r\n]|%%)(?:[^\S\r\n]|[\0>]|(?:[-+*]|\d{1,9}[.)]|\[[^\r\n]\]|\[![^\]\r\n]{0,1000}\][-+]?)(?=[\s\0])|\[\^[^\]\r\n]{0,1000}\]:)+/g;

/** The line `---` and the blanks below it. At the start of a text, or of a part that is drawn on its own, it opens the properties of a
 *  note, and their text is a code element. */
const PROPERTIES_HEAD = /(?:^|[\r\n])(?:(?:[^\S\r\n]|\0)*---[ \t\0]*(?:\r\n?|\n)[\s\0]*)+/g;

/** Whether what stands at `at` is a line end or one of the marks in {@link STRUCTURE}. */
const isStructure = (s: string, at: number): boolean =>
  STRUCTURE.test(s.slice(at, at + STRUCTURE_MAX) + (at + STRUCTURE_MAX < s.length ? "" : "\n"));

/** Whether the gap `run` is wide enough for an indented code block and what follows it at `next` is neither a line end nor a mark. */
const opensCode = (s: string, run: string, next: number): boolean => (run.length >= 4 || run.includes("\t")) && !isStructure(s, next);

/** {@link HOLD} in front of what stands at `at`. A `$` behind a blank closes no formula; it must not start to do so (`$A` and, on the
 *  next line, a gap before `$B`). */
const holdBefore = (s: string, at: number): string => HOLD + (s[at] === "$" ? " " : "");

/** Puts {@link HOLD} behind every run of blanks in the {@link LINE_HEAD} that can open an indented code block. Whether it really
 *  opens one depends on the lines before; so every gap of four blanks counts there, and one with a tab. What starts with one of
 *  the marks in {@link STRUCTURE} is left alone. In front of a link target the gap shrinks to one blank instead, so the target
 *  stays as it is written. The text of properties is held in the same way, unless it starts with a letter, as a key does. */
function holdCodeText(s: string): string {
  return s
    .replace(LINK_GAP, (all: string, nextLine: string | undefined, wide: string | undefined, head: string, run: string, at: number, text: string) =>
      opensCode(text, wide ?? run, at + all.length) ? `${nextLine ?? head} ` : all)
    .replace(LINE_HEAD, (head: string, at: number, text: string) => head.replace(BLANKS, (run, i: number) => {
      const next = at + i + run.length;
      return opensCode(text, run, next) ? run + holdBefore(text, next) : run;
    }))
    .replace(PROPERTIES_HEAD, (head: string, at: number, text: string) => {
      const next = at + head.length;
      return isStructure(text, next) || /^[\p{L}*_]/u.test(text.slice(next, next + 2)) ? head : head + holdBefore(text, next);
    });
}

/** Punctuation at the end of a bare address is not part of it. */
const ADDRESS_TAIL = "?!.,:;*_~'\"";

/** Holds every pair of colons in `s` apart. */
function holdEveryPair(s: string): string {
  return s
    .replace(LINK_TARGET, (all, head: string, target: string, tail: string) =>
      /["'()]$/.test(tail) ? head + target.replace(ADDRESS_COLON_PAIR, "$1%3A") + tail : all)
    .replace(BARE_ADDRESS, (address) => {
      let end = address.length;
      while (end > 0 && ADDRESS_TAIL.includes(address.charAt(end - 1))) end--;
      // Behind the end a blank does: `%3A` would make the address longer.
      return address.replace(ADDRESS_COLON_PAIR, (_pair, first: string, at: number) => at < end ? `${first}%3A` : `${first} :`);
    })
    .replace(COLON_PAIR, `$1${HOLD}`);
}

/** Outside of brackets only what ends a word is held (`key:: value`), and a word with a bracket of its own: a bare address is in the
 *  rendered text twice, as the target and as the text, so its bracket stands in front of its colons as well. */
const holdAtWordEnd = (s: string): string =>
  s.replace(/\S+/g, (word) => COLONS_AT_END.test(word) || OPENING.test(word) ? holdEveryPair(word) : word);

/** A field is drawn from an opening bracket to a closing one, so everything between the first and the last bracket is held, in whole
 *  words, because an address may begin in front of the bracket. */
function holdBetweenBrackets(s: string): string {
  let from = s.search(OPENING);
  let to = -1;
  for (const m of s.matchAll(CLOSING)) to = m.index + m[0].length;
  if (from === -1 || to < from) return holdAtWordEnd(s);
  while (from > 0 && !/\s/.test(s.charAt(from - 1))) from--;
  while (to < s.length && !/\s/.test(s.charAt(to))) to++;
  return holdAtWordEnd(s.slice(0, from)) + holdEveryPair(s.slice(from, to)) + holdAtWordEnd(s.slice(to));
}

/** Writes out the zeros that `::` stands for in a host: `[::1]` as `[0:0:0:0:0:0:0:1]`, which is the same address. `%3A` would lead
 *  nowhere there. What is no IPv6 address is left to {@link holdBlock}. */
function spellOutHosts(s: string): string {
  const groups = (part: string): number => (part === "" ? 0 : part.split(":").length + (part.includes(".") ? 1 : 0));
  return s.replace(IP_HOST, (all, before: string, host: string) => {
    const [head = "", tail, more] = host.split("::");
    const zeros = tail === undefined || more !== undefined ? 0 : 8 - groups(head) - groups(tail);
    return zeros < 1 ? all : before + [head, ...Array<string>(zeros).fill("0"), tail].filter(Boolean).join(":");
  });
}

/** The text of a definition or a footnote is drawn somewhere else, so a block with one is held as a whole. No field reaches across a
 *  bracket that is drawn, so behind a `)` it starts anew. */
function holdBlock(block: string): string {
  if (block.includes("]:")) return holdEveryPair(block);
  if (HIDES_BRACKETS.test(block)) return holdBetweenBrackets(block);
  return (block.match(UP_TO_BRACKET) ?? []).map(holdBetweenBrackets).join("");
}

/** Two colons apart wherever a field could be read, block by block. A text that {@link RESOLVES} counts as one block. */
function holdColons(text: string): string {
  const s = spellOutHosts(text);
  if (RESOLVES.test(s)) return holdBlock(s);
  const blocks = [""];
  let blank = false;
  let list = false;
  for (const line of s.match(LINES) ?? []) {
    const empty = BLANK_LINE.test(line);
    if (blank && !empty && BLOCK_START.test(line)) {
      blocks.push("");
      list = false;
    }
    list ||= LIST_ITEM.test(line);
    // A quote right below a list item belongs to the item, so in a list only a line without `>` ends anything.
    blank = empty && (blank || !list || !line.includes(">"));
    blocks[blocks.length - 1] += line;
  }
  return blocks.map(holdBlock).join("");
}

/** Macht Modell-Markdown unschädlich für Renderer und Prozessoren (s. Kopfkommentar). */
export function neutralizeModelMarkdown(text: string): string {
  // The `{0,N}` bounds keep every rule linear (an unbounded `[^\]]*` rescans to the end from each `![`, quadratic
  // on `![![![…`); anything longer than the bound still loses its `!` in the last image rule below.
  // That last rule takes the WHOLE run of `!`: replacing `![` alone turned `!![` into a new `![`, and `!!![a [b] c](url)`
  // came out as an image (until 0.121.0).
  // Math last: it reads the RESULT, because removing an image can put a command name together (`\sty![le](u)`).
  // The holds come after it: they add a character, shrink a gap to one blank or write a colon as `%3A`, so nothing they do can put
  // a command name or an image together.
  const quiet = disarmMath(text
    .replace(/!\[\[([^\]\n\r]{0,1000})\]\]/g, (_m, inner: string) => `\\[\\[${inner}\\]\\]`)
    .replace(/!\[([^\]]{0,1000})\]\(([^)\n\r]{0,2000})\)/g, (_m, alt: string, url: string) => `${alt} (${url})`)
    .replace(/!\[([^\]]{0,1000})\](?:\[[^\]]{0,1000}\])?/g, "[$1]")
    .replace(BANG_RUN, (run, bracket: string) => bracket || run)
    .replace(/</g, "&lt;")
    .replace(BACKTICK, "ˋ")
    .replace(TILDE_RUN, (run) => "˜".repeat(run.length)));
  // `quietMarks` at the very end: it needs the text as it goes out, whatever the rules above removed or wrote anew.
  return quietMarks(holdColons(holdCodeText(quiet)));
}

// ---- gezielte Variante: nur Fernquellen und Prozessor-Fences ----------------------------------------------

/** A run of fence characters and the word behind it, wherever it stands. What may come in front of a fence (list markers, quotes, boxes, footnotes,
 *  a comment) differs from renderer to renderer, so it is not read. */
const FENCE_WORD = /(`{3,}|~{3,})([ \t]*)([^\s`~]\S*)?/g;
const DRAWN_LANGUAGE = /^(?:(dataview(?:js)?|js-engine)|mermaid)(?![\w-])/i;
const BRACKET_CAP = 4000;
/** Attributes the browser loads on its own (not `href` of `<a>`: that needs a click).
 *  Exported (0.18.0) so the DOM pass in `web/remote-resources` classifies with the same lists. */
export const LOADING_ATTRS: ReadonlySet<string> = new Set(["src", "poster", "data", "background", "lowsrc", "dynsrc"]);
export const SRCSET_ATTRS: ReadonlySet<string> = new Set(["srcset", "imagesrcset"]);
/** The most attributes ONE element may carry before a DOM guard of this library stops reading it (`web/svg-guard`, `web/link-guard`, `web/remote-resources`,
 *  `web/export-guard`, `web/leave-tree`). Reading attributes is quadratic in Chromium (`Array.from(el.attributes)` on 40 000: about 3 s, `docs/internal/svg-guard-cost.md`),
 *  so each of them asks `el.attributes.length` first. The highest count in 28 930 SVG files was 31. */
export const DEFAULT_MAX_ATTRIBUTES = 1_000;
/** Tags whose `href` is a link that needs a click; on every other tag (`link`, `base`, `script`, SVG `image`/`use`/
 *  `feImage`/`pattern`/gradients, ...) `href` and `xlink:href` load or apply without one. */
export const CLICK_HREF_TAGS: ReadonlySet<string> = new Set(["a", "area"]);
/** Tags that run or embed a document: for them `data:` and `app:` are NOT local (a `data:text/html` frame runs
 *  script), only a plain relative path is. */
export const DOCUMENT_TAGS: ReadonlySet<string> = new Set(["iframe", "frame", "object", "embed", "script", "link", "base", "portal"]);

/** The schemes that count as local for sources in Markdown text. A consumer that classifies RESOLVED urls
 *  (the DOM pass) passes its own list, e.g. with `capacitor` for iOS. */
export const MARKDOWN_LOCAL_SCHEMES: readonly string[] = ["data", "app"];

/** Characters the browser drops or ignores inside a URL: controls, spaces, zero-width and line separators. */
const IGNORED_IN_URL = new RegExp("[" + [[0, 0x20], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x2029], [0xfeff, 0xfeff]]
  .map(([a, b]) => String.fromCharCode(a ?? 0) + "-" + String.fromCharCode(b ?? 0)).join("") + "]", "g");

/** The one definition of "what the browser ignores inside a URL, then compared case-insensitively": drops the
 *  characters of `IGNORED_IN_URL` and lower-cases. Shared by `isLocalRef` and by `web/svg-guard`, so the kit
 *  does not hold two answers to the same question. Not widened beyond the WHATWG behaviour (C0 controls and
 *  space, tab/LF/CR anywhere) plus zero-width and line separators, which a renderer may not show. */
export function normalizeUrlRef(value: string): string {
  return value.replace(IGNORED_IN_URL, "").toLowerCase();
}

const TAB_LF_CR = new RegExp("[\\t\\n\\r]", "g");

/** The WHATWG URL parser's first two steps and nothing else: strips leading and trailing C0 controls and space
 *  (U+0000 to U+0020), then removes tab, line feed and carriage return anywhere. Case and every other character stay.
 *  This is the question "what does the browser see as the first character of this URL", e.g. is it `#`. The opposite
 *  of `normalizeUrlRef`, which strips MORE (zero-width, C1, line separators) and is only safe for the question
 *  "could this be a scheme": stripping more there only causes more rejections, while stripping more to ALLOW a
 *  `#fragment` accepts `\u200b#c`, which the browser requests as a relative URL. */
export function trimUrlLikeBrowser(value: string): string {
  // Index scan, not `/^[…]+|[…]+$/`: a long run of spaces before a letter would make the trailing alternative quadratic.
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 0x20) start++;
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end--;
  return value.slice(start, end).replace(TAB_LF_CR, "");
}

/** True when `raw` is clearly local: relative, or one of `localSchemes` (default `data:` and `app:`).
 *  Everything with another scheme or a protocol-relative start counts as remote. Entities, Markdown backslash
 *  escapes, backslash-as-slash, tabs, newlines and control characters (the browser drops them inside a URL) are
 *  resolved first. `relativeOnly` (document tags): only a plain relative path is local. Exported in 0.18.0 for the
 *  DOM pass, so there is one classification. */
export function isLocalRef(raw: string, markdown: boolean, relativeOnly = false, localSchemes: readonly string[] = MARKDOWN_LOCAL_SCHEMES): boolean {
  // Entities are decoded BEFORE any check (`&#104;ttps://` is `https://` to the renderer).
  let v = decodeEntities(raw, "html");
  if (markdown) v = v.replace(/\\([!-/:-@[-`{-~])/g, "$1");

  v = normalizeUrlRef(v.replace(/\\/g, "/"));
  if (v === "") return true;
  if (v.startsWith("//")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(v);
  return scheme === null || (!relativeOnly && localSchemes.includes(scheme[1] ?? ""));
}

const parsedUrl = (raw: string): URL | null => { try { return new URL(raw); } catch { return null; } };

/** Test for "this address lies in one of these folders", for an app whose own files have a network scheme (`localPrefixes` in
 *  `web/remote-resources` and `web/link-guard`). A prefix is an absolute address with a path and always means the whole folder: `…/Vault` holds
 *  `…/Vault/a.png`, not `…/Vault2/a.png`. One that cannot be read, has no path or carries a login is skipped, so it opens nothing.
 *  Scheme, host and port are compared, not `origin`: that is the text `"null"` for `app:`, `capacitor:` and every other scheme of its own.
 *  Not local either: an address with a login, with a backslash, and one with a masked slash (`%2f`, `%5c`) behind the prefix, which could lead
 *  out of the folder where the app reads it. `..` is resolved before the comparison. A `file:` folder has an empty host, so `file://machine/…`
 *  (a network share on Windows) stays foreign; a drive letter has to be written in the same case. */
export function localPrefixTest(prefixes: readonly string[]): (value: string) => boolean {
  const folders = prefixes.flatMap((raw) => {
    const url = parsedUrl(raw);
    const path = url === null ? "" : url.pathname.replace(/\/+$/, "");
    return url === null || path === "" || !path.startsWith("/") || url.username !== "" || url.password !== "" ? [] : [{ protocol: url.protocol, host: url.host, path: `${path}/` }];
  });
  return (value) => {
    if (folders.length === 0 || !/^[a-z][a-z0-9+.-]*:\/\/[^\\]*$/i.test(value)) return false;
    const url = parsedUrl(value);
    if (url === null || url.username !== "" || url.password !== "") return false;
    return folders.some((f) => f.protocol === url.protocol && f.host === url.host && url.pathname.startsWith(f.path) && !/%(?:2f|5c)/i.test(url.pathname.slice(f.path.length)));
  };
}

/** Folded like markdown-it does it (`ẞ` and `SS` are one label). */
const normLabel = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase().toUpperCase();

/** Same length, the `>` at the start of a line as a space: a quote's prefix is not part of what stands in it, and an
 *  address or a definition may go on behind it (`![a](` and `> https://…` on the next line load). */
const withoutQuotes = (md: string): string => md.replace(/^[ \t>]+/gm, (prefix) => prefix.replace(/>/g, " "));

/** Every name that may stand before a `]:` with a remote address. Block structure is not read (list markers, quotes, footnotes and task boxes
 *  in front of a definition differ from renderer to renderer): only the name itself, in the 999 characters before the `]:`, is.
 *  The address is read up to a `]`: what comes behind one says nothing about the scheme, and so no character is read twice. Obsidian passes over an
 *  empty `<>` in front of it. */
const DEF_END = /\]:[\s>]*(?:(?:[-*+]|\d+[.)])[ \t][\s>]*)*(?:<>)*(<[^>\]\r\n]*|[^\s\]]+)/g;
function remoteReferences(seen: string): Map<string, string> {
  const out = new Map<string, string>();
  DEF_END.lastIndex = 0;
  for (let m = DEF_END.exec(seen); m; m = DEF_END.exec(seen)) {
    DEF_END.lastIndex = m.index + 2;
    const dest = (m[1] ?? "").replace(/^<|>$/g, "");
    if (isLocalRef(dest, true)) continue;
    const before = seen.slice(Math.max(0, m.index - 1000), m.index);
    // A label holds no unescaped `[`, so it starts at the nearest one of those; the nearest of all counts too, should a renderer read the backslash differently.
    const nearest = before.lastIndexOf("[");
    let start = nearest;
    while (start > 0 && isEscaped(before, start)) start = before.lastIndexOf("[", start - 1);
    for (const at of new Set([nearest, start])) if (at >= 0) out.set(normLabel(before.slice(at + 1)), dest);
  }
  return out;
}

/** Whether an odd number of backslashes stands in front of `at`. */
function isEscaped(s: string, at: number): boolean {
  let p = at;
  while (p > 0 && s[p - 1] === "\\") p--;
  return (at - p) % 2 === 1;
}

/** Index of the `]` that closes the `[` at `open` (nesting and backslash escapes respected); -1 = never
 *  closed, -2 = longer than the cap (treated as hostile by the caller). */
function matchBracket(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (i - open > BRACKET_CAP) return -2;
    const c = s[i];
    if (c === "\\") { i++; continue; }
    if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return i;
  }
  return -1;
}

const DEST_CAP = 2048;
/** An embedded picture written plainly: no entity, no escape, no character that could end it early. */
const DATA_IMAGE = /(<?)data:image\/[a-z0-9.+-]+(?:;[a-z0-9=.-]+)*,[A-Za-z0-9+/=%_.~-]*(>?)/iy;

/** Parses the destination of an inline link starting right after `(`; null if it is not one. `rest` is where
 *  the optional title and the closing `)` start. A destination longer than `DEST_CAP` is `truncated`, and the
 *  caller treats it as REMOTE (fail closed): judged by its start it could hide a scheme behind padding that the
 *  URL parser ignores (entities that decode to nothing). */
function inlineDestination(s: string, from: number): { dest: string; rest: number; truncated: boolean } | null {
  let p = from;
  while (p < s.length && /\s/.test(s[p] ?? "")) p++;
  // An embedded picture is longer than the cap. Written plainly (no entity, no escape) up to its end, it is local whatever its length;
  // none of its characters can start another destination, so every character is read once.
  DATA_IMAGE.lastIndex = p;
  const data = /^<?data:/i.test(s.slice(p, p + 6)) ? DATA_IMAGE.exec(s) : null;
  if (data && (data[1] === "<") === (data[2] === ">") && /^[\s)]/.test(s.slice(p + data[0].length, p + data[0].length + 1))) {
    return { dest: data[0].replace(/^<|>$/g, ""), rest: p + data[0].length, truncated: false };
  }
  if (s[p] === "<") {
    const limit = Math.min(s.length, p + DEST_CAP);
    for (let q = p + 1; q < limit; q++) {
      if (s[q] === ">") return { dest: s.slice(p + 1, q), rest: q + 1, truncated: false };
      if (s[q] === "\n") return null;
    }
    return limit === s.length ? null : { dest: s.slice(p + 1, limit), rest: limit, truncated: true };
  }
  let depth = 0;
  const start = p;
  const limit = Math.min(s.length, p + DEST_CAP);
  while (p < limit) {
    const c = s[p];
    if (c === "\\") { p += 2; continue; }
    if (c === undefined || /\s/.test(c)) break;
    if (c === "(") depth++;
    else if (c === ")") { if (depth === 0) break; depth--; }
    p++;
  }
  return { dest: s.slice(start, Math.min(p, limit)), rest: Math.min(p, limit), truncated: p >= limit && limit < s.length };
}

const MAX_NESTING = 50;

/** Index of the first entry of the sorted list that is at least `from`; `Infinity` if there is none. */
function atOrAfter(sorted: readonly number[], from: number): number {
  let low = 0;
  for (let high = sorted.length; low < high;) {
    const mid = (low + high) >> 1;
    if ((sorted[mid] ?? 0) < from) low = mid + 1;
    else high = mid;
  }
  return sorted[low] ?? Infinity;
}

/** "Does a remote destination or label follow `from` in the same paragraph?" Built on the first question: only a
 *  doubtful image asks. */
function remoteAhead(md: string, seen: string, refs: ReadonlyMap<string, string>): (from: number) => boolean {
  let remotes: number[] | null = null;
  const blanks: number[] = [];
  const build = (): number[] => {
    const out: number[] = [];
    for (let p = seen.indexOf("]("); p >= 0; p = seen.indexOf("](", p + 2)) {
      const d = inlineDestination(seen, p + 2);
      if (d && (d.truncated || !isLocalRef(d.dest, true))) out.push(p);
    }
    if (refs.size > 0) for (const m of seen.matchAll(/\[((?:[^[\]\\]|\\[\s\S]){1,999})\]/g)) if (refs.has(normLabel(m[1] ?? ""))) out.push(m.index);
    let line = 0;
    // A copy starts at 0: `matchAll` begins at the `lastIndex` that `lineAt` leaves behind, which was the end of the text.
    for (const m of seen.matchAll(new RegExp(LINE_END))) {
      // Behind four columns a `>` is text and the paragraph goes on, although the line is blank in `seen`.
      if (/^[ \t]*$/.test(seen.slice(line, m.index)) && !/\t *>| {4}>/.test(md.slice(line, m.index))) blanks.push(line);
      line = m.index + m[0].length;
    }
    return out.sort((x, y) => x - y);
  };
  return (from) => atOrAfter(remotes ??= build(), from) < atOrAfter(blanks, from);
}

/** What in an alt text binds tighter than its closing bracket, so that the first `]` need not be the one a renderer
 *  takes: code, HTML and autolinks, math, brackets, Obsidian comments and CriticMarkup, escapes (the `\|` of a table is none). */
const DOUBTFUL_ALT = /[`<${[\]]|%%|\\(?!\|)/;
const WIKI_EMBED = /!\[\[(?:[^\]\n\r`<$\\]|\\\||<[^\]\n\r`<>"'$\\]*>)*\]\]/y;

type ImageVerdict =
  /** `local`: the destination of an inline image, if one was read. */
  | { kind: "keep"; local?: { dest: string; from: number; to: number } }
  /** May load, but where its address ends cannot be told: without its `!` it is a link. */
  | { kind: "drop" }
  /** `from`/`to`: what names the address, the destination as written or the label behind the alt text. */
  | { kind: "remote"; form: "inline" | "reference"; close: number; dest: string; from: number; to: number; rest: number; certain: boolean };

/** The one reading of `![` at `k`. Not a Markdown parser: whatever it cannot read with certainty is `drop` as soon as a
 *  remote address follows in the paragraph (CORE-DATA-04, the principle of {@link neutralizeModelMarkdown}). */
function judgeImage(seen: string, k: number, refs: ReadonlyMap<string, string>, ahead: (from: number) => boolean): ImageVerdict {
  const close = matchBracket(seen, k + 1);
  if (close === -2) return { kind: "drop" };
  const alt = close < 0 ? "" : seen.slice(k + 2, close);
  const certain = close >= 0 && !DOUBTFUL_ALT.test(alt);
  const named = close >= 0 && refs.has(normLabel(alt));
  const after = seen[close + 1];
  let local: { dest: string; from: number; to: number } | undefined;
  if (close >= 0 && after === "(") {
    const d = inlineDestination(seen, close + 2);
    if (d) {
      let from = close + 2;
      while (/\s/.test(seen[from] ?? "")) from++;
      // A destination over the cap is not read to its end, so nothing may take its place.
      if (d.truncated || !isLocalRef(d.dest, true)) return { kind: "remote", form: "inline", close, dest: d.dest, from, to: d.rest, rest: d.rest, certain: certain && !d.truncated && !named };
      local = { dest: d.dest, from, to: d.rest };
    }
  } else if (close >= 0 && after === "[") {
    let end = close + 2;
    while (end < seen.length && seen[end] !== "]") end += seen[end] === "\\" ? 2 : 1;
    if (end >= seen.length) end = -1;
    const label = end < 0 ? "" : seen.slice(close + 2, end);
    const dest = end < 0 ? undefined : refs.get(normLabel(label === "" ? alt : label));
    if (dest !== undefined) return { kind: "remote", form: "reference", close, dest, from: close + 1, to: end + 1, rest: end + 1, certain };
  } else if (close >= 0) {
    const dest = refs.get(normLabel(alt));
    if (dest !== undefined) return { kind: "remote", form: "reference", close, dest, from: close + 1, to: close + 1, rest: close + 1, certain };
  }
  // `![r](no link)` and `![r][unknown]` fall back to the label `r` in some renderers.
  if (close >= 0 && refs.has(normLabel(alt))) return { kind: "drop" };
  WIKI_EMBED.lastIndex = k;
  if (!certain && !WIKI_EMBED.test(seen) && ahead(k)) return { kind: "drop" };
  return local ? { kind: "keep", local } : { kind: "keep" };
}

/** A Markdown image as {@link listMarkdownImages} reads it. */
export interface MarkdownImage {
  /** Index of its `!`. */
  at: number;
  /** `no`: its address is local ({@link isLocalRef}), or nothing remote follows. `yes`: it loads from the network, `read` says
   *  what. `maybe`: it may load, but where its address ends cannot be told; put any character between the `!` and the `[`,
   *  then it is a link (taking the `!` away can join its neighbours to a new image: `![]![r]`). */
  loads: "no" | "yes" | "maybe";
  /** `dest` is the address as written (entities and escapes stay, `<…>` is off), `[from, to)` what gives way to another
   *  one: `inline` the destination, `reference` the label behind the alt text (empty for `![label]`), to be replaced by a
   *  destination in parentheses. `null` if no address was found. */
  read: { form: "inline" | "reference"; dest: string; from: number; to: number } | null;
}

/** The images `![…]` of `markdown` in the order of the text, for a consumer that keeps the picture's place and gives it a
 *  harmless address instead of removing it ({@link neutralizeRemoteResources} removes). An alt text with code, HTML, math,
 *  brackets or escapes is not trusted, such an image is `maybe` if a remote address follows in its paragraph. Not complete:
 *  some forms Obsidian loads are read as `no` or left out ({@link neutralizeRemoteResources}, "Not found").
 *  Code is not recognised: an image inside a code span or a fence is listed too. An entry may lie inside the range of the
 *  one before it. Wiki embeds (`![[…]]`) and HTML are left out. */
export function listMarkdownImages(markdown: string): MarkdownImage[] {
  const seen = withoutQuotes(markdown);
  const refs = remoteReferences(seen);
  const ahead = remoteAhead(markdown, seen, refs);
  const out: MarkdownImage[] = [];
  for (let k = seen.indexOf("!["); k >= 0; k = seen.indexOf("![", k + 2)) {
    const v = judgeImage(seen, k, refs, ahead);
    if (v.kind === "remote") out.push({ at: k, loads: v.certain ? "yes" : "maybe", read: { form: v.form, dest: v.dest, from: v.from, to: v.to } });
    else if (v.kind === "drop") out.push({ at: k, loads: "maybe", read: null });
    else if (v.local) out.push({ at: k, loads: "no", read: { form: "inline", ...v.local } });
  }
  return out;
}

/** One pass over Markdown images, linear in the input. An image inside the alt text of a replaced one is handled
 *  by recursion on the alt text (nesting beyond `MAX_NESTING` loses its `![`). */
function neutralizeImages(s: string, refs?: ReadonlyMap<string, string>, depth = 0): string {
  const seen = withoutQuotes(s);
  const remotes = refs ?? remoteReferences(seen);
  const ahead = remoteAhead(s, seen, remotes);
  let out = "";
  let i = 0;
  // `)` search that remembers "there is none from here on": many unclosed `![a](https://…` stay linear.
  let noCloseFrom = Infinity;
  const findClose = (from: number): number => {
    if (from >= noCloseFrom) return -1;
    const e = s.indexOf(")", from);
    if (e < 0) noCloseFrom = from;
    return e;
  };
  const altOf = (alt: string): string => (depth < MAX_NESTING ? neutralizeImages(alt, remotes, depth + 1) : alt.replace(/!\[/g, "["));
  for (;;) {
    const k = s.indexOf("![", i);
    if (k < 0) return out + s.slice(i);
    out += s.slice(i, k);
    const v = judgeImage(seen, k, remotes, ahead);
    if (v.kind === "remote") {
      const alt = s.slice(k + 2, v.close);
      const end = v.form === "inline" ? findClose(v.rest) : v.to - 1;
      if (end >= 0) {
        out += v.form === "inline" ? `${altOf(alt)} (${v.dest.trim().replace(/^<|>$/g, "")})` : `[${altOf(alt)}]`;
        i = end + 1;
        continue;
      }
    }
    // Read as remote but never closed: no image in this reading, and another one may close it further on, or at a bracket inside the address.
    out += v.kind === "drop" || (v.kind === "remote" && (!v.certain || s.slice(v.from, v.rest).includes(")"))) ? "[" : "![";
    i = k + 2;
  }
}

/** Calls `name(…)` found in `css` (case-insensitive): `fn` gets the text between the parentheses and whether that
 *  text holds another call of the same name, and returns the replacement or null to keep it. Nested parentheses end at
 *  the FIRST `)`; use `matchParen` where they matter. **Linear only because a same-name call inside is never kept:**
 *  `fn` must replace it (fail closed). Kept, the scan would enter it and read its text again for every level — measured
 *  2026-10-10: 64 KB of `url(` took 0.6 s, 152 KB of local `image-set(` 5 s, four times the input sixteen times the time. */
function mapCalls(css: string, names: RegExp, fn: (inner: string, sameInside: boolean) => string | null, nested = false): string {
  const inside = new RegExp(names.source, names.flags.replace("g", ""));
  let out = "";
  let i = 0;
  names.lastIndex = 0;
  for (let m = names.exec(css); m; m = names.exec(css)) {
    const open = m.index + m[0].length;
    const close = nested ? matchParen(css, open) : css.indexOf(")", open);
    if (close < 0) break;
    const inner = css.slice(open, close);
    const rep = fn(inner, inside.test(inner));
    if (rep === null) continue;
    out += css.slice(i, m.index) + rep;
    i = close + 1;
    names.lastIndex = close + 1;
  }
  return out + css.slice(i);
}

/** Index of the `)` that closes a call whose arguments start at `from`; -1 if never closed. */
function matchParen(s: string, from: number): number {
  let depth = 1;
  for (let p = from; p < s.length; p++) {
    const c = s[p];
    if (c === "\\") { p++; continue; }
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return p;
  }
  return -1;
}

/** The character of a CSS escape; `""` for 0 and beyond U+10FFFF. */
function codePoint(n: number): string {
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
}

const unquote = (v: string): string => v.trim().replace(/^(["'])([\s\S]*)\1$/, "$2");

/** CSS escapes resolved in ONE pass (`u\72l(` is `url(`, a backslash before a line break is a continuation and
 *  disappears). One pass on purpose: `\5c` becomes a backslash, and a second pass would take it for the start of the
 *  next escape and eat it (measured 2026-10-10: `url(\5c/evil…)` read as a relative path, the browser reads `//evil…`). */
function unescapeCss(css: string): string {
  return css.replace(/\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|(\r\n|[\n\r\f])|([\s\S]))/g, (_m, hex: string | undefined, nl: string | undefined, ch: string | undefined) =>
    hex !== undefined ? codePoint(parseInt(hex, 16)) : nl !== undefined ? "" : (ch ?? ""));
}

// ---- a CSS gate for the DOM pass ---------------------------------------------------------------------------------
//
// CSS used to be judged here by what its URLs are (local or remote). Two adversarial reviews of the DOM pass, with real
// requests in Chromium, WebKit and Firefox, broke every version of that: a text search 43 times, a hand-written token
// scanner once more (`@function --f(){result:"https://…"}` hands its string over at computation time, so it never stands
// at the call site). A CSS reader that has to understand CSS keeps being one feature behind CSS. So the gate does not
// try: a value that CONTAINS anything which can name or build a resource is not read at all, it is removed.

/** What can name or build a resource in CSS, or hide that: functions that take a URL or build an image, `@import`,
 *  author-defined functions, any backslash (escapes, line continuations) and any comment. `attr()` hands over a URL from
 *  another attribute. Case-insensitive; checked after escapes are resolved. A backslash is checked on the raw text
 *  (`cssLoadsRemote`): after the escapes are resolved none is left. */
export const CSS_RISKY = /url\(|src\(|image-set\(|image\(|cross-fade\(|attr\(|@import|@function|@mixin|@apply|\/\*/i;
/** For an attribute that is not CSS (a free text may say "image(s)" or carry a `\`): only what names a resource. */
export const CSS_RISKY_PLAIN = /url\(|src\(|image-set\(|@import/i;
/** The one thing CSS may hold: a reference to an element of the same document (Mermaid's markers and filters). */
const CSS_FRAGMENT_ONLY = /^\s*url\(\s*#[A-Za-z0-9_-]+\s*\)\s*$/i;

/** For the DOM pass (0.18.0): true when `css` (a `style` attribute, an SVG presentation attribute or the text of a
 *  `<style>`) must be removed as a whole. Fail closed and deliberately blunt: it is true for anything that contains `url(`,
 *  `src(`, `image-set(`, `image(`, `cross-fade(`, `attr(`, `@import`, `@function`/`@mixin`/`@apply`, a backslash or a comment,
 *  whether the target is remote or local — the only exception is a value that is exactly `url(#id)`. **The price:**
 *  a background image or font that model output or a deck sets through CSS disappears, local or not; an image belongs in
 *  an `<img>`. `indirect: false` is for attributes that are not CSS: only `url(`, `src(`, `image-set(` and `@import` count. */
export function cssLoadsRemote(css: string, indirect = true): boolean {
  const resolved = unescapeCss(css);
  if (CSS_FRAGMENT_ONLY.test(resolved)) return false;
  return indirect ? CSS_RISKY.test(resolved) || css.includes("\\") : CSS_RISKY_PLAIN.test(resolved);
}

/** What takes an address in CSS, and the rules that can hand one over. `attr()` alone loads nothing, and a function it could feed is judged itself. */
const CSS_LOADS = /\b(?:url|src|image-set|image|cross-fade)\(|@(?:import|function|mixin|apply)/i;
/** The three forms with an address that CSS can read in one way only: no escape, no line break in a string, nothing next to the string. */
const CSS_REF = /\burl\([\t\n\f\r ]*(?:(?:"([^"\\\n\r\f]*)"|'([^'\\\n\r\f]*)'|([^\s"'()\\]+))[\t\n\f\r ]*)?\)/gi;
const CSS_SET = /\bimage-set\(((?:"[^"\\\n\r\f]*"|'[^'\\\n\r\f]*'|[\w\t\n\f\r .,%-])*)\)/gi;
const CSS_IMPORT = /@import(?=[\t\n\f\r "'])[\w\t\n\f\r ,-]*(?:(?:"([^"\\\n\r\f]*)"|'([^'\\\n\r\f]*)')[\w\t\n\f\r ,-]*)?(?:;|$)/gi;
const CSS_STRING = /"([^"]*)"|'([^']*)'/g;

/** True when `css` surely loads nothing from outside: it names nothing that takes an address, or every one of them stands in a plain form and is local. */
function cssIsLocal(css: string, localSchemes: readonly string[]): boolean {
  if (!CSS_LOADS.test(unescapeCss(css))) return true;
  if (css.includes("\\")) return false;
  const local = (value = ""): boolean => !CSS_LOADS.test(value) && isLocalRef(value, false, false, localSchemes);
  const rest = css
    .replace(CSS_REF, (call: string, dq?: string, sq?: string, bare?: string) => (local(dq ?? sq ?? bare) ? "" : call))
    .replace(CSS_SET, (call: string, inner: string) => ([...inner.matchAll(CSS_STRING)].every((q) => local(q[1] ?? q[2])) ? "" : call))
    .replace(CSS_IMPORT, (rule: string, dq?: string, sq?: string) => (local(dq ?? sq) ? "" : rule));
  return !CSS_LOADS.test(rest);
}

/** CSS without its remote `url()`, `src()`, `image-set()` and `@import`; `null` when it is still not sure to be local then ({@link cssIsLocal}: a
 *  call that is never closed, a comment inside, an address behind a variable). Entities are the caller's job (attribute values), CSS escapes
 *  (`u\72l(`) are resolved here. Returns the input unchanged when it is local. */
function neutralizeCss(css: string, localSchemes: readonly string[] = MARKDOWN_LOCAL_SCHEMES): string | null {
  if (cssIsLocal(css, localSchemes)) return css;
  let out = unescapeCss(css).replace(/@import\b[^;{}]*;?/gi, (m) => {
    const t = /"([^"]*)"|'([^']*)'|url\(([^)]*)\)/i.exec(m);
    const target = t ? unquote(t[1] ?? t[2] ?? t[3] ?? "") : "";
    return isLocalRef(target, false, false, localSchemes) ? m : "";
  });
  out = mapCalls(out, /(?:-webkit-)?image-set\(/gi, (inner, sameInside) => {
    const remote = sameInside || [...inner.matchAll(/["']([^"']*)["']/g)].some((q) => !isLocalRef(q[1] ?? "", false, false, localSchemes));
    return remote ? "none" : null;
  }, true);
  out = mapCalls(out, /\b(?:url|src)\(/gi, (inner, sameInside) => (!sameInside && isLocalRef(unquote(inner), false, false, localSchemes) ? null : "url()"));
  return cssIsLocal(out, localSchemes) ? out : null;
}

// ---- tags ---------------------------------------------------------------------------------------------------------

/** One attribute the way an HTML parser reads it; `from` and `to` are its place in the text. */
interface HtmlAttribute { name: string; value: string; from: number; to: number }
/** The attribute at `lastIndex` by the HTML standard: only five characters are white space, a quote counts only right behind `=`, and a quote that
 *  is never closed reaches to the end. */
const HTML_ATTR = /([\t\n\f\r /]*)(=?[^\t\n\f\r />=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\t\n\f\r >"'][^\t\n\f\r >]*))?)?/y;

/** The attributes of the tag whose name ends at `from`, and its end: behind its `>`, or the end of the text. */
function readTag(s: string, from: number): { attrs: HtmlAttribute[]; end: number; closed: boolean } {
  const attrs: HtmlAttribute[] = [];
  HTML_ATTR.lastIndex = from;
  for (let m = HTML_ATTR.exec(s); m !== null && m[0] !== ""; m = HTML_ATTR.exec(s)) {
    const name = m[2] ?? "";
    if (name !== "") attrs.push({ name: name.toLowerCase(), value: decodeEntities(m[3] ?? m[4] ?? m[5] ?? "", "html"), from: m.index + (m[1] ?? "").length, to: m.index + m[0].length });
    from = m.index + m[0].length;
  }
  return s[from] === ">" ? { attrs, end: from + 1, closed: true } : { attrs, end: s.length, closed: false };
}

/** SVG elements that set an attribute of another one, and where they take the value from. */
const SMIL_TAGS: ReadonlySet<string> = new Set(["set", "animate"]);
const SMIL_VALUES: ReadonlySet<string> = new Set(["to", "from", "by", "values"]);

function tagLoadsRemote(name: string, attrs: readonly HtmlAttribute[]): boolean {
  const strict = DOCUMENT_TAGS.has(name);
  let refresh = false;
  let remote = false;
  for (const { name: attr, value } of attrs) {
    if (LOADING_ATTRS.has(attr) && !isLocalRef(value, false, strict)) remote = true;
    else if (SRCSET_ATTRS.has(attr) && value.split(",").some((part) => !isLocalRef(part.trim().split(/\s+/)[0] ?? "", false))) remote = true;
    else if ((attr === "href" || attr === "xlink:href") && !CLICK_HREF_TAGS.has(name) && !isLocalRef(value, false, strict)) remote = true;
    else if (attr === "http-equiv" && /refresh/i.test(value)) refresh = true;
    // A document of its own inside an attribute.
    else if (attr === "srcdoc" && value.trim() !== "") remote = true;
    else if (SMIL_TAGS.has(name) && SMIL_VALUES.has(attr) && value.split(";").some((part) => !isLocalRef(part, false))) remote = true;
    // Obsidian typesets the content of EVERY element with the class `math` (post processor, 1.15.1), no `$` needed. The
    // content is not judged: the HTML parser can join a command name that the source splits (`\sty</b>le`).
    else if (attr === "class" && (MATH_CLASS.test(value) || DRAWN_CLASS.test(value))) remote = true;
    // `fill`, `mask`, `filter`, … of an SVG element take a `url()` like CSS does.
    else if (attr !== "style" && CSS_RISKY_PLAIN.test(unescapeCss(value)) && !cssIsLocal(value, MARKDOWN_LOCAL_SCHEMES)) remote = true;
  }
  return remote || (name === "meta" && refresh);
}

/** `math` as one whole class name in a decoded `class` value. */
const MATH_CLASS = /(?:^|[\t\n\f\r ])math(?![^\t\n\f\r ])/;
/** The class of a code block that Obsidian or a plugin draws, as a fence of that language gets it. */
const DRAWN_CLASS = /(?:^|[\t\n\f\r ])(?:block-)?language-(?:mermaid|dataview(?:js)?|js-engine)(?![^\t\n\f\r ])/i;

/** How often on average a character may be read as part of a tag ({@link neutralizeTags}). */
const TAG_READS = 8;
/** A quoted text, or a quote without its second half. */
const PAIR_OR_QUOTE = /"[^"]*"|'[^']*'|["']/g;
/** The markers of a quote at the start of a line. */
const QUOTE_MARKS = /^[ \t]*>[ \t>]*/gm;

/** Tags: a tag that loads a remote source on its own has its `<` escaped (the tag stays readable as text); a remote `url()` in a `style` attribute is
 *  cut out and the tag stays, unless the style is not sure to be local then.
 *
 *  Every `<` in front of a name is judged for itself, also inside of what looks like another tag: for a Markdown reader that one can be text and the
 *  next one real. Each is read up to the next `>` (a quote without its second half is a blank), as HTML, and as HTML without the marks of a quote around it, because readers differ. So text is
 *  read more than once, within a budget linear in the input; when it is used up, no `<` in front of a name stays. */
function neutralizeTags(s: string): string {
  const re = /<([a-zA-Z][a-zA-Z0-9:_-]*)([^\t\n\f\r />]*)/g;
  const unquoted = s.replace(QUOTE_MARKS, (marks) => " ".repeat(marks.length));
  let budget = TAG_READS * s.length;
  let gt = 0;
  let out = "";
  let i = 0;
  const replace = (from: number, to: number, by: string): void => {
    out += s.slice(i, from) + by;
    i = to;
    re.lastIndex = to;
  };
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const at = m.index;
    const name = (m[1] ?? "").toLowerCase();
    const from = at + 1 + name.length;
    if (gt !== -1 && gt < from) gt = s.indexOf(">", from);
    const plain = readTag(gt === -1 ? "" : s.slice(from, gt).replace(PAIR_OR_QUOTE, (q) => (q.length > 1 ? q : " ")), 0);
    const html = readTag(s, from);
    const inner = unquoted === s ? html : readTag(unquoted, from);
    // For HTML everything up to a blank, `/` or `>` belongs to the name, so what follows a name like that is read from there as well.
    const tail = (m[2] ?? "").length;
    const behind = tail === 0 ? [] : (unquoted === s ? [s] : [s, unquoted]).map((text) => readTag(text, from + tail));
    budget -= (gt === -1 ? 0 : gt - from) + html.end - at + (inner === html ? 0 : inner.end - at) + tail + behind.reduce((sum, r) => sum + r.end - at, 0);
    if (budget < 0) return out + s.slice(i, at) + s.slice(at).replace(/<(?=[a-zA-Z])/g, "&lt;");
    if (tagLoadsRemote(name, plain.attrs)) {
      replace(at, gt + 1, s.slice(at, gt + 1).replace(/</g, "&lt;"));
    } else if (tagLoadsRemote(name, html.attrs)) {
      const end = html.closed ? html.end : at + 1;
      replace(at, end, s.slice(at, end).replace(/</g, "&lt;"));
    } else if (tagLoadsRemote(name, inner.attrs) || behind.some((r) => tagLoadsRemote(name, r.attrs) || r.attrs.some((a) => a.name === "style" && neutralizeCss(a.value) !== a.value)) || (name === "style" && (!html.closed || html.end !== gt + 1))) {
      replace(at, at + 1, "&lt;");
    } else {
      const styles = html.attrs.filter((a) => a.name === "style").map((a) => ({ ...a, css: neutralizeCss(a.value) }));
      if (styles.some((a) => a.css === null) || (inner !== html && inner.attrs.some((a) => a.name === "style" && neutralizeCss(a.value) !== a.value) && inner.end !== html.end)) {
        replace(at, at + 1, "&lt;");
        continue;
      }
      for (const a of styles) {
        if (a.css === null || a.css === a.value) continue;
        const q = s.slice(a.from, a.to).endsWith("'") ? "'" : '"';
        replace(a.from, a.to, `style=${q}${a.css.split(q).join(q === '"' ? "&quot;" : "&#39;")}${q}`);
      }
      re.lastIndex = Math.max(from, i);
    }
  }
  return out + s.slice(i);
}

const MARKDOWN_ESCAPE = /\\([!-/:-@[-`{-~])/g;

/** What can make a `</style>` text for a reader when the css runs through Markdown: code, a formula, a comment, a link, an escape, or a new line, which can begin any of them. */
const HIDES_STYLE_END = /[`$[\]\\\n\r]|~{3}|%%/;

/** True when every reader ends the css of the style that begins at `at` with the `</style` at `end`: the tag is whole, and the style is an HTML block of its own (at the
 *  margin, behind an empty line) or stays within one line. A tag in the css can end the block earlier, and a line of dashes can end the slide. */
function styleEndIsSure(s: string, at: number, end: number, css: string): boolean {
  if (s.charAt(end + "</style".length) !== ">" || /<[a-z!/?]|^-{3,}\s*$/im.test(css)) return false;
  return at === 0 || /(?:^|\n)\r?\n$/.test(s.slice(Math.max(0, at - 3), at)) || !HIDES_STYLE_END.test(css);
}

/** `<style>` blocks: remote sources in the css between `<style…>` and the next `</style>` are cut out. A block that is not sure to be local then is
 *  text, and so is one that is never closed, or not surely ({@link styleEndIsSure}): its css reaches to the end of the text. In SVG a style holds markup, so its
 *  entities count, and a tag or comment in it can join two halves. */
function neutralizeStyleBlocks(s: string): string {
  const open = /<style(?=[\s/>])[^>]*>/gi;
  const close = /<\/style(?=[\s/>])/gi;
  let out = "";
  let i = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const from = m.index + m[0].length;
    close.lastIndex = from;
    const next = close.exec(s)?.index ?? -1;
    const end = next !== -1 && styleEndIsSure(s, m.index, next, s.slice(from, next)) ? next : -1;
    const css = end === -1 ? s.slice(from) : s.slice(from, end);
    const cut = neutralizeCss(css);
    const joined = cut !== null && /<[a-z!/?]/i.test(cut) && CSS_LOADS.test(unescapeCss(decodeEntities(cut, "html").replace(/<[^>]*>|-->/g, "")));
    // In the middle of a line the css is Markdown first: entities and escapes are resolved there.
    const local = cut !== null && !joined && [cut, cut.replace(MARKDOWN_ESCAPE, "$1")].every((text) => cssIsLocal(decodeEntities(text, "html"), MARKDOWN_LOCAL_SCHEMES));
    if (end === -1) {
      if (local && cut === css) break;
      return out + s.slice(i, m.index) + s.slice(m.index).replace(/<(?=style[\s/>])/gi, "&lt;");
    }
    if (!local) {
      out += `${s.slice(i, m.index)}&lt;`;
      i = m.index + 1;
    } else if (cut !== css) {
      out += s.slice(i, from) + (cut ?? "");
      i = end;
    }
    open.lastIndex = end;
  }
  return out + s.slice(i);
}

// ---- Mermaid: a diagram language that loads on its own ------------------------------------------------------------
//
// Mermaid loads outside any tree a DOM pass could see: `A@{ img: "…" }` (Mermaid ≥ 11.3) runs `new Image().src`,
// `classDef … background:url(…)` and `themeCSS` become CSS, an HTML label becomes markup. Its syntax grows with every
// release, so the predicate does not enumerate forms: a source is a find as soon as it carries anything that can name a
// resource. The price is a diagram shown as text, never a request. Template: slide-deck `mermaidLoads` (0.15.0).
//
// Mermaid also rewrites its source before it reads it (11.16.1: `preprocessDiagram`, `encodeEntities`, DOMPurify, YAML in `@{ … }`). So the
// question is asked of every reading that can come out of that, and a construct whose result cannot be told is a find by itself.

/** An import and any backslash (CSS escapes, `\\host`): always a find. */
const MERMAID_RISKY = /@import|\\/i;
/** The border of a flowchart shape (`[\text\]`, `[/text\]`): the only backslash that is read as what it is. */
const MERMAID_SHAPE = /(\[)\\(?![/\\])|\\(\])/g;
/** What Mermaid makes CSS of: directives, front matter and the lines that style a node. A CSS comment counts only here, an address in either mode. */
const MERMAID_DIRECTIVES = /%%\{[^%]*(?:%(?!%)[^%]*)*%%/g;
const MERMAID_STYLE_LINE = /\b(?:classDef|linkStyle|style)\b/i;
const MERMAID_COMMENT = /\/\*/;
/** CSS functions that take an address (also with whitespace before the parenthesis) and HTML attributes that load. */
const MERMAID_TAKES_ADDRESS = /(?:url|src|image-set|image|cross-fade)\s*\(|\b(?:src|srcset|imagesrcset|srcdoc|href|poster|data|background|lowsrc|dynsrc)\s*=/i;
/** `//` and a scheme that fetches, in the reading of the URL parser (tabs and line breaks do not count). */
const MERMAID_ADDRESS = ((): RegExp => {
  const gap = "(?:[\\t\\n] *)*";
  const word = (letters: string): string => [...letters].join(gap);
  return new RegExp(`/${gap}/|\\b(?:${word("http")}(?:${gap}s)?|${word("ftp")}|${word("ws")}(?:${gap}s)?|${word("file")}|${word("blob")})${gap}:`, "i");
})();
/** The characters Mermaid puts in place of `&#`, `&` and `;` while it works. An ordinary diagram never holds them itself. */
const MERMAID_PLACEHOLDER = /\ufb02\u00b0|\u00b6\u00df/;
/** An entity of HTML or one of Mermaid's own (`#58;`, `#colon;`). */
const MERMAID_ENTITY = /&#?\w+;?|#\w+;/g;
/** Tags that load nothing, with attributes that load nothing: the only ones whose text is not looked at any further. */
const MERMAID_PLAIN_TAG = ((): RegExp => {
  const names = "br|hr|b|i|u|s|em|strong|small|big|sub|sup|code|pre|kbd|mark|del|ins|q|span|div|p|font|center|ul|ol|li|table|tbody|tr|td|th|h[1-6]";
  const value = `"[^"<>&(/]*"|'[^'<>&(/]*'|[\\w#%.-]+`;
  return new RegExp(`<(?:/(?:${names})\\s*|(?:${names})(?:\\s+(?:style|class|color|size|face|align|valign|width|height|id|title)\\s*=\\s*(?:${value}))*\\s*/?)>`, "iy");
})();
/** What an HTML parser or DOMPurify takes out of a text: an end tag without its start, a tag it does not know. */
const MERMAID_DROPPED_TAG = /<\/?[a-z][^<>]*>/gi;
/** The key of a picture, and the only way of writing it that is read: on one line, the value plain or in quotes, and behind it the end or the next key
 *  (YAML reads any other line as part of the value). */
const MERMAID_IMG_KEY = /\bimg(?=["']?\s*:)/gi;
const MERMAID_IMG_PLAIN = /img["']?[ ]*:[ ]*(?:"([^"\t\n]*)"|'([^'\t\n]*)'|([\w./%-]+))(?=\s*(?:[,}]|$)|[ ]*\n\s*["']?\w+["']?[ ]*:\s)/iy;
/** What a renderer takes out of the address of a picture by itself (`sanitizeUrl`, for characters the classes of what cannot be printed). An address that
 *  holds any of it does not count as local. With `u` a pair of surrogates is one character, so an emoji in a file name is none of it. */
const MERMAID_IMG_RESOLVED = /&#|&(?:newline|tab);|%5c|[\p{C}\p{Zl}\p{Zp}\u2000-\u200a]/iu;
/** Where Mermaid takes a value that becomes the address of a picture, and a Markdown image. */
const MERMAID_PICTURE_KEY = /\b(?:img|icon|image|sprite|properties)\b|!\[/i;
/** An address that holds its content itself. */
const MERMAID_DATA = /\bdata\s*:/i;
/** Fields whose value Mermaid resolves by itself (`sanitizeUrl`: entities, percent signs, characters without a width), and what it resolves there.
 *  A diagram with such a field is read only when it holds none of that. */
const MERMAID_RESOLVED_KEY = /\b(?:icon|sprite|properties)\b/i;
const MERMAID_RESOLVED = /&#|&(?:newline|tab);|#\w+;|%[0-9a-f]{2}|[\u00ad\u2000-\u200f\u2028\u2029\u2060-\u2064\ufeff]/i;
/** The only directives Mermaid documents. */
const MERMAID_DIRECTIVE = /\{\s*(?:init|initialize|wrap)\b/y;

/** The source with one kind of line break and the borders of its shapes without a backslash; `breaks` is what counts as a line break. */
const mermaidText = (source: string, breaks: RegExp): string => source.replace(breaks, "\n").replace(MERMAID_SHAPE, "$1$2");

/** The source without its directives and comment lines, the way Mermaid reads it. `null` when a directive does not stand alone on its lines, is not
 *  closed, is unknown or holds a comment: then the caller treats the diagram as loading. */
function withoutDirectives(source: string): string | null {
  let out = "";
  let from = 0;
  for (let at = source.indexOf("%%{"); at !== -1; at = source.indexOf("%%{", from)) {
    const close = source.indexOf("%%", at + 3);
    MERMAID_DIRECTIVE.lastIndex = at + 2;
    if (close === -1 || source[close - 1] !== "}" || !MERMAID_DIRECTIVE.test(source)) return null;
    const lineStart = source.lastIndexOf("\n", at) + 1;
    const next = source.indexOf("\n", close);
    const lineEnd = next === -1 ? source.length : next;
    if (lineStart < from || source.slice(lineStart, at).trim() !== "" || source.slice(close + 2, lineEnd).trim() !== "") return null;
    out += source.slice(from, at);
    from = lineEnd;
  }
  return (out + source.slice(from)).split("\n").filter((line) => !line.trimStart().startsWith("%%")).join("\n");
}

/** True for a tag with an attribute that is not {@link MERMAID_PLAIN_TAG}, and for a comment or declaration. A name in angle brackets
 *  (`List<int>`, `<<interface>>`) is none. */
function hasLoadingTag(text: string): boolean {
  let equals = 0;
  let closing = 0;
  for (const m of text.matchAll(/<(?=[a-z!/?])/gi)) {
    MERMAID_PLAIN_TAG.lastIndex = m.index;
    if (MERMAID_PLAIN_TAG.test(text)) continue;
    if (!/[a-z]/i.test(text.charAt(m.index + 1))) return true;
    if (equals !== -1 && equals < m.index) equals = text.indexOf("=", m.index);
    if (closing !== -1 && closing < m.index) closing = text.indexOf(">", m.index);
    if (equals !== -1 && (closing === -1 || equals < closing)) return true;
  }
  return false;
}

/** The source with its entities resolved, `null` when that yields new ones: nobody writes a diagram that way. */
function mermaidDecoded(text: string): string | null {
  const once = (from: string): string => from.replace(MERMAID_ENTITY, (ref) => {
    const html = ref.startsWith("&") ? ref : `&${/^#\d/.test(ref) ? ref : ref.slice(1)}`;
    const char = decodeEntities(html, "html");
    return char === html ? ref : char;
  });
  const out = once(text);
  return out !== text && once(out) !== out ? null : out;
}

const hasControl = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 32 && code !== 9 && code !== 10) || (code > 126 && code < 160)) return true;
  }
  return false;
};

/** The directives, the front matter and the style lines of a source ({@link MERMAID_STYLE_LINE}); `cut` is the source without its directives. */
function mermaidSettings(text: string, cut: string): string {
  const lines = cut.split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  const last = (lines[first] ?? "").trim() === "---" ? lines.map((line) => line.trim()).lastIndexOf("---") : -1;
  return [...text.match(MERMAID_DIRECTIVES) ?? [], ...lines.filter((line, i) => i <= last || MERMAID_STYLE_LINE.test(line))].join("\n");
}

/** Every text Mermaid can make of `texts`: as written, with entities resolved, without the tags a sanitizer drops. `null` when that cannot be told. */
function mermaidReadings(...texts: string[]): string[] | null {
  const readings = new Set<string>();
  for (const read of new Set(texts)) {
    const decoded = mermaidDecoded(read);
    if (decoded === null) return null;
    readings.add(read).add(decoded).add(decoded.replace(MERMAID_DROPPED_TAG, ""));
  }
  return [...readings];
}

const oneHolds = (readings: readonly string[], what: RegExp): boolean => readings.some((reading) => what.test(reading));

/** The pictures of a source in which `\n` is still two characters: a renderer may take both out of an address. */
function pictureLoadsUnbroken(source: string): boolean {
  if (!source.includes("\\n")) return false;
  const text = mermaidText(source, /\r\n?/g);
  const cut = withoutDirectives(text);
  const readings = cut === null ? null : mermaidReadings(text, cut);
  return readings === null || readings.some(pictureLoads);
}

/** What counts wherever it stands and in either mode. */
function carriesResource(text: string): boolean {
  return hasLoadingTag(text) || pictureLoads(text);
}

/** True for a field `img` whose value is not surely local. */
function pictureLoads(text: string): boolean {
  for (const m of text.matchAll(MERMAID_IMG_KEY)) {
    MERMAID_IMG_PLAIN.lastIndex = m.index;
    const value = MERMAID_IMG_PLAIN.exec(text);
    if (value === null || MERMAID_IMG_RESOLVED.test(value[0]) || !isLocalRef(value[1] ?? value[2] ?? value[3] ?? "", false)) return true;
  }
  return false;
}

export interface MermaidLoadsOptions {
  /** An address that Mermaid only shows or links (in a label, behind `click`) does not count, as long as the source holds nothing that takes one, and
   *  the name of something that takes one (`getUrl()`, `image()`) does not count without an address. For a consumer that draws the diagrams of a
   *  note and wants to keep the harmless ones. Default `false`: an address counts, and so does such a name. */
  links?: boolean;
  /** For a caller who draws the diagram under a guard of its own on MathJax: the backslash of a TeX command inside `$$…$$` does not count.
   *  Addresses, tags and pictures count as before. A source with front matter, a directive or shape metadata is read as without the option,
   *  and so is every style line. Default `false`. */
  guardedMath?: boolean;
}

/** A formula in a label, on one line. Never across a quote: two quoted `$$` would make a formula of everything between them. */
const MERMAID_MATH = /\$\$(?:[^$\n"]|\$(?![$"]))*\$\$/g;
/** A backslash in front of what TeX reads as a command. In front of a digit it stays: that is how CSS and YAML spell another character. */
const MERMAID_MATH_COMMAND = /\\(?=[A-Za-z,;:!{}|\\ ])/g;

/** `source` without the backslashes of the TeX commands in its formulas ({@link MermaidLoadsOptions.guardedMath}). Only the backslash check
 *  reads this; everything that looks for an address reads the source as written. */
function withoutMathCommands(source: string): string {
  if (/^\s*---/.test(source) || source.includes("%%{") || source.includes("@{")) return source;
  return source.split("\n").map((line) => (MERMAID_STYLE_LINE.test(line) ? line : line.replace(MERMAID_MATH, (span) => span.replace(MERMAID_MATH_COMMAND, "")))).join("\n");
}

/** True when a Mermaid source may load something from outside. It is the other way round than a list of dangerous forms: `false` only for a source
 *  in which no reading Mermaid can make of it holds an address or anything else that loads; in doubt it is `true`. An `img:` value counts as local
 *  only by the module's positive list ({@link isLocalRef}: relative, `data:`, `app:`, after entities, backslashes, tabs and
 *  control characters are resolved). Exported so a consumer that renders Mermaid itself (slide-deck's second pass) asks
 *  the same question as {@link neutralizeRemoteResources}. Linear in the input. */
export function mermaidLoadsRemote(source: string, opts: MermaidLoadsOptions = {}): boolean {
  // `\n` is how a label breaks its line, in YAML and JSON it is a real line break: it is read as one.
  const text = mermaidText(source, /\r\n?|\\n/g);
  const cut = withoutDirectives(text);
  if (cut === null || hasControl(text) || MERMAID_PLACEHOLDER.test(text) || (MERMAID_RESOLVED_KEY.test(cut) && MERMAID_RESOLVED.test(cut))) return true;
  const all = mermaidReadings(text, cut);
  const settings = mermaidReadings(mermaidSettings(text, cut));
  if (all === null || settings === null || all.some(carriesResource) || oneHolds(settings, MERMAID_COMMENT) || pictureLoadsUnbroken(source)) return true;
  const written = opts.guardedMath === true ? mermaidReadings(mermaidText(withoutMathCommands(source), /\r\n?|\\n/g)) : all;
  if (written === null || oneHolds(written, MERMAID_RISKY)) return true;
  // The readings are judged together: the address may show in one of them and what takes it in another. Behind a slash `\n` can be a second slash.
  const address = oneHolds(all, MERMAID_ADDRESS) || /[/\\]\\n/.test(source);
  // What takes an address is looked for without the backslashes of formulas too: CSS reads `u\rl(` as `url(`.
  const takes = oneHolds(all, MERMAID_TAKES_ADDRESS) || oneHolds(written, MERMAID_TAKES_ADDRESS);
  if (opts.links !== true) return address || takes;
  return (address && (takes || oneHolds(all, MERMAID_PICTURE_KEY) || oneHolds(settings, MERMAID_ADDRESS))) || (takes && oneHolds(all, MERMAID_DATA));
}

// Why the two fence readings of this file (`FENCE_WORD`, and `MERMAID_OPEN` with `closesFence` below) are not `fences.ts` `listFences`
// (decided 2026-11-15 with the scanner, kept on purpose): this is a security guard that must see every fence a renderer sees, and
// `listFences` reads FLAT text (at most 3 columns of indent, no `>` or list marker before the fence, no lone CR as a line break). Measured in
// tests/fences-scanner.test.ts ("the fence readings kept in safe-markdown.ts and heading-title.ts"): a Mermaid fence in a quote, in a list item,
// indented by 5 spaces or ended by a lone CR is disarmed here and invisible to `listFences`. `FENCE_WORD` is no scan at all: it matches
// an opening line anywhere, also inside another fence. A switch would also make this module import fences.ts, and every consumer that vendors
// safe-markdown.ts alone (consumers.json) would have to vendor a second file.
/** Opening line of a Mermaid fence: any run of indentation, `>` and list markers, then the fence and the info `mermaid`
 *  (case-insensitive, nothing word-like after it). Each prefix character matches exactly one alternative: linear per line. */
const MERMAID_OPEN = /^((?:[ \t>]|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))*)(`{3,}|~{3,})([ \t]*)(mermaid)(?![\w-])/i;
/** What {@link MERMAID_OPEN} accepts in front of the fence. */
const PLAIN_PREFIX = /^(?:[ \t>]|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))*$/;
const FENCE_LINE = /^([ \t>]*)(`{3,}|~{3,})[ \t]*$/;
/** CommonMark line endings: `\n`, `\r\n` and a lone `\r` (markdown-it and Obsidian treat a lone `\r` as a break too;
 *  measured 2026-10-10 against markdown-it 14.3.2: splitting at `\n` only missed every fence after the first line). */
const LINE_END = /\r\n?|\n/g;

/** [end of the line's content, start of the next line] for the line starting at `from`. */
function lineAt(md: string, from: number): [number, number] {
  LINE_END.lastIndex = from;
  const m = LINE_END.exec(md);
  return m ? [m.index, m.index + m[0].length] : [md.length, md.length];
}

const countQuotes = (prefix: string): number => prefix.split(">").length - 1;

/** A closing line for a fence opened with `quotes` levels of `>`, fence character `ch` and length `len`. Strict on
 *  purpose: a line that closes here closes in every CommonMark reading (same quote depth, at most three spaces after the
 *  last `>` plus its optional space, no tab, the same character at least as often, nothing after it). A renderer that
 *  closes LATER than this would show content the predicate never read; one that closes earlier only costs a diagram. */
function closesFence(line: string, quotes: number, ch: string, len: number): boolean {
  const m = FENCE_LINE.exec(line);
  if (!m || (m[2] ?? "")[0] !== ch || (m[2] ?? "").length < len) return false;
  const prefix = m[1] ?? "";
  if (countQuotes(prefix) !== quotes) return false;
  const tail = prefix.slice(prefix.lastIndexOf(">") + 1);
  return !tail.includes("\t") && tail.length <= (quotes > 0 ? 4 : 3);
}

/** Fences of a language that another plugin draws (Dataview, JS Engine) get the language `text`, wherever they stand and however the name is written.
 *  Where a Mermaid fence behind anything but {@link PLAIN_PREFIX} ends cannot be told, so it becomes `text` as soon as anything in the whole text
 *  could load something; the plain ones are read by {@link disarmMermaidFences}. */
function disarmFenceWords(md: string): string {
  let risky: boolean | undefined;
  let line = 0;
  let next = lineAt(md, 0)[1];
  let read = -1;
  return md.replace(FENCE_WORD, (all, fence: string, gap: string, word: string | undefined, at: number) => {
    while (next <= at) {
      line = next;
      next = lineAt(md, line)[1];
    }
    // Only the first fence of a line can be a plain one, so every line is read once.
    const first = read !== line;
    read = line;
    if (word === undefined) return all;
    const name = decodeEntities(word.replace(/\\([!-/:-@[-`{-~])/g, "$1"), "html");
    const m = DRAWN_LANGUAGE.exec(name);
    if (m === null) return all;
    if (m[1] === undefined && ((first && name === word && PLAIN_PREFIX.test(md.slice(line, at))) || !(risky ??= mermaidLoadsRemote(md)))) return all;
    return `${fence}${gap}text${name === word ? word.slice(m[0].length) : ""}`;
  });
}

/** Mermaid fences whose source may load something get the info `text`: the source stays readable, the diagram goes.
 *  One pass over the lines; an unclosed fence runs to the end of the text (CommonMark), so the scan stops there. Where a second opening line
 *  stands inside a fence, renderers differ on where the first one ends: both become `text` as soon as anything in the whole text may load. */
function disarmMermaidFences(md: string): string {
  let risky: boolean | undefined;
  let out = "";
  let i = 0;
  let pos = 0;
  const disarm = (infoAt: number): void => { out += md.slice(i, infoAt) + "text"; i = infoAt + 7; };
  while (pos < md.length) {
    const [eol, next] = lineAt(md, pos);
    const m = MERMAID_OPEN.exec(md.slice(pos, eol));
    if (!m) { pos = next; continue; }
    const fence = m[2] ?? "";
    const quotes = countQuotes(m[1] ?? "");
    const infoAt = pos + (m[1] ?? "").length + fence.length + (m[3] ?? "").length;
    const inside: number[] = [];
    let close = md.length;
    let after = md.length;
    for (let p = next; p < md.length;) {
      const [e, n] = lineAt(md, p);
      const line = md.slice(p, e);
      if (closesFence(line, quotes, fence[0] ?? "", fence.length)) { close = p; after = n; break; }
      const open = MERMAID_OPEN.exec(line);
      if (open) inside.push(p + open[0].length - 7);
      p = n;
    }
    const loads = mermaidLoadsRemote(md.slice(infoAt + 7, close));
    if (inside.length > 0 && (loads || (risky ??= mermaidLoadsRemote(md)))) for (const at of [infoAt, ...inside]) disarm(at);
    else if (loads) disarm(infoAt);
    pos = after;
  }
  return out + md.slice(i);
}

/** Narrower variant of {@link neutralizeModelMarkdown} for consumers that render model Markdown WITH
 *  fences, HTML comments and directives (slide decks: Mermaid and code fences, `<!-- layout -->`) and so
 *  cannot take the removal strategy. It disarms what loads a remote source or runs an external processor
 *  without a click, and it works from a POSITIVE list for sources: only relative paths, `data:` and `app:`
 *  count as local; any other scheme or a protocol-relative `//` is remote. Entities, Markdown backslash
 *  escapes, backslash-as-slash, tabs/newlines/control characters and CSS escapes are resolved BEFORE the check.
 *  - Markdown images `![alt](dest)` with a remote destination become text (`alt (dest)`); reference images
 *    whose definition is remote become `[alt]`; nested and bracket-heavy alt texts are scanned, an alt text
 *    longer than 4000 characters is no longer treated as an image. An image that cannot be read with certainty (code, HTML,
 *    math or brackets in the alt text) loses its `!` if a remote address follows in its paragraph.
 *  - Any HTML tag with a remote `src`, `srcset`, `poster`, `data`, `background`, a remote `href` on `link`/`image`/`use`/`feImage`/`base`/`script`,
 *    a remote `url()` in any attribute (`fill`, `mask`, … of SVG), a `srcdoc`, an animation that sets a remote address, or a `meta` refresh has its `<`
 *    escaped to `&lt;`. For tags that embed or run a document (`iframe`, `frame`, `object`, `embed`, `script`, `link`, `base`) even
 *    `data:` and `app:` are not local (a `data:text/html` frame runs script), only a plain relative path is. Every tag is judged for itself, wherever
 *    it begins, and its attributes are read as an HTML parser reads them ({@link neutralizeTags}). Reference definitions inside quotes and lists
 *    count (CommonMark allows them there).
 *  - Remote `url()`, `src()`, `image-set()` and `@import` in `style` attributes and `<style>` blocks are cut out. CSS stays only when it is sure to be
 *    local then: it names nothing that takes an address, or every one stands closed, in a plain form and with a local target. In doubt the tag is text.
 *  - Measured against Obsidian's own reader (1.16.2), markdown-it, commonmark and marked, and with real requests in Chromium behind Obsidian's sanitizer.
 *  - Math: with a MathJax trigger anywhere in the text, every `$` becomes "＄" (module header, residual risk 3). A tag with the
 *    class `math` has its `<` escaped, whatever it holds: Obsidian typesets such an element without any `$`. So has a tag with the class of a
 *    drawn code block (`language-mermaid` and the languages below).
 *  - Fences with the language `dataview`, `dataviewjs` or `js-engine` get the language `text`, wherever in a line they
 *    stand, backtick or tilde, the name written plainly or with entities and escapes.
 *  - Mermaid fences whose source may load something ({@link mermaidLoadsRemote}: everything but a source that surely
 *    gets by without an address; in doubt it counts as loading) get the language
 *    `text`: the source stays readable, the diagram is not drawn. Mermaid loads outside any tree (`new Image()` for
 *    `A@{ img: … }`), so no pass over the rendered DOM can catch it — this is the only layer that sees it.
 *  Left alone: every other fence, HTML comments and directives, `![[…]]` embeds, `data:`/`app:` and relative
 *  sources, links, plain `<…>` text, math without a trigger — a deck stays byte-identical. Idempotent: the rules run until a whole pass changes
 *  nothing; a text that is still changing after {@link MAX_PASSES} passes goes through {@link neutralizeModelMarkdown}.
 *
 *  Limits: (1) **A clickable link stays** (`[x](https://…)`, `<a href>`); a restored secret in a link URL is
 *  a documented residual risk, not an automatic leak. (2) Fences are parsed only to find Mermaid diagrams, and strictly:
 *  a line closes a Mermaid fence only where every CommonMark reading closes it (same `>` depth, at most three spaces, no
 *  tab, the same character at least as often, nothing after it); a renderer that closes later than CommonMark would draw
 *  lines the predicate never read. All other rules also apply inside code fences, which only changes example text (with
 *  {@link RemoteTextOptions.keepCode} not in a block that every reader sees alike); a Mermaid example inside a longer fence is judged too. (3) Inline `$=` Dataview expressions and other plugin syntaxes
 *  are not handled. (4) A renderer quirk this list does not know (a new URL-loading attribute) is not
 *  covered; the list is deliberately about what a browser loads on its own. (5) It reads text, and each renderer builds its own tree from it. For
 *  anything that is rendered here, use `neutralizeRemoteResourcesInTree` from `web/remote-resources` on the parsed, inert tree as well. */
export function neutralizeRemoteResources(markdown: string, opts: RemoteTextOptions = {}): string {
  const { text, settled } = settle(markdown);
  if (settled && text === markdown) return markdown;
  const kept = opts.keepCode === true ? withCodeKept(markdown) : null;
  // Still changing: nested deeper than anything a person writes. Fail closed with the removal strategy.
  return kept ?? (settled ? text : neutralizeModelMarkdown(text));
}

export interface RemoteTextOptions {
  /** Code blocks whose reading is beyond doubt come out character by character ({@link sureCodeBlocks}, {@link SHOWN_LANGUAGE}); every other one is read
   *  like the rest. Only for a whole text that begins outside of every block, behind a blank line or at the start of the note: a piece of a text cannot
   *  tell what it stands in. Default `false`. */
  keepCode?: boolean;
}

const MAX_PASSES = 8;

/** The rules until a whole pass changes nothing; `settled` is false for a text that is still changing after {@link MAX_PASSES} passes. */
function settle(markdown: string): { text: string; settled: boolean } {
  let text = markdown;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = remoteResourcesPass(text);
    if (next === text) return { text, settled: true };
    text = next;
  }
  return { text, settled: false };
}

/** Languages whose block shows its text and nothing else. A list of what is known, because any plugin may draw a language of its own. */
const SHOWN_LANGUAGE = new RegExp(`^(?:${[
  "text|txt|plain|plaintext|console|output|log|diff|patch|md|markdown|html|htm|xhtml|xml|css|scss|sass|less|js|javascript|mjs|cjs|jsx|ts|typescript|tsx|vue|svelte|astro",
  "py|python|rb|ruby|php|perl|lua|r|java|kotlin|scala|groovy|swift|dart|go|rust|rs|c|h|cpp|c\\+\\+|cs|csharp|c#|fsharp|vb|elixir|erlang|haskell|clojure|sql|graphql",
  "bash|sh|shell|zsh|fish|powershell|ps1|bat|cmd|yaml|yml|toml|ini|conf|nginx|apache|dockerfile|docker|makefile|handlebars|hbs|ejs|jinja|jinja2|twig|liquid|erb|pug",
].join("|")})$`, "i");
/** A code fence at the margin with nothing but the name of a language behind it. */
const MARGIN_FENCE = /^(`{3,}|~{3,})([a-z][\w+#.-]*)?[ \t]*$/i;
/** What may open something that runs over several lines, or make two readers disagree on where a block ends. */
const DOUBT_OUTSIDE = /`{3}|~{3}|<[a-z/!?]|\$\$|%%/i;
const DOUBT_IN_CODE = /`{3}|~{3}|\$\$|%%/;
/** Lines that hold such a mark and are closed in themselves: a comment on one line, an empty page break. */
const CLOSED_LINE = /^(?:%%[^%`~<$]*%%|<div style="[\w:; -]*"><\/div>)$/;
/** A line that belongs to a container or may open one: indent, quote, list item, footnote, definition. */
const IN_CONTAINER = /^(?:[ \t]|>|[-+*](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|\[)/;
/** A line that may begin a definition (`[name]: address "title"`): Obsidian reads one on over empty lines, into a code block too. A label that is
 *  closed on its line and has no colon behind it is none. */
const OPEN_LABEL = /^(?:[ \t>]|[-+*][ \t]|\d{1,9}[.)][ \t])*\[(?!(?:[^[\]\\]|\[[^[\]\\]*\])*\](?!:))/;
/** A line that cuts a note into slides for some readers, wherever it stands. */
const SLIDE_BREAK = /^[ \t]*(?:-[ \t]*){2,}$/m;
/** Characters that end a line, or vanish, for some readers only. */
const ODD_CHARACTER = /[^\P{Cc}\t\n\r]|[\p{Zl}\p{Zp}\ufeff]|\r(?!\n)/u;
/** A first line that a plugin may take for an expression to work out. */
const EXPRESSION = /^\s*\$?=/;

interface CodeBlock {
  /** The lines between the fences, without the last line ending. */
  from: number;
  to: number;
  /** Whether they may stay as they are. */
  shown: boolean;
}

/** The code blocks that every reader sees alike, from the start of the text up to the first line that leaves a doubt. Strict on purpose, a block too few only
 *  changes example text, one too many would load: fence at the margin, an empty line in front and behind, in front of that no container, no HTML, no formula and
 *  no comment, closed by the very same fence. */
function sureCodeBlocks(md: string): CodeBlock[] {
  const out: CodeBlock[] = [];
  if (ODD_CHARACTER.test(md) || /^\s*---/.test(md)) return out;
  let fresh = true; // an empty line (or the start of the text) stands in front
  let plain = true; // no line of the paragraph in front belongs to a container
  for (let pos = 0; pos < md.length;) {
    const [eol, next] = lineAt(md, pos);
    const line = md.slice(pos, eol);
    pos = next;
    if (line === "") { fresh = true; continue; }
    const open = fresh && plain ? MARGIN_FENCE.exec(line) : null;
    if (!open) {
      if (OPEN_LABEL.test(line)) return out;
      if (DOUBT_OUTSIDE.test(line) && !(fresh && CLOSED_LINE.test(line) && emptyAt(md, pos))) return out;
      plain = (fresh || plain) && !IN_CONTAINER.test(line);
      fresh = false;
      continue;
    }
    const fence = open[1] ?? "";
    const from = pos;
    let to = pos;
    for (;;) {
      if (pos >= md.length) return out;
      const [end, after] = lineAt(md, pos);
      const inner = md.slice(pos, end);
      pos = after;
      if (inner.startsWith(fence) && /^[ \t]*$/.test(inner.slice(fence.length))) break;
      if (DOUBT_IN_CODE.test(inner)) return out;
      to = end;
    }
    if (!emptyAt(md, pos)) return out;
    const body = md.slice(from, to);
    const quiet = !SLIDE_BREAK.test(body) && !EXPRESSION.test(body) && remoteReferences(withoutQuotes(body)).size === 0;
    out.push({ from, to, shown: body !== "" && SHOWN_LANGUAGE.test(open[2] ?? "text") && quiet });
  }
  return out;
}

/** Whether an empty line follows (or nothing). One with a blank in it does not count: in Obsidian an HTML block goes on behind it. */
const emptyAt = (md: string, from: number): boolean => lineAt(md, from)[0] === from;

/** Stands for the lines of a kept block while the rules read the rest. */
const KEPT = "code";

/** The rules for everything but the blocks that may stay. The result counts only if the same blocks stand in it, read anew: a rule may change what stands in
 *  front of one. `null` where none stays or the reading has changed. */
function withCodeKept(markdown: string): string | null {
  const blocks = sureCodeBlocks(markdown);
  let masked = "";
  let at = 0;
  for (const b of blocks) if (b.shown) { masked += markdown.slice(at, b.from) + KEPT; at = b.to; }
  if (at === 0) return null;
  const { text: safe, settled } = settle(masked + markdown.slice(at));
  if (!settled) return null;
  const again = sureCodeBlocks(safe);
  let out = "";
  at = 0;
  for (const [i, b] of blocks.entries()) {
    if (!b.shown) continue;
    const a = again[i];
    if (a === undefined || !a.shown || safe.slice(a.from, a.to) !== KEPT) return null;
    out += safe.slice(at, a.from) + markdown.slice(b.from, b.to);
    at = a.to;
  }
  return out + safe.slice(at);
}

/** Every rule once. **A rule can build what an earlier one removes**, so only a text that a whole pass leaves unchanged is
 *  finished (until 0.121.0 only the image rule was repeated): `![dataviewjs](https://…)` after three backticks became a
 *  `dataviewjs` fence, cutting an `@import` or resolving CSS escapes assembled `</style><img src=…>` or a Markdown image,
 *  and nine layers of `![` outlasted the image loop. */
function remoteResourcesPass(markdown: string): string {
  const s = disarmMermaidFences(disarmFenceWords(markdown));
  return disarmMath(neutralizeStyleBlocks(neutralizeTags(neutralizeImages(s))));
}
