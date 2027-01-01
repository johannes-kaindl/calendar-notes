// vendored from obsidian-kit@0.178.0, src/obsidian/path-reservation.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { normalizePath, type App, type TFile } from "obsidian";
import { errorMessage } from "../code-kit/error-message";
import { newNoteText, type NoteOrigin } from "./foreign-note";

/** Pfad-Reservierung gegen gleichzeitiges Anlegen (seit Welle 38, B2; aus `createNote`, K3, herausgezogen).
 *  Anlass: Obsidians `vault.create` und `createBinary` werfen bei zwei gleichzeitigen Aufrufen mit demselben Pfad nicht; beide melden Erfolg, der zweite überschreibt den ersten (gemessen 1.15,
 *  Pilot `auswahl-notiz` K3 und B2, je erster Lauf rot). Ein Schreiber, der „prüfen, dann anlegen“ macht, reserviert den Pfad synchron zwischen Prüfung und Anlegen und gibt ihn danach frei:
 *  - `reservePath(app, path)` reserviert ohne `await` und liefert die Freigabe, oder `null`, wenn ein anderer Aufruf den Pfad gerade anlegt.
 *  - `pathReserved(app, path)` liefert dann ein Versprechen, das mit der Freigabe erfüllt wird (warten und neu prüfen), sonst `null`.
 *  - Schlüssel ohne Groß-/Kleinschreibung (ein Dateisystem wie macOS unterscheidet sie nicht).
 *  - Die Tabelle hängt über `Symbol.for("obsidian-kit.path-reservations")` am `app.vault`, gilt also auch zwischen Plugins mit eigener vendorter Kopie. **Ihre Form (`Map<string, Promise<void>>`) ist
 *    deshalb ein Vertrag zwischen Kit-Ständen und wird nie geändert**; ein anderer Bedarf bekommt ein neues Symbol.
 *  Benannte Grenze: ein Schreiber, der `vault.create` selbst ruft, sieht die Reservierung nicht. Träger: `createExclusive` (unten), `createNote` (`create-note`), `createAttachmentFile` (`panel-accept`); Verschieber halten Ausgang und Ziel (`note-folder`, `acquirePaths`). */

const KEY = Symbol.for("obsidian-kit.path-reservations");

function table(app: App): Map<string, Promise<void>> {
  const v = app.vault as unknown as { [KEY]?: Map<string, Promise<void>> };
  return (v[KEY] ??= new Map<string, Promise<void>>());
}

/** Reserviert `path` synchron. `null`, wenn er schon reserviert ist; sonst die Freigabe (mehrfaches Rufen ist harmlos). */
export function reservePath(app: App, path: string): (() => void) | null {
  const t = table(app);
  const key = path.toLowerCase();
  if (t.has(key)) return null;
  let done!: () => void;
  const settled = new Promise<void>((resolve) => { done = resolve; });
  t.set(key, settled);
  return () => {
    if (t.get(key) === settled) t.delete(key);
    done();
  };
}

/** Wird `path` gerade angelegt: ein Versprechen, das mit der Freigabe erfüllt wird; sonst `null`. */
export function pathReserved(app: App, path: string): Promise<void> | null {
  return table(app).get(path.toLowerCase()) ?? null;
}

/** Reserviert alle `paths` (ohne Groß-/Kleinschreibung je einmal) auf einmal; die Rückgabe gibt sie frei. Ist einer belegt, wartet sie, **ohne selbst etwas zu halten**, und prüft dann alle neu.
 *  Wer schon einen der Pfade hält, ruft das nicht (er wartete auf sich selbst). */
export async function acquirePaths(app: App, paths: readonly string[]): Promise<() => void> {
  const wanted = [...new Map(paths.map((p) => [p.toLowerCase(), p])).values()];
  for (;;) {
    const busy = wanted.map((p) => pathReserved(app, p)).find((waiting) => waiting !== null);
    if (busy === undefined || busy === null) break;
    await busy;
  }
  // Ohne `await` seit der Prüfung: jede Reservierung gelingt.
  const releases = wanted.map((p) => reservePath(app, p));
  return () => { for (const release of releases) release?.(); };
}

/** Legt `path` mit `data` an, ohne je zu überschreiben oder zu nummerieren: fester Pfad (Welle 49, Bestellung u-a, für Schreiber, deren Name feststeht; wer nummerieren will, nimmt `createNote`).
 *  `null` heißt belegt oder gerade von einem anderen Aufruf reserviert; dann ist nichts geschrieben. Andere Fehler werfen.
 *  Versteckte Pfade (ein Abschnitt mit `.` am Anfang) werfen vor dem Schreiben: der Vault indiziert sie nicht, `create` schriebe und lieferte nichts zurück. Den Elternordner legt der Aufrufer an.
 *  Belegt heißt: der Vault kennt den Pfad oder der Adapter meldet ihn (auch eine nicht gelistete Datei und, ohne Groß-/Kleinschreibung des Dateisystems, eine andere Schreibweise).
 *  Text in einer Notiz (`.md`) geht durch `newNoteText`: `origin` sagt, woher er stammt (`foreign-note`). Wer sich den geschriebenen Text merkt, bildet ihn vorher selbst damit.
 *
 *  **Grenze (Lesson 2026-12-15, gemessen 1.15.1):** `vault.create` prüft erst und schreibt dann. Eine Datei, die in diesem Fenster an den Pfad VERSCHOBEN wird, überschreibt es; die Reservierung
 *  sieht nur, wer sie nutzt. Hier liegt die letzte Vault-Prüfung ohne `await` direkt vor `create`, das Fenster bleibt aber in Obsidians eigenem Code. Wer Dateien an einen Pfad verschiebt,
 *  den jemand anlegen könnte, reserviert ihn (`reservePath`). Ein Ordner, auf den ein fremdes Plugin mit eigener Notiz antwortet, ist damit nicht abgedeckt (siehe `note-folder`). */
export async function createExclusive(app: App, path: string, data: string | ArrayBuffer, origin?: NoteOrigin): Promise<TFile | null> {
  const target = normalizePath(path);
  if (target.split("/").some((part) => part.startsWith("."))) throw new Error(`createExclusive: hidden path ${target}`);
  const release = reservePath(app, target);
  if (release === null) return null;
  try {
    if (await app.vault.adapter.exists(target)) return null;
    // Ohne `await` zwischen dieser Prüfung und dem Anlegen: ein inzwischen abgeschlossenes Verschieben steht schon in der Dateitabelle.
    if (app.vault.getAbstractFileByPath(target) !== null) return null;
    const file = typeof data === "string" ? await app.vault.create(target, newNoteText(target, data, origin)) : await app.vault.createBinary(target, data);
    // Ohne Datei zurück wurde geschrieben, aber nicht indiziert: nie als „belegt“ melden.
    if (!file) throw new Error(`createExclusive: written but not indexed ${target}`);
    return file;
  } catch (error) {
    if (/already exists/i.test(errorMessage(error))) return null;
    throw error;
  } finally {
    release();
  }
}
