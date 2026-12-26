// vendored from code-kit@0.149.2, src/ts/pure/decode-entities.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Turns character references (`&amp;`, `&#228;`, `&#xE4;`) back into characters, read as **XML** or as a **browser** reads HTML.
 *
 *  Origin: four decoders for one job: svg-studio `src/core/elements.ts` (XML), health-vitals `src/core/xml-tokenizer.ts` (five names, no numeric
 *  references, so `&#228;` stayed in a source name), hypertext-exporter `src/core/final-check.ts` (export check) and the private one in
 *  `pure/safe-markdown`. Welle 47, 2026-12-13.
 *
 *  The two modes are the two questions the copies asked; every other difference between them had no reason and is gone.
 *  - `"xml"` (default): what an XML document means. The five predefined names, case sensitive, and numeric references; the `;` is required;
 *    a reference to something that is not a character (0, a surrogate, above U+10FFFF) stays as written.
 *  - `"html"`: what a browser could make of it, for a **check** that must not be fooled (`&#104ttps://` is `https://`). The names that give an
 *    ASCII character, their case ignored; the `;` is optional; 0, a surrogate and code points above U+10FFFF become U+FFFD, as the HTML
 *    specification says (dropping them made `fi&#0;le:` read as `file:`). It reads more than a browser does on purpose: a real browser
 *    resolves only a few legacy names without `;`, and `&hyphen;`/`&dash;` are U+2010 there, not `-`.
 *
 *  Not an HTML entity decoder for display: `&nbsp;`, `&uuml;` and the rest of HTML's two thousand names stay as written in both modes.
 *  One pass (`&amp;lt;` gives `&lt;`), pure, no import, linear in the input (tested with hostile runs). In `"html"` a number is read up to 8
 *  decimal or 6 hexadecimal digits after its leading zeros; what is longer is no ASCII character in any case. */

export type EntityMode = "xml" | "html";

const XML_NAMES: ReadonlyMap<string, string> = new Map([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"]]);

// A Map, not an object literal: `&constructor;` must not find `Object.prototype.constructor`.
const HTML_NAMES: ReadonlyMap<string, string> = new Map(Object.entries({
  tab: "\t", newline: "\n", excl: "!", quot: '"', num: "#", dollar: "$", percnt: "%", amp: "&", apos: "'", lpar: "(", rpar: ")", ast: "*",
  plus: "+", comma: ",", period: ".", sol: "/", colon: ":", semi: ";", lt: "<", equals: "=", gt: ">", quest: "?", commat: "@",
  lsqb: "[", lbrack: "[", bsol: "\\", rsqb: "]", rbrack: "]", hat: "^", lowbar: "_", grave: "`", lcub: "{", lbrace: "{", verbar: "|",
  vert: "|", rcub: "}", rbrace: "}", hyphen: "-", dash: "-",
}));

// The digit caps matter only without a `;`: with one, a longer number does not match at all (XML keeps it).
const REFERENCE = /&(?:#0*(\d{1,8})|#[xX]0*([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,10}))(;?)/g;

/** Resolves the character references in `text`; what is not one stays as written. See the module header for the two modes. */
export function decodeEntities(text: string, mode: EntityMode = "xml"): string {
  const html = mode === "html";
  return text.replace(REFERENCE, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined, semi: string) => {
    if (!html && semi === "") return whole;
    if (name !== undefined) return (html ? HTML_NAMES.get(name.toLowerCase()) : XML_NAMES.get(name)) ?? whole;
    const code = dec !== undefined ? Number(dec) : parseInt(hex ?? "", 16);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return html ? "\ufffd" : whole;
    return String.fromCodePoint(code);
  });
}
