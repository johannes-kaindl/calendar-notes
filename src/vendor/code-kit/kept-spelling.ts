// vendored from code-kit@0.152.0, src/ts/pure/kept-spelling.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Puts the lines of an iCalendar object or a vCard that a change did not touch back into the server's spelling.
//
// `ical.js` writes every line anew. Most lines only change their looks (`TYPE=WORK;TYPE=PREF` becomes `TYPE=WORK,PREF`, `BDAY:1980-02-03` becomes
// `BDAY;VALUE=DATE:19800203`), but some lose their content: `TZ:Europe/Berlin` in vCard 3.0 comes out as `TZ:Europe/`, and `X-A;VALUE=text:a\;b` gains a
// backslash. A line that comes out the same with and without the change was not touched, so the one that was read can stand there again.

/** The lines of an object, a folded one in one piece with its folds. Empty lines are left out: the library drops them, too. */
const linesOf = (text: string): string[] => text.split(/\r?\n(?![ \t])/).filter((line) => line.trim() !== "");
const unfolded = (line: string): string => line.replace(/\r?\n[ \t]/g, "");
/** Group and name of a line: `ITEM1.TEL` of `item1.TEL;TYPE=CELL:…`. */
const nameOf = (line: string): string => /^[^;:]*/.exec(unfolded(line))?.[0].toUpperCase() ?? "";
/** The group of a line with its dot: `item1.` of `item1.TEL;TYPE=CELL:…`. */
const groupOf = (line: string): string => /^[\w-]+\.(?=[\w-]+[;:])/.exec(unfolded(line))?.[0] ?? "";

/**
 * `changed` with every untouched line as it stands in `raw`.
 *
 * `rewrite` reads a text and writes it back with nothing changed. The result reads the same as `changed`: when that does not hold (a line the library moves or
 * drops), `changed` comes back as it is. A changed line keeps the spelling of its group, so `item1.TEL` still stands beside its `item1.X-ABLabel` for a
 * reader that takes case seriously. Lines end with CRLF.
 */
export function keepSpelling(raw: string, changed: string, rewrite: (text: string) => string): string {
  const [was, plain] = [linesOf(raw), linesOf(rewrite(raw))];
  if (was.length !== plain.length || was.some((line, i) => nameOf(line) !== nameOf(plain[i] ?? ""))) return changed;
  const spelled = new Map<string, string[]>(), groups = new Map<string, string>();
  was.forEach((line, i) => {
    groups.set(groupOf(line).toUpperCase(), groupOf(line));
    const key = plain[i] ?? "";
    const list = spelled.get(key);
    if (list) list.push(line); else spelled.set(key, [line]);
  });
  const regrouped = (line: string): string => (groups.get(groupOf(line)) ?? groupOf(line)) + line.slice(groupOf(line).length);
  const kept = linesOf(changed).map((line) => (spelled.get(line)?.shift() ?? regrouped(line)).replace(/\r?\n/g, "\r\n")).join("\r\n") + (/\n$/.test(changed) ? "\r\n" : "");
  return kept === changed || rewrite(kept) === rewrite(changed) ? kept : changed;
}
