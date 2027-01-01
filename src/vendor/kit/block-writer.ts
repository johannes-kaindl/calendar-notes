// vendored from obsidian-kit@0.178.0, src/pure/block-writer.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Herkunft: 3d-codeblocks `src/obsidian/block-writer.ts` (Kit-Kandidat seit 2026-07-25 laut
// Dach-REGISTRY, gehoben 2026-11-02 ins Kit nach Bibliothek-ab-Eins fuer svg-studio). Inhalt
// unveraendert uebernommen: kein obsidian-Import, die Obsidian-Seite steht in
// `../obsidian/write-ports.ts`. Der Guard (Fingerabdruck von Rumpf und Fence statt Vertrauen
// auf `getSectionInfo`) ist die Domaenen-Annahme dieses Moduls: Codeblock-Zeilen einer Notiz.
// Einzige Abweichung: Indexzugriffe tragen `?? ""`, weil das Kit `noUncheckedIndexedAccess` setzt;
// die Stellen sind durch die davor laufende Zeilenpruefung bereits im Bereich, das Verhalten bleibt.
//
// ## Seit Welle 42: der Vergleich und der neue Text kommen aus code-kit `pure/fence-body`
//
// `writeBlockBody` ruft `replaceFenceBody`, `replaceLines` ruft `replaceLinesIfUnchanged`; die eigenen Helfer (Zaunzeile, Zeilenenden, BOM) stehen jetzt dort. Neu gegen vorher, nur beim
// Rumpf: die Zeile an `lineEnd` muss den Block schliessen (oder die leere letzte Zeile eines nie geschlossenen Blocks sein), und keine Zeile des neuen Rumpfs darf ihn schliessen
// (Opus-Review Welle 42, F1: eine Modellantwort brach aus dem Block aus). Beides wirft `BlockChangedError`.
//
// Schreibt den Rumpf eines Codeblocks zurueck in die Notiz — zweigleisig.
//
// 1. Notiz in einem sichtbaren Editor offen → `replaceRange`, damit Strg+Z wirkt.
// 2. Sonst → `vault.process` (atomar, funktioniert auch im Lesemodus).
//
// Beide Wege pruefen VOR dem Schreiben, ob an der gemerkten Stelle noch der Block
// steht, den wir gerendert haben. `getSectionInfo` kann veraltet sein, wenn
// zwischenzeitlich getippt wurde — ohne diese Pruefung wuerden fremde Zeilen
// ueberschrieben. Das ist der gefaehrlichste Fehler dieses Features und wird
// durch Vergleich statt durch Vertrauen ausgeschlossen.

