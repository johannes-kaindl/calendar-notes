// vendored from obsidian-kit@0.171.2, src/obsidian/foreign-note.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Fremder Text (Modell, Server, Datei, Transkript) in einer Notiz: Er bleibt dort Text. `pure/quiet-note` mit Obsidians YAML-Leser, nur für `.md`.
// `createNote`, `createExclusive` und `appendOrCreateNote` rufen das selbst (`origin`); einzeln brauchen es Schreibwege in bestehende Notizen und alle, die sich den geschriebenen Text merken.
import { parseYaml } from "obsidian";
import { quietMarkdown } from "../kit/quiet-code";
import { quietNote, quietNoteMarks } from "../kit/quiet-note";

/** Woher der Text stammt.
 *  - `"own"`: vom Nutzer getippt, seine Vorlage oder eine Kopie seiner Notiz. Er bleibt, wie er ist.
 *  - `"foreign"`: von einem Modell, einem Server oder aus einer fremden Datei. `<%` und jede Abfrage werden Text.
 *  - weggelassen: nur `<%` wird Text. Für Text des Plugins, in dem eigene Abfragen stehen können. */
export type NoteOrigin = "own" | "foreign";

const isNote = (path: string): boolean => /\.md$/i.test(path);

/** Der Text, mit dem eine neue Notiz angelegt wird. */
export const newNoteText = (path: string, text: string, origin?: NoteOrigin): string => editedNoteText(path, "", text, origin);

/** Der Text, der `before` in einer bestehenden Notiz ersetzt: Was dort stand, bleibt; nur Neues wird Text. */
export const editedNoteText = (path: string, before: string, after: string, origin?: NoteOrigin): string =>
  origin === "own" || !isNote(path) ? after : (origin === "foreign" ? quietNote : quietNoteMarks)(after, before, parseYaml);

/** Fremder Text, der als Stück in eine bestehende Notiz kommt: angehängt, eingefügt oder über eine Markierung. `before` und `after` ist, was dort davor und dahinter steht (erst zusammen wird aus zwei
 *  harmlosen Hälften etwas), `keep` der Text, den das Stück ersetzt: Was darin schon stand, bleibt. Ein zweiter Durchgang ändert nichts. */
export const foreignPiece = (path: string, text: string, place: { before?: string; after?: string; keep?: string } = {}): string => {
  const { before = "", after = "", keep } = place;
  return isNote(path) ? quietMarkdown(text, { around: { before, after }, ...(keep === undefined ? {} : { keep }) }) : text;
};
