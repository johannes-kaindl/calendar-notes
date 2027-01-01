// vendored from obsidian-kit@0.178.0, src/pure/edit-confirmed.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// `editAtomic` und `swapNote` für Aufrufer, die danach einen Erfolg melden. `persisted` heißt dort „auf der Platte steht genau der geschriebene Text“: Wer weitertippt, während Obsidian sichert, macht es falsch,
// obwohl die Änderung längst in der Notiz steht, und der Aufrufer wartet die volle Frist. Hier zählt die Änderung selbst (`changeStands`): `persisted` ist wahr, sobald sie auf der Platte steht, auch neben
// weiter Getipptem. Bleibt es falsch, hat Obsidian nicht gesichert (Platte voll, keine Rechte) oder die geänderten Zeilen sind inzwischen andere; dann ist es kein Erfolg.
// Auch wenn nichts zu schreiben ist, zählt die Platte: Der offene Editor kann den Text schon tragen, ohne dass er gesichert ist (eben getippt, oder das Sichern des ersten Versuchs ist gescheitert). Dann wird
// jetzt gesichert, und `persisted` sagt, ob es gelang. Ohne das meldete der zweite Versuch „nichts zu tun“, während die Platte noch den alten Text trägt (Review-Urteil 73, Welle 50).
// Kein falscher Erfolg, aber falsche Fehlschläge sind möglich, wenn zugleich getippt wird: bei verschobenen Zeilen, reinen Leerzeilen und mitten in einer geänderten Zeile.
// Dauer im Normalfall: ein Lesen, ein Sichern, ein Lesen. Nur wenn das Sichern scheitert, die Frist (`persistWaitMs`, Vorgabe 3 s). Antwortet die Platte gar nicht mehr, endet jedes Lesen und
// Sichern nach 10 s (`inTime`), das Ergebnis kommt dann nach höchstens einer halben Minute als „nicht gesichert“.
// Ports ohne `save` (Nachbauten, ältere Träger) können darüber nichts sagen; dort gilt ein Schreiben als gesichert, und es wird nicht gewartet.
import { diffLines, groupHunks, type Hunk } from "../code-kit/diff";
import type { WritePorts } from "./block-writer";
import { defaultSleep, editAtomic, inTime, plainNoteText, saveNow, swapNote, type EditDecision, type EditOptions, type EditResult, type SwapResult } from "./note-edit";

const WAIT_MS = 3000;
const POLL_MS = 50;

const times = (text: string, part: string): number => (part === "" ? 0 : text.split(part).length - 1);

/** Steht ein zusammenhängendes Stück der Änderung in `now`? Die neuen Zeilen stehen am Stück so oft da wie in `want`, und keine der alten steht öfter da als dort: Neben der Ersetzung darf der alte Text
 *  nicht noch einmal stehen. Ein Teil, der sich nicht zählen lässt (die neue Zeile gab es schon genauso oft), belegt nichts; ohne jeden Beleg ist die Antwort nein. */
function partStands(now: string, was: string, want: string, removed: readonly string[], added: readonly string[]): boolean {
  let proven = false;
  const block = added.join("\n");
  if (times(want, block) > times(was, block)) {
    if (times(now, block) < times(want, block)) return false;
    proven = true;
  }
  for (const line of removed) {
    if (times(want, line) >= times(was, line)) continue;
    if (times(now, line) > times(want, line)) return false;
    proven = true;
  }
  return proven;
}

/** Größter Zeilenvergleich (alte mal neue Zeilen zwischen der ersten und der letzten Änderung). Darüber zählt nur die Änderung am Stück. */
const MAX_CELLS = 2_000_000;

/** Steht die Änderung von `before` nach `next` in `text`? Verglichen werden die geänderten Zeilen, ohne BOM und mit `\r\n` als `\n`: erst als ein Stück, dann jede Änderung für sich, damit zwischen zwei
 *  Ersetzungen weitergeschrieben werden kann. `false` heißt „nicht nachweisbar“, etwa wenn jemand mitten in einer geänderten Zeile weitergeschrieben hat. */
