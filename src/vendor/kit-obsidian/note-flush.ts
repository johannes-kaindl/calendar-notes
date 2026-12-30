// vendored from obsidian-kit@0.172.0, src/obsidian/note-flush.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Vor dem Lesen und Schreiben an der Platte (Stand sichern, Lauf zurückholen): Die Platte trägt, was die Person sieht. Obsidian sichert Getipptes erst nach rund 2 s, und wer solange die Platte liest,
// sichert einen alten Stand; wer sie dann überschreibt, verliert seine Änderung ans nächste Sichern. Gemessen im Nachbau `tests/helpers/ports` (Obsidian 1.16.2), Tests: `note-flush`.
// Wer eine Notiz über `editNote`, `editAtomic`, `swapNote` oder `readNoteText` liest und schreibt, braucht das nicht: Dort gilt der offene Editor. Wer vor `editNote` ein Vorabbild von der Platte nimmt,
// braucht es: Sonst fehlt darin, was eben getippt wurde, und ein Rückgängig nähme es mit weg.
import { MarkdownView, type App } from "obsidian";
import { NoteBusyError, sameNoteText } from "../kit/note-edit";
import { NoteNotSavedError } from "./edit-note";
import { editingEmbeds, noteQuiet, saveSeen } from "./note-settled";
import { noteBusyText } from "./write-ports";

/** So oft wird höchstens gewartet und gesichert. */
const ROUNDS = 5;

/** Trägt die Ansicht Text, den die Platte nicht hat? `dirty` allein genügt nicht: Obsidian setzt es schon vor dem Schreiben zurück, und scheitert das (Platte voll), bleibt es falsch; nur `lastSavedData`
 *  hat dann wieder den alten Stand (gelesen in 1.16.2, Review-Urteil 73). Beide stehen nicht in Obsidians Typen. Zeilenenden zählen nicht: Sonst schriebe es eine unberührte Notiz mit `\r\n` um. */
function isUnsaved(view: MarkdownView): boolean {
  const { dirty, lastSavedData } = view as { dirty?: unknown; lastSavedData?: unknown };
  return dirty === true || (typeof lastSavedData === "string" && !sameNoteText(lastSavedData, view.getViewData()));
}
/** Die Ansicht der Notiz `path` mit ungesichertem Text. */
const unsavedView = (app: App, path: string): MarkdownView | undefined => app.workspace.getLeavesOfType("markdown").map((leaf) => leaf.view)
  .find((view): view is MarkdownView => view instanceof MarkdownView && view.file?.path === path && isUnsaved(view));
/** Die Canvas-Karte oder Seitenvorschau der Notiz `path` mit ungesichertem Text. */
const unsavedEmbed = (app: App, path: string) => editingEmbeds(app, path).find((e) => e.dirty === true);

/** Sichert erst, wenn die Ansicht den Stand der Platte kennt, sonst überschriebe sie eine frische Änderung eines anderen Plugins (`saveSeen`). Führt sie `lastSavedData` nicht, sichert sie gleich: Hier
 *  muss der Text auf die Platte. */
const saveNow = (app: App, view: MarkdownView): Promise<void> => ((view as { lastSavedData?: unknown }).lastSavedData === undefined ? view.save() : saveSeen(app, view));

/** Wartet, bis keine Ansicht der Notiz `path` lädt, sichert oder wechselt, und sichert ungesicherten Text. Kommt sie nicht zur Ruhe, wirft es `NoteBusyError`, scheitert das Sichern,
 *  `NoteNotSavedError`; beide nennen die Notiz. Danach ohne weiteres `await` handeln. Ist die Notiz nirgends offen, geschieht nichts. `true`: Es kam ungesicherter Text auf die Platte; wer sie vorher gelesen hat, liest neu. */
export async function flushNote(app: App, path: string): Promise<boolean> {
  let wrote = false;
  for (let i = 0; i < ROUNDS; i++) {
    const busy = noteQuiet(app, path);
    if (busy !== null) {
      // Bei mehreren Bereichen sichert schon das Warten.
      wrote = true;
      if (!(await busy)) throw new NoteBusyError(path, noteBusyText(path));
      continue;
    }
    const unsaved = unsavedView(app, path), embed = unsavedEmbed(app, path);
    if (unsaved === undefined && embed === undefined) return wrote;
    wrote = true;
    try { await (unsaved === undefined ? embed!.save(embed!.editor.getValue(), true) : saveNow(app, unsaved)); } catch (error) { throw new NoteNotSavedError(path, error); }
  }
  if (noteQuiet(app, path) !== null || unsavedView(app, path) !== undefined || unsavedEmbed(app, path) !== undefined) throw new NoteBusyError(path, noteBusyText(path));
  return wrote;
}
