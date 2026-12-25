// vendored from code-kit@0.145.0, src/ts/pure/similarity.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Two measures of how alike two short strings are. They answer different questions and are not interchangeable.
 *
 *  - {@link editDistance}: how many characters apart (a **typo**: "Projekte" / "Projkete").
 *  - {@link nameSimilarity}: whether two **names or titles** mean the same ("Brandes, Florian" / "Dr. Florian Brandes"): 0..1, word order, accents,
 *    punctuation and titles do not count.
 *
 *  Origin: koda-agent `src/core/tools/list.ts` (`editDistance`, ranking of folder suggestions) and calendar-notes `src/core/adopt/match.ts`
 *  (`nameSimilarity`, adopting existing notes). Welle 47, 2026-12-13. Changed on the way in: both count code points, not UTF-16 units (an emoji in a
 *  folder name is one character), and two names with nothing to compare score 0, not 1.
 *
 *  Pure, no I/O. For short strings: `editDistance` takes time in the product of the two lengths. */

/** Levenshtein distance in code points. Case sensitive and without normalisation: lower-case or NFC first if that is meant. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const from = Array.from(a);
  const to = Array.from(b);
  let prev = Array.from({ length: to.length + 1 }, (_, i) => i);
  for (let i = 1; i <= from.length; i++) {
    const row = [i];
    for (let j = 1; j <= to.length; j++) {
      const cost = from[i - 1] === to[j - 1] ? 0 : 1;
      row[j] = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = row;
  }
  return prev[to.length] ?? 0;
}

const TITLES: ReadonlySet<string> = new Set(["dr", "prof", "herr", "frau", "mr", "mrs", "ms"]);

export interface NameSimilarityOptions {
  /** Words that do not count, lower case without accents. Default: German and English titles and forms of address. A name made of nothing else
   *  keeps them. */
  ignore?: ReadonlySet<string>;
}

function words(name: string, ignore: ReadonlySet<string>): string[] {
  const all = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");
  const kept = all.filter((w) => !ignore.has(w));
  return kept.length > 0 ? kept : all;
}

function sharedWords(a: readonly string[], b: readonly string[]): number {
  const left = new Set(a);
  const right = new Set(b);
  let both = 0;
  for (const w of left) if (right.has(w)) both++;
  return both / (left.size + right.size - both);
}

function pairs(list: readonly string[]): string[] {
  const chars = Array.from(list.join(""));
  if (chars.length < 2) return chars;
  return chars.slice(1).map((c, i) => `${chars[i]}${c}`);
}

/** Dice coefficient over the character pairs, repeated pairs counted as often as they occur. */
function sharedPairs(a: readonly string[], b: readonly string[]): number {
  const bag = new Map<string, number>();
  for (const x of a) bag.set(x, (bag.get(x) ?? 0) + 1);
  let common = 0;
  for (const x of b) {
    const left = bag.get(x) ?? 0;
    if (left > 0) {
      common++;
      bag.set(x, left - 1);
    }
  }
  return (2 * common) / (a.length + b.length);
}

/** 0..1: the higher of the share of common words and the share of common character pairs. 0 when either side has no letter or digit. */
export function nameSimilarity(a: string, b: string, opts: NameSimilarityOptions = {}): number {
  const ignore = opts.ignore ?? TITLES;
  const left = words(a, ignore);
  const right = words(b, ignore);
  if (left.length === 0 || right.length === 0) return 0;
  return Math.max(sharedWords(left, right), sharedPairs(pairs(left), pairs(right)));
}