// ## Seit der Aufnahme von K9 Etappe 2 ueber `editAtomic` (`./note-edit`)
//
// `writeBlockBody` und `replaceLines` tragen die Zweigleisigkeit (Editor, sonst `vault.process`) nicht mehr selbst: beide uebergeben `editAtomic` eine `decide`, die den Fingerabdruck
// prueft und den ganzen neuen Text liefert. Die Signaturen sind unveraendert, beide werfen `BlockChangedError`, wenn die Stelle nicht mehr passt; ein
// Wurf von `vault.process` kommt unveraendert beim Aufrufer an (wie vorher). Aufrufer ausserhalb des Kits: `3d-codeblocks` (`block-child.ts`, `shapes-convert.ts`), `json-editor`
// (`repair-flow.ts`), siehe MIGRATION.
//
// Vier Verhaltensaenderungen, jede mit Grund (Schreibvertrag `editAtomic`, Zusagen Z1 bis Z8):
// 1. **Differenzspanne statt Rumpfspanne (Z4).** Auf dem Editorweg ersetzt ein `replaceRange` nur die Spanne, in der sich alter und neuer Text unterscheiden, nicht den ganzen Rumpf:
//    Schreibmarke und Auswahl ausserhalb der Aenderung bleiben, es entsteht ein Undo-Schritt. Grund: derselbe Schreiber wie fuer jede andere Nutzernotiz; ein eigener Weg haette
//    keine andere Aufgabe.
// 2. **Kein Vorlesen auf dem Vault-Weg (Z1).** Vorher las `writeBlockBody` erst `vault.read`, pruefte, und pruefte im `process` ein zweites Mal. Jetzt gibt es nur die Pruefung
//    im `process`-Callback (die zweite war die, die zaehlte). Grund: ein Lesen ohne Schreiben im selben Zug ist ein Fenster, kein Schutz.
// 3. **`\r` im Editortext fuehrt auf den Vault-Weg (Z2).** Enthaelt `getValue()` ein `\r`, stimmen Editor-Offsets und Rohtext nicht sicher ueberein; `editAtomic` schreibt dann ueber
//    `vault.process`. Im echten Obsidian kommt der Fall nicht vor (`getValue()` liefert immer LF, Pilot `note-edit` P5); die Fake-Editoren der Tests liefern ihn.
// 4. **Dieselbe Zeilenende-Regel auf beiden Wegen.** Vorher gaben der Editor- und der Vault-Weg von `replaceLines` der letzten Ersatzzeile verschiedene Zeilenenden (Editor: nie ein `\r`,
//    Vault: das `\r` bleibt, solange hinter dem Bereich noch Text steht). Jetzt gilt die Regel des Vault-Wegs, weil `decide` einen Weg nicht kennt. Der Test
//    „editor path: lone \r …“ erwartet deshalb `"Y\r"` statt `"Y"`.
//
// ## Zwei gleiche Blöcke (Welle 50, SK-01)
//
// Sprache und Rumpf trennen zwei gleiche Blöcke nicht: Zeigt eine veraltete Stelle zufällig auf den Zwilling, passte der Fingerabdruck, und geschrieben wurde in den falschen. Steht der Block ein
// zweites Mal in der Notiz, gilt die Stelle deshalb nur, wenn `BlockLocation.seen` (der Notiztext, aus dem die Zeilen stammen) sie belegt: alles bis zum Ende des Blocks ist unverändert, oder
// alles ab seinem Anfang bei gleicher Zeilenzahl. Sonst wird nichts geschrieben, und der Grund ist ein eigener (`BlockAmbiguousError`, eine Unterklasse von `BlockChangedError`).
// Ein Block, der nur einmal vorkommt, verhält sich wie vorher, auch ohne `seen`.
//
// `persistWaitMs: 0`: Ohne `confirm` wartet weder `writeBlockBody` noch `replaceLines` darauf, dass Obsidian den Editor auf die Platte speichert (rund 2 s). Wer danach einen Erfolg meldet, übergibt
// `CONFIRMED` aus `../obsidian/edit-note`: Dann kehrt der Aufruf erst zurück, wenn die Änderung in der Datei steht, und wirft sonst. Übergeben statt importiert, damit wer nur diesen Schreiber
// vendort, `edit-confirmed` nicht mit braucht.
//
// **Undo-Abstand (Pilot `note-edit` P9, Obsidian 1.15.1, siehe Kopf von `note-edit.ts`):** Folgt das Schreiben ueber den Editorweg etwa 100 ms auf eine Tastatureingabe, nimmt Strg+Z das
// Getippte mit zurueck; bei 600 ms und 2000 ms Abstand nur die Aenderung des Kits. Wo dazwischen die Grenze liegt, ist ungemessen. Ein Klick auf Uebernehmen liegt in der Regel ueber 600 ms
// nach der letzten Tastatureingabe, ein Block-Ersatz aus `block-child.ts` (3d-codeblocks, Speichern-Knopf) ebenso: keine Bauaenderung, nur benannt.
// Dazu: `vault.process` arbeitet auf dem Text der PLATTE; ein Block-Ersatz ueber `vault.process` landete bei ungespeicherter Eingabe neben dem Getippten in falscher Reihenfolge
// (7 von 7 Laeufen, kein Verlust). Das ist ein zusaetzlicher Grund fuer den Editorweg.
//
// **Wohin `beforeWrite` gehoert:** nicht hierher. `editAtomic` kennt keinen asynchronen Haken (er brauchte ein `await` im einen Zug); den Schnappschuss vor dem Ueberschreiben setzt
// `acceptIntoBlock` in `panel-accept` davor, mit dem Stand von `locateBlock`.

