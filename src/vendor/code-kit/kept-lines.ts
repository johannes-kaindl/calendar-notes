// vendored from code-kit@0.149.2, src/ts/pure/kept-lines.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Origin: obsidian-plugins `obsidian-kit/src/pure/kept-lines.ts`, code unchanged.
//
// Finds the lines of a text in its changed version without mixing up lines that read the same (patience matching). `diffLines` does not do that: it fills a
// table of old times new lines (100 million cells at 10,000 lines) and matches one of several equal lines at will. That is enough for a display. Here the
// match decides where something is written.

/** The longest run of common anchors that rises in both texts: `[i, j]`, ordered by `i`. */
function risingPairs(pairs: readonly [number, number][]): [number, number][] {
  const ends: number[] = [];
  const before: number[] = [];
  pairs.forEach(([, j], at) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((pairs[ends[mid] ?? 0]?.[1] ?? 0) < j) lo = mid + 1; else hi = mid;
    }
    before[at] = lo === 0 ? -1 : (ends[lo - 1] ?? -1);
    ends[lo] = at;
  });
  const out: [number, number][] = [];
  for (let at = ends.at(-1) ?? -1; at !== -1; at = before[at] ?? -1) { const pair = pairs[at]; if (pair !== undefined) out.push(pair); }
  return out.reverse();
}

/** For each line its first place and how often it is there. */
function placesOf(lines: readonly string[]): Map<string, { at: number; count: number }> {
  const places = new Map<string, { at: number; count: number }>();
  lines.forEach((line, at) => { const place = places.get(line); if (place) place.count++; else places.set(line, { at, count: 1 }); });
  return places;
}

/**
 * For each line of `was` its line in `now`, `-1` without a certain counterpart.
 *
 * Fixed is a line that both texts have exactly once. A repeated one counts only between two fixed ones of the same unchanged piece: "- [ ] Invoice" belongs to
 * the name above or below it, and nobody here knows which. The start and the end of both texts hold a piece with a fixed line in the same way. When the whole
 * old text stands in the new one in one piece and there is only this one place for it, every line counts.
 */
export function keptLines(was: readonly string[], now: readonly string[]): number[] {
  const to = new Array<number>(was.length).fill(-1);
  const max = Math.min(was.length, now.length);
  let head = 0;
  while (head < max && was[head] === now[head]) { to[head] = head; head++; }
  if (head === was.length && head === now.length) return to;
  let tail = 0;
  while (tail < max - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) { to[was.length - 1 - tail] = now.length - 1 - tail; tail++; }
  const [wasEnd, nowEnd] = [was.length - tail, now.length - tail];

  const [inWas, inNow] = [placesOf(was), placesOf(now)];
  /** The place in `now` when the line is fixed, else `-1`. */
  const fixed = (i: number): number => { const place = inNow.get(was[i] ?? ""); return place?.count === 1 && inWas.get(was[i] ?? "")?.count === 1 ? place.at : -1; };
  const pairs: [number, number][] = [];
  for (let i = head; i < wasEnd; i++) {
    const j = fixed(i);
    if (j >= head && j < nowEnd) pairs.push([i, j]);
  }
  const anchors = risingPairs(pairs);
  anchors.forEach(([i, j], n) => {
    const [nextI, nextJ] = anchors[n + 1] ?? [wasEnd, nowEnd];
    for (let k = 0; i + k < nextI && j + k < nextJ && was[i + k] === now[j + k]; k++) to[i + k] = j + k;
  });

  // When a line is in both texts equally often, all its places lie in this one piece: there is no second place for the text then.
  if (to.every((j, i) => j !== -1 && j === (to[0] ?? -1) + i) && was.some((line) => inWas.get(line)?.count === inNow.get(line)?.count)) return to;

  // For each piece that is connected in both texts: what lies outside its fixed lines is not certain.
  for (let from = 0, next = 0; from < was.length; from = next) {
    const start = to[from] ?? -1;
    next = from + 1;
    if (start === -1) continue;
    while (next < was.length && to[next] === start + next - from) next++;
    let [lo, hi] = [from, next - 1];
    while (lo <= hi && fixed(lo) === -1) lo++;
    while (hi > lo && fixed(hi) === -1) hi--;
    if (lo <= hi && from === 0 && start === 0) lo = from;
    if (lo <= hi && next === was.length && start + next - from === now.length) hi = next - 1;
    to.fill(-1, from, lo);
    to.fill(-1, hi + 1, next);
  }
  return to;
}
