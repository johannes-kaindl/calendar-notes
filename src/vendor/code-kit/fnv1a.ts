// vendored from code-kit@0.148.2, src/ts/pure/fnv1a.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Origin: new in code-kit (Welle 38, divergence run 2026-11-25, task "Textprüfsumme FNV-1a"). Five plugins and one kit module wrote the same
// loop: vault-crews `src/core/collectors.ts:16` (`fnv1a`, the best copy), llm-lab `src/core/record.ts:29` (`hashPrompt`), wikijs-maintainer
// `src/core/paths.ts:122` (`snapshotFileName`), obsidian-transmute `src/core/vault/snapshot.ts:32` and settings-assistant
// `src/core/snapshot.ts:23` (`hashText`, the length in front), and code-kit's own `pure/probe-core.ts` (`probeRank`).
//
// THIS IS A DATA CONTRACT. The carriers store the value (snapshot file names, snapshot manifests, run records), so this file computes
// bit for bit what their loops compute, and a test holds a copy of each loop against it:
// - 32 bit, offset basis 0x811c9dc5, prime 0x01000193, multiplication by `Math.imul` (the low 32 bits of the product, as the reference does
//   in unsigned arithmetic; where a carrier shifts `>>> 0` inside the loop or only at the end makes no difference).
// - Over UTF-16 CODE UNITS (`charCodeAt`), each unit XORed in whole. For ASCII that is the reference FNV-1a over the bytes; for any other
//   text it is NOT the FNV-1a of the UTF-8 bytes (`"ä"` is one unit 0xE4 here, two bytes 0xC3 0xA4 there). Every carrier hashes code
//   units, so that is the contract; no carrier needs the byte variant, so there is none.
// - Output: the number (unsigned, 0 … 2^32 - 1), or 8 lower-case hex digits with leading zeros; `withLength` puts the text length in hex and
//   a `-` in front (`"1f-0a3c…"`), the form transmute and settings-assistant store.
//
// Not covered, each with its reason: djb2 (vault-rag integrator, which stores the value with every proposal, and yijing-oracle, which picks
// the image scene of a question with it) is its own function with its own values, `pure/djb2`; and
// the "times 31" of diachronic `src/core/review-vm.ts:131` (code points, modulo 6 for the colour of an author; another hash recolours
// every author). They are other functions with other values, not a drift of this one.
//
// Not a cryptographic hash: it tells texts apart, it does not protect them. Linear in the length.

const OFFSET_BASIS = 0x811c9dc5;
const PRIME = 0x01000193;

/** FNV-1a, 32 bit, over the UTF-16 code units of `text`, as an unsigned number. */
export function fnv1a32(text: string): number {
  let h = OFFSET_BASIS;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, PRIME);
  }
  return h >>> 0;
}

export interface Fnv1aHexOptions {
  /** Put the length of `text` (code units, hex) and a `-` in front, as transmute and settings-assistant store it. */
  withLength?: boolean;
}

/** `fnv1a32(text)` as 8 lower-case hex digits with leading zeros; with `withLength`, `<length in hex>-<8 hex digits>`. */
export function fnv1a32Hex(text: string, options: Fnv1aHexOptions = {}): string {
  const hex = fnv1a32(text).toString(16).padStart(8, "0");
  return options.withLength === true ? `${text.length.toString(16)}-${hex}` : hex;
}
