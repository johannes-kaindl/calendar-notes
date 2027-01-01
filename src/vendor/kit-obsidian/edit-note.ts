// vendored from obsidian-kit@0.178.0, src/obsidian/edit-note.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Eine Notiz ändern wie mit `vault.process`, aber so, dass die Änderung auch dann bleibt, wenn die Notiz offen ist. `vault.process`, `processFrontMatter`, `vault.append` und `vault.modify` schreiben nur die
// Datei: Steht im offenen Editor Ungesichertes, legt Obsidian beim nächsten Sichern den alten Text darüber, und wer schon Erfolg gemeldet hat, hat etwas Falsches gemeldet.
//
// Der Vertrag, für beide Funktionen:
// - **Kehrt der Aufruf zurück, steht die Änderung in der Notiz auf der Platte.** Sonst wirft er, und der Text des Fehlers nennt die Notiz in der Sprache des Plugins und lässt sich so anzeigen.
//   Gezählt oder gemeldet wird also erst nach dem `await`; ein Wurf ist nie „geändert“. Das gilt auch für „nichts zu tun“ (`changed: false`, `same`): Trägt der offene Editor den Text schon, die Platte
//   aber noch nicht, wird jetzt gesichert, und gelingt das nicht, wirft es.
// - **Der Text kommt aus der Quelle, über die geschrieben wird:** dem offenen Editor samt Ungesichertem (Zeilenenden `\n`), sonst der Datei mit ihren eigenen Zeilenenden. Wer mit einem früher gelesenen
//   Text vergleicht, nimmt deshalb `sameNoteText` oder gleich `replaceNote`.
// - **Ein BOM sieht `next` nie**, `before` und `after` tragen auch keins. In der Datei bleibt es stehen, wenn die Notiz geschlossen oder in der Leseansicht offen ist; im offenen Editor sichert Obsidian ohne BOM, auch nach einer Eingabe des Nutzers. So ist der Text derselbe wie aus `vault.read`, und ein Leser für den Kopf der Notiz findet ihn.
// - **`next` ist rein.** Es darf mehrmals laufen. Wirft es, ist nichts geschrieben, und der Wurf kommt unverändert an.
// - **Solange Obsidians Frage zu den Links nach einem Umbenennen offen ist, schreibt auch hiermit niemand in eine beteiligte Notiz:** Obsidian setzt die neuen Links danach an die alten Stellen. Das hält der
//   Aufrufer ein.
// - Weiter Getipptes daneben stört nicht: Geprüft werden die geänderten Zeilen. Hat jemand genau diese inzwischen überschrieben, gilt die Änderung als nicht bestätigt.
import { TFile, type App } from "obsidian";
import type { BlockConfirm } from "../kit/block-writer";
import { editConfirmed, swapConfirmed } from "../kit/edit-confirmed";
import { NoteAlteredError, NoteFieldRevertError, NoteNotUtf8Error, type EditFailure } from "../kit/note-edit";
import { errorMessage } from "../code-kit/error-message";
import { getLang } from "../code-kit/i18n";
import { noteName } from "../code-kit/rel-path";
import { obsidianWritePorts } from "./write-ports";

export interface NoteEdit {
  /** `false`: `next` ließ den Text, wie er war, oder gab `null` zurück. */
  changed: boolean;
  before: string;
  after: string;
}

/** Nicht bestätigt: Der Text auf der Platte trägt die Änderung nicht, oder niemand weiß es. Wer Klartext ersetzt, behandelt die Notiz danach als unverändert. `cause` ist der Fehler des Schreibens, wenn es
 *  einen gab. */