export function changeStands(text: string, before: string, next: string): boolean {
  const now = plainNoteText(text), was = plainNoteText(before), want = plainNoteText(next);
  if (stands(now, was, want)) return true;
  // Obsidians Tabellen-Editor richtet beim Sichern die Spalten neu aus und trägt erst dann ein, was in der offenen Zelle getippt wurde, auch in eine geänderte Zeile (gemessen in 1.16.2).
  const wasRows = evenRows(was), wantRows = evenRows(want);
  // Eine Änderung, die nur aus Abständen besteht, bleibt wörtlich verlangt.
  if (wasRows === wantRows) return false;
  return stands(evenRows(now), wasRows, wantRows) || tablesStand(now, was, want);
}

const TABLE_LINE = /^[ \t]*(?:>[ \t]*)*\|/;

/** Die Zellen einer Tabellenzeile ohne Füll-Leerzeichen, in der Trennzeile mit einem Strich je Spalte. */
function cellsOf(line: string): string[] {
  // Ein maskierter Strich (`\\|`) trennt keine Zelle. Ohne Lookbehind (iOS vor 16.4).
  const parts: string[] = [];
  for (const piece of line.split("|")) {
    if (parts[parts.length - 1]?.endsWith("\\")) parts.push(`${parts.pop() ?? ""}|${piece}`);
    else parts.push(piece);
  }
  const cells = parts.map((cell) => cell.trim());
  return /^[\s>|:-]*$/.test(line) ? cells.map((cell) => cell.replace(/-+/g, "-")) : cells;
}

/** Tabellenzeilen ohne die Ausrichtung; alle anderen Zeilen unverändert. */
function evenRows(text: string): string {
  return text.split("\n").map((line) => (TABLE_LINE.test(line) ? cellsOf(line).join("|") : line)).join("\n");
}

/** Die Tabellen und der Text darum, in dem jede Tabelle als eine Zeile `|` steht. */
function apart(text: string): { rest: string; tables: string[][][] } {
  const rest: string[] = [], tables: string[][][] = [];
  let open: string[][] | null = null;
  for (const line of text.split("\n")) {
    if (!TABLE_LINE.test(line)) {
      rest.push(line);
      open = null;
      continue;
    }
    if (open === null) {
      tables.push((open = []));
      rest.push("|");
    }
    open.push(cellsOf(line));
  }
  return { rest: rest.join("\n"), tables };
}

/** Jede geänderte Zelle für sich, an ihrem Platz (Tabelle, Zeile, Spalte): Der neue Wert steht darin und der alte nicht mehr, außer er steckt im neuen. So zählt nichts, was anderswo getippt wurde.
 *  Haben die Tabellen nicht überall dieselbe Form, ist die Antwort nein. */
function tablesStand(now: string, was: string, want: string): boolean {
  const n = apart(now), w = apart(was), x = apart(want);
  const shape = (tables: string[][][]): string => JSON.stringify(tables.map((rows) => rows.map((cells) => cells.length)));
  if (shape(n.tables) !== shape(x.tables) || shape(w.tables) !== shape(x.tables)) return false;
  let proven = false;
  for (const [t, rows] of x.tables.entries()) {
    for (const [r, cells] of rows.entries()) {
      for (const [c, value] of cells.entries()) {
        const old = w.tables[t]?.[r]?.[c] ?? "", here = n.tables[t]?.[r]?.[c] ?? "";
        if (old === value) continue;
        if (!here.includes(value) || (old !== "" && !value.includes(old) && here.includes(old))) return false;
        proven = true;
      }
    }
  }
  return w.rest === x.rest ? proven : stands(n.rest, w.rest, x.rest);
}