import { replaceFenceBody, replaceLinesIfUnchanged } from "../code-kit/fence-body";
import { editAtomic, type EditDecision, type EditResult } from "./note-edit";

/** Zeilen des Blocks: `lineStart` ist die ```-Zeile, `lineEnd` die schliessende. */
export interface BlockLocation {
  path: string;
  lineStart: number;
  lineEnd: number;
  // Sprache der eroeffnenden Fence (z. B. "3d"). Zusatzpruefung neben dem Rumpf:
  // bei einem leeren Rumpf ist der Fingerabdruck sonst fuer JEDEN Block an dieser
  // Zeile identisch (die leere Zeichenkette) -- eine veraltete Position, die
  // zufaellig auf einen fremden ```python- oder ```mermaid-Block zeigt, wuerde den
  // Guard sonst passieren.
  fence: string;
  /** Der Notiztext, aus dem `lineStart` und `lineEnd` stammen (`getSectionInfo(el).text` oder der gelesene Text). Nur gebraucht, wenn derselbe Block mehrmals in der Notiz steht:
   *  ohne ihn ist dann nicht belegt, welcher gemeint ist, und es wird nichts geschrieben (`BlockAmbiguousError`). */
  seen?: string | undefined;
}

export interface EditorHandle {
  getValue(): string;
  replaceRange(
    text: string,
    from: { line: number; ch: number },
    to: { line: number; ch: number },
    origin?: string,
  ): void;
  /** Mehrere Ersetzungen in einem Zug; alle Positionen zählen im Text davor. Fehlt sie, geht `replaceDiff` (`editor-write`) von hinten nach vorn. */
  transaction?(tx: { changes: { from: { line: number; ch: number }; to: { line: number; ch: number }; text: string }[] }, origin?: string): void;
}

export interface VaultPort {
  read(path: string): Promise<string>;
  process(path: string, fn: (text: string) => string): Promise<void>;
}