export class NoteNotSavedError extends Error {
  constructor(readonly path: string, cause?: unknown) {
    const name = noteName(path), why = cause === undefined ? "" : errorMessage(cause);
    const de = getLang() === "de";
    // Die Sätze von `NoteAlteredError` und `NoteFieldRevertError` stehen für sich: „nicht gesichert“ davor lüde ein, den Befehl zu wiederholen, obwohl die Notiz schon geändert ist.
    super(cause instanceof NoteAlteredError || cause instanceof NoteFieldRevertError ? why : why !== ""
      ? de ? `Die Änderung an „${name}“ ist nicht gesichert: ${why}` : `The change to “${name}” was not saved: ${why}`
      : de ? `Die Änderung an „${name}“ ist nicht gesichert. Sieh in der Notiz nach und versuch es noch einmal.` : `The change to “${name}” was not saved. Check the note and try again.`, { cause });
    this.name = "NoteNotSavedError";
  }
}

/** Für `writeBlockBody` und `replaceLines` (`../pure/block-writer`), wenn der Aufrufer danach einen Erfolg meldet: Sie kehren erst zurück, wenn die Änderung in der Datei steht, und werfen sonst
 *  `NoteNotSavedError`. */
export const CONFIRMED: BlockConfirm = { edit: editConfirmed, unsaved: (path) => new NoteNotSavedError(path) };

/** Die Notiz gibt es nicht, oder sie lässt sich nicht lesen; nichts geschrieben. */
export class NoteUnreadableError extends Error {
  constructor(readonly path: string, cause?: unknown) {
    const name = noteName(path), de = getLang() === "de";
    super(cause === undefined
      ? de ? `Die Notiz „${name}“ gibt es nicht.` : `There is no note “${name}”.`
      : de ? `„${name}“ lässt sich nicht lesen: ${errorMessage(cause)}` : `“${name}” cannot be read: ${errorMessage(cause)}`, { cause });
    this.name = "NoteUnreadableError";
  }
}

/** Der Fehler von `editAtomic` als Satz, der die Notiz nennt. */
function named(app: App, path: string, r: { reason: EditFailure; error: unknown }): unknown {
  if (r.reason === "busy" || r.error instanceof NoteNotUtf8Error) return r.error;
  if (r.reason === "write-failed") return new NoteNotSavedError(path, r.error);
  return app.vault.getAbstractFileByPath(path) instanceof TFile ? new NoteUnreadableError(path, r.error) : new NoteUnreadableError(path);
}

const BOM = "\uFEFF";
const bare = (text: string): string => (text.startsWith(BOM) ? text.slice(1) : text);
const pathOf = (note: TFile | string): string => (typeof note === "string" ? note : note.path);

/** Ändert die Notiz aus ihrem aktuellen Text. `next` gibt den neuen Text oder `null` (nichts schreiben) zurück. */
export async function editNote(app: App, note: TFile | string, next: (text: string) => string | null): Promise<NoteEdit> {
  const path = pathOf(note);
  const r = await editConfirmed<{ before: string; after: string }>(obsidianWritePorts(app), path, (raw) => {
    const before = bare(raw), wanted = next(before);
    const after = wanted === null ? before : bare(wanted);
    return { outcome: { before, after }, next: wanted === null ? null : raw.slice(0, raw.length - before.length) + after };
  });
  if (r.kind === "error") throw named(app, path, r);
  if (!r.persisted) throw new NoteNotSavedError(path);
  return { changed: r.changed, ...r.outcome };
}

/** Ersetzt einen früher gelesenen Text im Ganzen, nur wenn die Notiz ihn noch trägt (ohne BOM verglichen, `\r\n` wie `\n`; ihre Zeilenenden bleiben). `stale`: Die Notiz ist inzwischen anders, auch durch
 *  Ungesichertes im offenen Editor; nichts geschrieben. `same`: Sie trägt `next` schon. */
export async function replaceNote(app: App, note: TFile | string, expected: string, next: string): Promise<"replaced" | "same" | "stale"> {
  const path = pathOf(note);
  const r = await swapConfirmed(obsidianWritePorts(app), path, expected, next);
  if (r.kind === "error") throw named(app, path, r);
  if (r.kind === "stale") return "stale";
  if (!r.persisted) throw new NoteNotSavedError(path);
  return r.kind === "same" ? "same" : "replaced";
}