function stands(now: string, was: string, want: string): boolean {
  if (now === want) return true;
  const a = was.split("\n"), b = want.split("\n");
  const max = Math.min(a.length, b.length);
  let head = 0;
  while (head < max && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < max - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const old = a.slice(head, a.length - tail), fresh = b.slice(head, b.length - tail);
  if (partStands(now, was, want, old, fresh)) return true;
  if (old.length * fresh.length > MAX_CELLS) return false;
  const parts = groupHunks(diffLines(old.join("\n"), fresh.join("\n")));
  const of = (h: Hunk, kind: "add" | "del"): string[] => h.lines.filter((l) => l.kind === kind).map((l) => l.text);
  return parts.length > 1 && parts.every((h) => partStands(now, was, want, of(h, "del"), of(h, "add")));
}

/** Wartet nach einem Schreiben, bis die Änderung auf der Platte steht, höchstens die Frist aus `opts`. */
async function onDisk(ports: WritePorts, path: string, before: string, next: string, opts: EditOptions): Promise<boolean> {
  if (ports.save === undefined) return true;
  const sleep = opts.sleep ?? defaultSleep;
  const limit = opts.persistWaitMs ?? WAIT_MS;
  try {
    for (let waited = 0; ; waited += POLL_MS) {
      if (changeStands(await inTime(ports.vault.read(path)), before, next)) return true;
      if (waited >= limit) return false;
      await sleep(POLL_MS);
    }
  } catch {
    return false;
  }
}

/** Nichts zu schreiben, weil die Notiz `text` schon trägt: Steht er auch auf der Platte? Trägt ihn nur der offene Editor, wird jetzt gesichert und geprüft wie nach einem Schreiben. Für einen Aufrufer, der
 *  selbst vergleicht und dann „unverändert“ meldet; `text` hat er eben gelesen (`readNoteText`). */
export async function isOnDisk(ports: WritePorts, path: string, text: string, opts: EditOptions = {}): Promise<boolean> {
  if (ports.save === undefined) return true;
  try {
    const editor = ports.editorFor(path);
    if (editor === null) return true;
    const disk = await inTime(ports.vault.read(path));
    if (plainNoteText(disk) === plainNoteText(text)) return true;
    await saveNow(ports, path, editor);
    return await onDisk(ports, path, disk, text, opts);
  } catch {
    return false;
  }
}

/** Das erste Lesen nach dem Sichern übernimmt `editAtomic`; ohne `save` wartet und liest es nicht. */
const once = (ports: WritePorts, opts: EditOptions): EditOptions => ({ ...opts, persistWaitMs: ports.save === undefined ? 0 : 1 });

/** `editAtomic`, dessen `persisted` sagt, ob die Änderung in der Notiz auf der Platte steht (siehe Kopf). */
export async function editConfirmed<T>(ports: WritePorts, path: string, decide: (text: string) => EditDecision<T>, opts: EditOptions = {}): Promise<EditResult<T>> {
  let before = "", next = "";
  const r = await editAtomic<T>(ports, path, (text) => {
    const d = decide(text);
    before = text;
    next = d.next ?? text;
    return d;
  }, once(ports, opts));
  if (r.kind === "done" && !r.changed) return { ...r, persisted: await isOnDisk(ports, path, before, opts) };
  return r.kind === "error" || r.persisted ? r : { ...r, persisted: await onDisk(ports, path, before, next, opts) };
}

export type SwapConfirmed = Exclude<SwapResult, { kind: "same" }> | { kind: "same"; persisted: boolean };

/** `swapNote`, dessen `persisted` sagt, ob die Änderung in der Notiz auf der Platte steht (siehe Kopf). */
export async function swapConfirmed(ports: WritePorts, path: string, expected: string, next: string, opts: EditOptions = {}): Promise<SwapConfirmed> {
  const r = await swapNote(ports, path, expected, next, once(ports, opts));
  if (r.kind === "same") return { kind: "same", persisted: await isOnDisk(ports, path, next, opts) };
  return r.kind !== "swapped" || r.persisted ? r : { ...r, persisted: await onDisk(ports, path, expected, next, opts) };
}
