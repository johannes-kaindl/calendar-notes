// vendored from obsidian-kit@0.173.0, src/obsidian/edit-frontmatter.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Eigenschaften einer Notiz ändern wie `fileManager.processFrontMatter`, aber über `editNote`: im offenen Editor, sonst an der Datei. Obsidians Fassung schreibt nur die Datei; steht in der offenen Notiz
// Ungesichertes, sichert Obsidian danach den alten Kopf darüber, und die Änderung ist ohne Meldung weg (gemessen im echten Obsidian 1.16.2, Welle 50). Lesen und Schreiben des Kopfs folgen Obsidians
// Funktion (gelesen in 1.16.2): `parseYaml`, `fn` ändert die Felder an Ort und Stelle, `stringifyYaml` schreibt den ganzen Kopf neu, ohne Felder entfällt er. Anders als dort verdeckt ein BOM am
// Anfang einer geschlossenen Notiz den Kopf nicht (`editNote` reicht ihn nicht weiter), sonst stünde danach ein zweiter davor. Steht zwischen den Strichen etwas anderes als Eigenschaften, wirft der Aufruf:
// Obsidian überschreibt dort einen Absatz ohne Meldung, und bei einer Liste verliert es die Änderung (gemessen in 1.16.2). Für fremde Notizen, deren Kopf Zeile für Zeile stehen bleiben soll, ist `patchFrontmatter` da.
// Herkunft: koda-agent (Welle 50, Schreibweg).
import { getFrontMatterInfo, parseYaml, stringifyYaml, type App, type TFile } from "obsidian";
import { errorMessage } from "../code-kit/error-message";
import { getLang } from "../code-kit/i18n";
import { isRecord } from "../code-kit/is-record";
import { noteName } from "../code-kit/rel-path";
import { isEscapedField, quietHead, quietNewValue } from "../kit/quiet-marks";
import { editNote, type NoteEdit } from "./edit-note";

/** Der Kopf der Notiz lässt sich nicht als Eigenschaften lesen (kaputtes YAML, eine Liste, ein Absatz zwischen zwei Trennlinien); nichts geschrieben. */
export class PropertiesUnreadableError extends Error {
  constructor(readonly path: string, cause: unknown) {
    super(getLang() === "de"
      ? `Die Eigenschaften von „${noteName(path)}“ lassen sich nicht lesen: ${errorMessage(cause)}`
      : `The properties of “${noteName(path)}” cannot be read: ${errorMessage(cause)}`, { cause });
    this.name = "PropertiesUnreadableError";
  }
}

const NO_PROPERTIES = { de: "Zwischen den ersten beiden Zeilen „---“ steht etwas anderes", en: "there is something else between the first two “---” lines" };

/** Der Text mit den Eigenschaften, die `fn` hinterlässt; für `editFrontmatter` und für Aufrufer, die im selben Zug noch etwas am Text ändern. `foreign` wird erst nach `fn` gelesen. Wirft bei einem Kopf, der keine Eigenschaften trägt: Ihn als leer zu nehmen, löschte, was dort steht. */
export function withProperties(path: string, text: string, fn: (fields: Record<string, unknown>) => void, foreign: readonly string[]): string {
  const info = getFrontMatterInfo(text);
  let parsed: unknown = null;
  try { if (info.exists) parsed = parseYaml(info.frontmatter); } catch (error) { throw new PropertiesUnreadableError(path, error); }
  if (parsed !== null && parsed !== undefined && !isRecord(parsed)) throw new PropertiesUnreadableError(path, new Error(NO_PROPERTIES[getLang() === "de" ? "de" : "en"]));
  const fields = parsed ?? {};
  // Vor `fn`: was `quietHead` bis 0.171.1 geschrieben hat, also im Wert `<%` trägt und im Rohtext nicht. `stringifyYaml` schreibt es offen aus.
  const kept = Object.keys(fields).filter((key) => isEscapedField(text, key, fields[key], parseYaml));
  const had = new Map(Object.entries(structuredClone(fields)));
  fn(fields);
  if (Object.keys(fields).length === 0) return info.exists ? text.slice(info.contentStart) : text;
  const yaml = stringifyYaml(fields);
  // Obsidians `to` zählt den Umbruch vor der schließenden Zeile mit, das der Testfassung nicht.
  return quietHead(info.exists ? `${text.slice(0, info.from)}${yaml}${text.slice(info.to).replace(/^\r?\n/, "")}` : `---\n${yaml}---\n${text}`, [...kept, ...foreign], parseYaml,
    // Was in einem solchen Feld schon offen stand, gehört der Person: Ein ergänztes Schlagwort macht den eigenen Befehl in derselben Liste nicht zu Text.
    (key, value) => quietNewValue(value, had.get(key), info.exists ? info.frontmatter : ""));
}

/** Ändert die Eigenschaften der Notiz; der Vertrag ist der von `editNote`: Kehrt es zurück, steht die Änderung auf der Platte, sonst wirft es mit einem Satz, der die Notiz nennt. `fn` darf mehrmals laufen
 *  und bekommt jedes Mal frisch gelesene Felder. Ein Wurf in `fn` schreibt nichts und kommt unverändert an. Ein Feld, das `quietHead` geschützt hat, bleibt geschützt; `foreign` nennt die Felder, in die
 *  `fn` selbst fremden Text schreibt: Dort bekommt das Neue das Zeichen, ein eigener Befehl oder eine eigene Abfrage darin bleibt. */
export function editFrontmatter(app: App, note: TFile | string, fn: (fields: Record<string, unknown>) => void, foreign: readonly string[] = []): Promise<NoteEdit> {
  return editNote(app, note, (text) => withProperties(typeof note === "string" ? note : note.path, text, fn, foreign));
}
