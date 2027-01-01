// vendored from obsidian-kit@0.178.0, src/pure/placeholder-names.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Welche Klarnamen hat das Pseudonymisieren ersetzt, und trägt ein Wert noch einen davon? Aus der App `calendar-notes`. Rein: kein `obsidian`-Import.
import { applyEdits, findPlaceholders } from "../code-kit/placeholder";
import { wikilinkPlainText } from "./frontmatter";

const texts = (v: unknown): string[] => [v].flat(2).filter((x): x is string => typeof x === "string");
const plain = (v: string): string => v.normalize("NFC").toLowerCase();

/** Trägt ein Frontmatter-Wert (Text oder Liste) mindestens einen Platzhalter? */
export const hasPlaceholder = (value: unknown): boolean => texts(value).some((x) => findPlaceholders(x).length > 0);

/** Was im unersetzten Text an der Stelle der Platzhalter steht. */
function namesBehind(clear: string, shielded: string): string[] {
  const marks = findPlaceholders(shielded);
  const last = marks.at(-1);
  if (last === undefined) return [];
  const literals = marks.map((m, n) => shielded.slice(marks[n - 1]?.end ?? 0, m.start));
  const names: string[] = [];
  let at = 0;
  for (const [n, literal] of literals.entries()) {
    const from = clear.indexOf(literal, at);
    if (from < 0) return names;
    if (n > 0) names.push(clear.slice(at, from));
    at = from + literal.length;
  }
  const tail = shielded.slice(last.end);
  names.push(clear.slice(at, tail === "" ? undefined : Math.max(at, clear.lastIndexOf(tail))));
  return names;
}

/** Alle Klarnamen, die zwischen zwei Fassungen desselben Datensatzes (`clear` unersetzt, `shielded` mit Platzhaltern) verschwunden sind, normalisiert für `carriesName`. Fehlt ein Feld in der
 *  ersetzten Fassung ganz, ist sein Text der Klarname, bei `Name <Adresse>` beide Teile. Zwei Zeichen und weniger zählen nicht, sie kämen in fast jedem Text vor. */
export function replacedNames(clear: Readonly<Record<string, unknown>>, shielded: Readonly<Record<string, unknown>>): string[] {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(clear)) {
    const a: unknown[] = [v].flat(), b: unknown[] = [shielded[k]].flat();
    const gone = b.every((w) => w === undefined || w === null);
    a.forEach((x, n) => {
      if (typeof x !== "string") return;
      const w = b.length === a.length ? b[n] : undefined;
      for (const name of gone ? wikilinkPlainText(x).split(" <") : typeof w === "string" ? namesBehind(x, w) : []) if (name.trim().length > 2) out.add(plain(name.trim()));
    });
  }
  return [...out];
}

/** Steht einer der Namen aus `replacedNames` noch in `value` (Text oder Liste)? Groß und Klein zählt nicht. */
export const carriesName = (value: unknown, names: readonly string[]): boolean => names.length > 0 && texts(value).some((v) => names.some((n) => plain(v).includes(n)));

/** Ist `shielded` derselbe Wert (Text oder Liste) wie `clear`, nur mit Platzhaltern an Stellen, an denen einer der Namen aus `replacedNames` stand? So sieht ein Wert aus, den ein anderes Gerät schon ersetzt hat. */
export function isShieldedSpelling(clear: unknown, shielded: unknown, names: readonly string[]): boolean {
  const [a, b] = [[clear].flat(), [shielded].flat()];
  return names.length > 0 && hasPlaceholder(shielded) && a.length === b.length && b.every((s, n) => {
    const c = a[n];
    if (typeof s !== "string" || typeof c !== "string") return s === c;
    const [marks, found] = [findPlaceholders(s), namesBehind(c, s)];
    return found.length === marks.length && found.every((x) => names.includes(plain(x.trim()))) && applyEdits(s, marks.map((m, k) => ({ start: m.start, end: m.end, insert: found[k] ?? "" }))).text === c;
  });
}

/** Unterscheiden sich zwei ersetzte Werte nur in ihren Platzhaltern? Dann ist es eine andere Person oder dieselbe mit neu vergebenem Platzhalter; ablesen lässt es sich nicht. */
export function sameButPlaceholders(a: unknown, b: unknown): boolean {
  const blank = (v: unknown): string => JSON.stringify([v].flat().map((x) => (typeof x === "string" ? applyEdits(x, findPlaceholders(x).map((m) => ({ start: m.start, end: m.end, insert: "?" }))).text : String(x))));
  return hasPlaceholder(a) && hasPlaceholder(b) && Array.isArray(a) === Array.isArray(b) && blank(a) === blank(b);
}