export interface WritePorts {
  /** Editor der Datei, wenn sie in einem sichtbaren Blatt offen ist — sonst `null`. */
  editorFor(path: string): EditorHandle | null;
  /** `null`: keine Ansicht der Notiz lädt, sichert oder wechselt, der Schreiber fragt `editorFor` und schreibt ohne weiteres `await`. Sonst das Warten darauf; `false` = sie kam nicht zur Ruhe,
   *  dann wird nichts geschrieben. */
  settled?(path: string): Promise<boolean> | null;
  /** Die Meldung dazu in der Sprache der Oberfläche, mit dem Namen der Notiz. */
  busyText?(path: string): string;
  /** Sind die Bytes der Datei UTF-8 (ein BOM ist erlaubt)? Gefragt wird nur, wenn der Text ein Ersatzzeichen (U+FFFD) trägt; `false`, dann wird nichts geschrieben. */
  isUtf8?(path: string): Promise<boolean>;
  /** Die Meldung dazu in der Sprache der Oberfläche, mit dem Namen der Notiz. */
  notUtf8Text?(path: string): string;
  /** Die Meldung in der Sprache der Oberfläche, wenn der Editor nach dem Schreiben nicht den geplanten Text trägt, mit dem Namen der Notiz; `changed`: auch nicht mehr den alten. */
  alteredText?(path: string, changed: boolean): string;
  /** Sichert die Ansicht zu `editor` sofort statt nach Obsidians 2 s. Fehlt der Port, bleibt es bei Obsidians Takt. */
  save?(path: string, editor: EditorHandle): Promise<void>;
  /** Darf mit dem Anlass `set` geschrieben werden? Nur, wenn `editor` zu einem Markdown-Blatt gehört, das `path` zeigt (dessen Ansicht kann `setText` zum Sichern vormerken; der Editor einer Canvas-Karte gehört zu
   *  keinem), und dort keine Tabellenzelle offen ist: Die schlösse `set`. */
  inView?(path: string, editor: EditorHandle): boolean;
  /** Setzt den Text der Ansicht zu `editor` im Ganzen, an ihm vorbei; die Schreibmarke bleibt an ihrer Stelle, und es gilt als ungesichert, auch wenn der Text schon stimmt. Gefragt nach jedem Schreiben mit dem
   *  Anlass `set`, sonst wenn der Editor eine Änderung verworfen oder verändert hat. */
  setText?(path: string, editor: EditorHandle, text: string): void;
  /** Verlässt das Eigenschaften-Feld, in dem die Schreibmarke steht, wenn sein Wert von `before` nach `after` ein anderer wird; ohne die beiden Texte in jedem Fall. `true`: Es stand eines offen. Was dort
   *  getippt ist, gehört jetzt zum Text der Notiz, und Obsidian sichert es vielleicht gerade: Wer schreibt, beginnt von vorn. */
  leaveField?(path: string, before?: string, after?: string): boolean;
  /** Steht die Schreibmarke in der Seitenleiste in einem Eigenschaften-Feld der Notiz, das von `before` nach `after` ein anderes wird? Dann der Satz dazu für die Person, und es wird nichts geschrieben;
   *  sonst `null`. */
  heldField?(path: string, before: string, after: string): string | null;
  /** Unmittelbar vor dem Schreiben gerufen. Zeigt die Seitenleiste Eigenschaften der Notiz, die von `before` nach `after` andere werden, wartet das Versprechen, bis dort der neue Stand steht (`null`).
   *  Betritt die Person vorher ein solches Feld, liefert es den Satz dazu: Geschrieben ist, beim Verlassen kann der alte Wert zurückkommen. Ohne solche Zeilen gleich `null`, ohne Versprechen. */
  fieldsShown?(path: string, before: string, after: string): Promise<string | null> | null;
  vault: VaultPort;
}

export class BlockChangedError extends Error {
  constructor(message = "Note changed — view not saved") {
    super(message);
    this.name = "BlockChangedError";
  }
}

/** Derselbe Block steht mehrmals in der Notiz, und nichts belegt, dass die Stelle noch den gemeinten nennt. Wer nur `BlockChangedError` fängt, fängt ihn mit. */
export class BlockAmbiguousError extends BlockChangedError {
  constructor() {
    super("The note contains this block more than once and has changed, so it is not clear which one is meant — nothing was saved");
    this.name = "BlockAmbiguousError";
  }
}

/** Was ein Schreibversuch ergäbe: `changed` ist `BlockChangedError`, `ambiguous` ist `BlockAmbiguousError`. */
export type BlockVerdict = "ok" | "changed" | "ambiguous";

const linesOf = (text: string): string[] => text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "").split("\n");

/** Eine Zeile ohne Einzug, Zitat- und Listenzeichen: eine veraltete Stelle kann auch von einem Block in einem Callout oder einer Liste stammen. */
const bare = (line: string): string => line.replace(/^(?:[ \t]*(?:>|[-*+] |\d{1,9}[.)] ))*[ \t]*/, "").trimEnd();

/** Belegt `seen`, dass die Zeilen `from..to` in `now` dieselbe Stelle sind: bis zu ihrem Ende unverändert, oder ab ihrem Anfang bei gleicher Zeilenzahl. */
export function provesPlace(seen: string | undefined, text: string, from: number, to: number): boolean {
  return provenBy(seen, linesOf(text), from, to);
}

