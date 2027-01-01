// vendored from code-kit@0.153.0, src/ts/pure/phrase-index.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Which of many known phrases (names, addresses) could occur in a text? A cheap first pass before a search that costs time per phrase.
 *  A phrase is a candidate when all of its words occur somewhere in the text, in any order, ignoring case. The index looks each phrase up under its rarest word, so thousands of phrases that share a word
 *  (a mail provider, a common first name) stay fast. It never drops a phrase that occurs as whole words; a phrase without a letter or digit is never named, and neither is one that only occurs inside a longer word. */
// Both ways, because one alone is not enough: the lowercase of `Σ` depends on what follows (`ς` or `σ`), and `µ` and `ſ` have a twin with the same capital.
const wordsOf = (text: string): Set<string> => new Set(text.normalize("NFC").toLowerCase().toUpperCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []);

export function phraseIndex(phrases: Iterable<string>): (text: string) => string[] {
  const all = [...new Set(phrases)].map((phrase) => ({ phrase, words: [...wordsOf(phrase)] }));
  const count = new Map<string, number>();
  for (const { words } of all) for (const w of words) count.set(w, (count.get(w) ?? 0) + 1);
  const byWord = new Map<string, typeof all>();
  for (const row of all) {
    const [first, ...rest] = row.words;
    if (first === undefined) continue;
    const key = rest.reduce((best, w) => ((count.get(w) ?? 0) < (count.get(best) ?? 0) ? w : best), first);
    const list = byWord.get(key);
    if (list) list.push(row); else byWord.set(key, [row]);
  }
  return (text) => {
    const has = wordsOf(text);
    return [...has].flatMap((w) => (byWord.get(w) ?? []).filter((row) => row.words.every((x) => has.has(x))).map((row) => row.phrase));
  };
}