function provenBy(seen: string | undefined, now: readonly string[], from: number, to: number): boolean {
  if (seen === undefined) return false;
  const then = linesOf(seen);
  const same = (start: number, end: number): boolean => { for (let i = start; i < end; i++) if (then[i] !== now[i]) return false; return true; };
  return (then.length > to && same(0, to + 1)) || (then.length === now.length && same(from, now.length));
}

/** Die Zeilen eines Blocks in der ganzen Notiz. In einer Einbettung `![[Notiz#Abschnitt]]` ist `getSectionInfo(el).text` nur der Ausschnitt, und `from`, `to` zählen darin. Steht der Ausschnitt genau einmal
 *  in `current`, werden die Zeilen verschoben, und `seen` ist dann `current`; steht er mehrmals da, ist offen, welcher Block gemeint ist (`null`). Ist `seen` kein Stück von `current`, bleibt alles, wie es ist.
 *  Gehört an die Stelle, an der `getSectionInfo` gelesen wird ({@link placeSection}), nie in einen späteren Schreibschritt: Dort ließe sich eine veraltete ganze Notiz nicht von einem Ausschnitt unterscheiden. */
export function placeInNote(current: string, seen: string | undefined, from: number, to: number): { from: number; to: number; seen: string | undefined } | null {
  const same = { from, to, seen };
  if (seen === undefined) return same;
  const then = linesOf(seen), now = linesOf(current);
  while (then.length > to + 1 && then[then.length - 1] === "") then.pop();
  if (then.length >= now.length || then.length <= to) return same;
  const at: number[] = [];
  for (let k = 0; k + then.length <= now.length; k++) if (then.every((line, i) => line === now[k + i])) at.push(k);
  const [k, second] = at;
  if (k === undefined) return same;
  if (second !== undefined) return null;
  return { from: from + k, to: to + k, seen: current };
}

/** {@link placeInNote} mit dem Notiztext von jetzt (Editor vor Platte), für den Aufrufer von `getSectionInfo`. Das Ergebnis geht so in {@link BlockLocation} oder {@link replaceLines}.
 *  `null`: Der Ausschnitt steht mehrmals da. Lässt sich die Notiz nicht lesen, bleibt alles, wie es ist; der Schreiber sagt dann, warum. */
export async function placeSection(ports: WritePorts, path: string, info: { lineStart: number; lineEnd: number; text?: string | undefined }): Promise<{ lineStart: number; lineEnd: number; seen: string | undefined } | null> {
  let now: string;
  try {
    now = ports.editorFor(path)?.getValue() ?? (await ports.vault.read(path));
  } catch {
    return { lineStart: info.lineStart, lineEnd: info.lineEnd, seen: info.text };
  }
  const at = placeInNote(now, info.text, info.lineStart, info.lineEnd);
  return at && { lineStart: at.from, lineEnd: at.to, seen: at.seen };
}

type Ends = (first: string, last: string, atEnd: boolean) => boolean;

/** Die Anfangszeilen, an denen der Block `block` in `lines` steht. `ends` prüft die erste und die letzte Zeile, dazwischen zählt der Text ohne Einzug und Zeichen davor. */
function copiesOf(block: readonly string[], lines: readonly string[], ends: Ends): number[] {
  const inner = block.slice(1, -1).map(bare);
  const span = block.length - 1;
  const at: number[] = [];
  for (let i = 0; i + span < lines.length; i++) {
    if (ends(bare(lines[i] ?? ""), bare(lines[i + span] ?? ""), i + span === lines.length - 1) && inner.every((l, k) => l === bare(lines[i + 1 + k] ?? ""))) at.push(i);
  }
  return at;
}

/** Ist unklar, welcher von gleichen Blöcken gemeint ist? Steht er mehrmals da, muss `seen` die Stelle belegen. Und es müssen so viele sein wie in `seen`: Ist eine Kopie dazugekommen oder
 *  verschwunden, kann hinter gleichem Anfang auf denselben Zeilen der andere stehen. Kennt `seen` den Block nicht (der Rumpf stammt vom eigenen Schreiben), sagt seine Zahl nichts. */
function unsure(seen: string | undefined, lines: readonly string[], from: number, to: number, ends: Ends): boolean {
  const block = lines.slice(from, to + 1);
  const now = copiesOf(block, lines, ends).length;
  const then = seen === undefined ? 0 : copiesOf(block, linesOf(seen), ends).length;
  if (then > 0 && then !== now) return true;
  return now > 1 && !provenBy(seen, lines, from, to);
}

/** Merkt sich, der wievielte von wie vielen gleichen Blöcken ein Element zeigt, sobald jemand es anfasst. Obsidian verwendet Elemente in der Live-Vorschau nach Sprache und Rumpf wieder:
 *  Ändert sich der erste von zwei gleichen Blöcken, steht sein Element danach am zweiten, mit frischen Zeilen, und der Schreiber hat keinen Grund abzulehnen.
 *  `touch` gehört an jedes Anfassen, nicht nur an den Wechsel des aktiven Elements. */
export class BlockAnchor {
  private mark: string | null = null;

  constructor(private readonly place: () => { lineStart: number; lineEnd: number; text?: string | undefined } | null) {}

  touch(): void { this.mark = this.rank(); }

  /** Steht das Element noch am selben Block? `true` auch, wo nichts zu vergleichen ist (nie angefasst, Obsidian nennt keine Zeilen): dann entscheidet der Schreiber allein. */
  held(): boolean {
    if (this.mark === null) return true;
    const now = this.rank();
    return now === null || now === this.mark;
  }

  private rank(): string | null {
    const at = this.place();
    if (at === null || at.text === undefined) return null;
    const lines = linesOf(at.text);
    const [first, last] = [bare(lines[at.lineStart] ?? ""), bare(lines[at.lineEnd] ?? "")];
    const copies = copiesOf(lines.slice(at.lineStart, at.lineEnd + 1), lines, (a, b) => a === first && b === last);
    return `${String(copies.indexOf(at.lineStart))}/${String(copies.length)}`;
  }
}

/** Der ganze neue Text oder die Ablehnung, wie `editAtomic` sie erwartet. `unclear` wird nur gefragt, wenn wirklich etwas geschrieben würde. */
function decided(current: string, next: string | null, unclear: () => boolean): EditDecision<BlockVerdict> {
  if (next === null) return { outcome: "changed", next: null };
  if (next !== current && unclear()) return { outcome: "ambiguous", next: null };
  return { outcome: "ok", next };
}

/** Schreiben mit Bestätigung: `edit` ist `editConfirmed`, `unsaved` der Fehler, wenn die Änderung nicht in der Datei steht. Der eine Wert dafür ist `CONFIRMED` (`../obsidian/edit-note`). */
export interface BlockConfirm {
  edit<T>(ports: WritePorts, path: string, decide: (text: string) => EditDecision<T>): Promise<EditResult<T>>;
  unsaved(path: string): Error;
}

/** Schreibt und übersetzt das Ergebnis in die Zusage der Schreiber: Fehler des Schreibens kommen unveraendert an, eine nicht mehr passende Stelle ist `BlockChangedError`, mit `confirm` ist auch
 *  „nicht gesichert“ ein Fehler. */
async function write(ports: WritePorts, path: string, decide: (text: string) => EditDecision<BlockVerdict>, confirm: BlockConfirm | undefined): Promise<void> {
  const r = await (confirm === undefined ? editAtomic(ports, path, decide, { persistWaitMs: 0 }) : confirm.edit(ports, path, decide));
  if (r.kind === "error") throw r.error;
  if (r.outcome === "changed") throw new BlockChangedError();
  if (r.outcome === "ambiguous") throw new BlockAmbiguousError();
  if (confirm !== undefined && !r.persisted) throw confirm.unsaved(path);
}

/** Die Entscheidung über einen neuen Rumpf, gegen den Text, über den geschrieben wird. */
function decideBody(content: string, loc: BlockLocation, expectedBody: string, nextBody: string): EditDecision<BlockVerdict> {
  const lang = loc.fence.trim().toLowerCase();
  const isTwin = (first: string, last: string, atEnd: boolean): boolean => {
    const open = /^(?:`{3,}|~{3,})\s*(\S*)/.exec(first);
    return open !== null && (open[1] ?? "").toLowerCase() === lang && (atEnd || /^(?:`{3,}|~{3,})$/.test(last));
  };
  return decided(content, replaceFenceBody(content, loc, expectedBody, nextBody), () => unsure(loc.seen, linesOf(content), loc.lineStart, loc.lineEnd, isTwin));
}

/** Nähme {@link writeBlockBody} diesen Rumpf an, stünde die Notiz bei `content`? Für einen Aufrufer, der vor dem Schreiben etwas anlegt (Schnappschuss): eine Ablehnung ließe es sonst liegen.
 *  Schreibt nichts; der Schreiber prüft selbst noch einmal. */
export function checkBlockWrite(content: string, loc: BlockLocation, expectedBody: string, nextBody: string): BlockVerdict {
  return decideBody(content, loc, expectedBody, nextBody).outcome;
}

/** Rumpf des Blocks ersetzen. Wirft `BlockChangedError`, wenn code-kit `replaceFenceBody` ablehnt: Zaunsprache oder Rumpf passen nicht mehr, `loc.lineEnd` schliesst den Block
    nicht, oder eine Zeile von `nextBody` wuerde ihn schliessen; `BlockAmbiguousError`, wenn ein gleicher Block daneben steht und `loc.seen` die Stelle nicht belegt. Wer das Letzte ehrlich melden will, fragt vorher code-kit `fences` `closesFence`. */
export async function writeBlockBody(
  ports: WritePorts,
  loc: BlockLocation,
  expectedBody: string,
  nextBody: string,
  confirm?: BlockConfirm,
): Promise<void> {
  // Geprueft wird gegen den Text, ueber den geschrieben wird (Z1): kein Fenster zwischen Pruefen und Schreiben.
  await write(ports, loc.path, (content) => decideBody(content, loc, expectedBody, nextBody), confirm);
}

/** Ganze Zeilen `from..to` (0-basiert, inklusive) ersetzen — fürs Umwandeln Block ↔ Datei,
    wo sich die Sprache des Zauns ändert und `writeBlockBody` deshalb nicht reicht. Dieselbe
    Vorsicht wie dort: stimmt der Bereich nicht mehr, wird nichts geschrieben. Eine leere
    Ersetzung ergibt EINE leere Zeile (kein Zeilenverlust). Zeilen ausserhalb des Bereichs
    bleiben byte-identisch; die Ersatzzeilen tragen den dominanten Stil der Notiz
    (irgendwo \r\n → CRLF, sonst LF). Stehen dieselben Zeilen noch einmal in der Notiz, gilt `seen` (der Text, aus dem
    `from` und `to` stammen) wie bei `writeBlockBody`. */
export async function replaceLines(
  ports: WritePorts,
  path: string,
  from: number,
  to: number,
  expected: string,
  replacement: string,
  seen?: string,
  confirm?: BlockConfirm,
): Promise<void> {
  await write(ports, path, (current) => {
    return decided(current, replaceLinesIfUnchanged(current, from, to, expected, replacement), () => {
      const lines = linesOf(current);
      const [first, last] = [bare(lines[from] ?? ""), bare(lines[to] ?? "")];
      return unsure(seen, lines, from, to, (a, b) => a === first && b === last);
    });
  }, confirm);
}
