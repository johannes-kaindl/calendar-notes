// vendored from obsidian-kit@0.178.0, src/obsidian/write-ports.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Herkunft: 3d-codeblocks `src/obsidian/write-ports.ts` (gehoben 2026-11-02, nur der Import auf
// `../pure/block-writer` ist angepasst).
// Die Obsidian-Seite der Schreib-Ports aus `block-writer.ts`. Bewusst winzig:
// alle Entscheidungen liegen im testbaren Schreiber, hier ist nur der Zugriff.
import { FileView, MarkdownView, TFile, parseYaml, type App, type Editor } from "obsidian";
import { getLang } from "../code-kit/i18n";
import { noteName } from "../code-kit/rel-path";
import { mainMarkdownView } from "./main-markdown-view";
import { cellOpen, editingEmbeds, embedTarget, noteQuiet, saveSeen } from "./note-settled";
import type { EditorHandle, WritePorts } from "../kit/block-writer";
import { locateFrontmatter } from "../kit/frontmatter";
import { defaultSleep } from "../kit/note-edit";
import { strictText } from "../kit/strict-text";

/** Der Quell-Editor der Notiz `path`: ein Markdown-Blatt, das sie im Quellmodus (Live-Vorschau zählt dazu) zeigt, sonst eine Canvas-Karte oder die Seitenvorschau, in der sie bearbeitet wird, sonst `null`.
 *  Zeigen mehrere Blätter sie, gilt das mit ungesichertem Text (`dirty`, nicht in
 *  Obsidians Typen), dann das zuletzt benutzte, dann das erste: Obsidian gleicht die Ansichten erst nach einigen Millisekunden ab, und bis dahin überschriebe die eine das Getippte der anderen.
 *  Die eine Suche des Kits (Welle 48, D6).
 *  Zusammen mit `editAtomic`/`readNoteText` aus `../pure/note-edit` ist das „Editor, wenn offen, sonst `vault.process`, als eine Transaktion“. */
export function sourceEditor(app: App, path: string): Editor | null {
  const open: MarkdownView[] = [];
  for (const leaf of app.workspace.getLeavesOfType("markdown")) {
    const view = leaf.view;
    // `getMode() === "source"` ist nicht optional: im Lesemodus existiert
    // `view.editor`, ist aber nicht der Puffer, den Obsidian anzeigt und
    // speichert. Ein `replaceRange` darauf verpufft LAUTLOS — kein Wurf,
    // kein Fehler, der Aufrufer meldet "View saved" und die Notiz bleibt
    // unveraendert. Ohne den Modus-Check ist das Speichern im Lesemodus
    // also kaputt und sieht dabei aus wie Erfolg. Mit dem Check faellt es
    // auf `vault.process` zurueck, das genau dafuer gebaut ist.
    //
    // Nicht abbrechen, wenn ein Blatt im Lesemodus passt: dieselbe Notiz
    // kann in zwei Blaettern offen sein (eins lesend, eins bearbeitend) —
    // dann gehoert der Editor-Pfad dem bearbeitenden.
    if (view instanceof MarkdownView && view.file?.path === path && view.getMode() === "source") open.push(view);
  }
  const [first, ...more] = open;
  if (first === undefined) return embedTarget(app, path)?.editor ?? null;
  if (more.length === 0) return first.editor;
  const unsaved = open.filter((view) => (view as { dirty?: unknown }).dirty === true);
  const among = unsaved.length > 0 ? unsaved : open;
  const used = mainMarkdownView(app)?.view;
  return (among.find((view) => view === used) ?? among[0] ?? first).editor;
}

/** Die Meldung, wenn Obsidian die Notiz auch nach dem Warten noch lädt oder sichert; in der Sprache des Plugins, mit dem Namen der Notiz. */
export function noteBusyText(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  return getLang() === "de"
    ? `„${name}“ wird noch geladen oder gesichert; nichts geschrieben. Versuch es gleich noch einmal.`
    : `“${name}” is still being loaded or saved; nothing was written. Try again in a moment.`;
}

/** Die Meldung, wenn die Schreibmarke in der Seitenleiste in dem Feld steht, das sich ändern soll; in der Sprache des Plugins, mit den Namen von Notiz und Feld. */
export function noteFieldText(path: string, field: string): string {
  return getLang() === "de"
    ? `„${noteName(path)}“ ist nicht geändert: In der Seitenleiste steht die Schreibmarke im Feld „${field}“. Verlasse es zuerst, dann versuch es noch einmal.`
    : `“${noteName(path)}” was not changed: in the sidebar, the cursor is in the property “${field}”. Leave it first, then try again.`;
}

/** Die Meldung, wenn geschrieben ist, das geänderte Feld der Seitenleiste aber betreten wurde, bevor es den neuen Wert zeigte; in der Sprache des Plugins, mit den Namen von Notiz und Feld. */
export function noteFieldRevertText(path: string, field: string): string {
  return getLang() === "de"
    ? `„${noteName(path)}“ ist geändert, aber in der Seitenleiste wurde das Feld „${field}“ betreten, bevor dort der neue Wert stand. Beim Verlassen kann der alte Wert zurückkommen. Sieh in der Notiz nach, bevor du es noch einmal versuchst, sonst steht etwas doppelt da.`
    : `“${noteName(path)}” was changed, but in the sidebar the property “${field}” was entered before it showed the new value. Leaving it can bring the old value back. Check the note before you try again, or something may be written twice.`;
}

/** Die Meldung, wenn die Datei nicht in UTF-8 gespeichert ist; in der Sprache des Plugins, mit dem Namen der Notiz. */
export function noteNotUtf8Text(path: string): string {
  const name = noteName(path);
  return getLang() === "de"
    ? `„${name}“ ist nicht in UTF-8 gespeichert; nichts geschrieben, sonst gingen Umlaute und Sonderzeichen verloren. Speichere die Datei in einem anderen Editor als UTF-8.`
    : `“${name}” is not saved as UTF-8; nothing was written, because its special characters would be lost. Save the file as UTF-8 in another editor.`;
}

/** Die Meldung, wenn der Editor nach dem Schreiben nicht den geplanten Text trägt (`changed`: auch nicht mehr den alten); in der Sprache des Plugins, mit dem Namen der Notiz. */
export function noteAlteredText(path: string, changed: boolean): string {
  const name = noteName(path);
  if (getLang() === "de") return changed
    ? `„${name}“ ist geändert, aber anders als geplant, vielleicht hat ein anderes Plugin mitgeschrieben. Sieh in der Notiz nach, oder mach die Änderung rückgängig.`
    : `„${name}“ ist nicht geändert: Der Editor hat die Änderung abgelehnt, vielleicht wegen eines anderen Plugins.`;
  return changed
    ? `“${name}” was changed, but not as intended; another plugin may have added something. Check the note, or undo the change.`
    : `“${name}” was not changed: the editor refused the change, possibly because of another plugin.`;
}

const viewsOf = (app: App, path: string, editor: EditorHandle): MarkdownView[] => app.workspace.getLeavesOfType("markdown").map((leaf) => leaf.view)
  .filter((view): view is MarkdownView => view instanceof MarkdownView && view.file?.path === path && view.editor === editor);

/** Das Eigenschaften-Feld in `view`, in dem die Schreibmarke steht (auch in seinem Namen), sonst `null`. Obsidian führt den Namen an der Zeile klein geschrieben. */
function openField(view: FileView): { el: HTMLElement; key: string } | null {
  const el = view.containerEl.ownerDocument.activeElement as HTMLElement | null;
  if (el === null || !view.containerEl.contains(el)) return null;
  const key = el.closest(".metadata-property")?.getAttribute("data-property-key");
  return typeof key === "string" ? { el, key } : null;
}

/** Ist das Feld (klein geschrieben, wie Obsidian es an der Zeile führt) von `before` nach `after` ein anderes, in Namen oder Wert? Eigenschaften, die kein YAML sind, gelten als geändert. */
function fieldChange(before: string, after: string): (key: string) => boolean {
  const [old, now] = [before, after].map((text) => locateFrontmatter(text)?.raw ?? "") as [string, string];
  if (old === now) return () => false;
  const fields = (raw: string): [string, unknown][] => Object.entries(Object(parseYaml(raw)) as object);
  try {
    const [a, b] = [fields(old), fields(now)], field = (all: [string, unknown][], key: string): string => JSON.stringify(all.filter(([name]) => name.toLowerCase() === key));
    return (key) => field(a, key) !== field(b, key);
  } catch { return () => true; }
}

/** Die Ansichten „Dateieigenschaften“ dieser Notiz: mit Datei, aber keine Markdown-Ansicht. Wo sie liegen und in welchem Fenster, ist gleich. */
function propertyPanes(app: App, path: string): FileView[] {
  const panes: FileView[] = [];
  app.workspace.iterateAllLeaves(({ view }) => { if (!(view instanceof MarkdownView) && view instanceof FileView && view.file?.path === path) panes.push(view); });
  return panes;
}

/** Was eine Zeile der Eigenschaften zeigt, in jeder Feldart (Zahl, Datum und Kästchen stehen in `input`). */
const rowFace = (row: HTMLElement): string => JSON.stringify([row.textContent, ...Array.from(row.querySelectorAll("input"), (i) => [i.value, i.checked])]);

/** So oft wird nachgesehen, ob die Seitenleiste den neuen Stand zeigt. Gezählt statt gestoppt: Steht das Fenster still, zählt die Zeit nicht. */
const SHOWN_LOOKS = 50;
const SHOWN_EVERY_MS = 5;
const TOUCHES = ["mousedown", "click", "keydown"] as const;

/** Wartet auf die Zeilen `old` der Seitenleiste (`WritePorts.fieldsShown`). In einem verdeckten Fenster klickt niemand, und die Uhr geht dort langsam. */
async function untilShown(path: string, old: { doc: Document; row: HTMLElement; face: string }[]): Promise<string | null> {
  let caught: string | null = null;
  const still = (): typeof old => old.filter(({ row, face }) => row.isConnected && rowFace(row) === face);
  // Was die Zeile im Augenblick des Betretens zeigt, entscheidet: Den alten Wert sichert Obsidian beim Verlassen, den neuen nicht. Wer nur ab und zu nach dem Fokus sieht, verwechselt beides.
  // Einen Link tauscht Obsidian erst beim Klick oder Tastendruck gegen das Feld mit seinem Quelltext; dort zählt, was die Zeile davor zeigte.
  let touched: typeof old = [];
  const touch = (): void => { touched = still(); };
  const entered = (event: FocusEvent): void => {
    const hit = [...still(), ...touched].find(({ row }) => row.contains(event.target as Node | null));
    if (hit !== undefined) caught ??= noteFieldRevertText(path, hit.row.getAttribute("data-property-key") ?? "");
  };
  const docs = new Set(old.map(({ doc }) => doc));
  for (const doc of docs) {
    for (const type of TOUCHES) doc.addEventListener(type, touch, true);
    doc.addEventListener("focus", entered, true);
  }
  try {
    for (let look = 0; look < SHOWN_LOOKS && caught === null; look++) {
      old = still().filter(({ doc }) => !doc.hidden);
      if (old.length === 0) break;
      await defaultSleep(SHOWN_EVERY_MS);
    }
    return caught;
  } finally {
    for (const doc of docs) {
      for (const type of TOUCHES) doc.removeEventListener(type, touch, true);
      doc.removeEventListener("focus", entered, true);
    }
  }
}

export function obsidianWritePorts(app: App): WritePorts {
  return {
    editorFor(path: string): EditorHandle | null {
      return sourceEditor(app, path);
    },
    settled: (path) => noteQuiet(app, path),
    busyText: noteBusyText,
    isUtf8: async (path) => strictText(await app.vault.adapter.readBinary(path)) !== null,
    notUtf8Text: noteNotUtf8Text,
    alteredText: noteAlteredText,
    async save(path, editor): Promise<void> {
      const embed = editingEmbeds(app, path).find((e) => e.editor === editor);
      if (embed !== undefined) await embed.save(editor.getValue(), true);
      for (const view of viewsOf(app, path, editor)) await saveSeen(app, view);
    },
    // Tippt gerade jemand in einer Tabellenzelle, schlösse der Anlass `set` sie, und das Getippte käme nirgends mehr an (25 von 25 Mal, gemessen in 1.16.2, Welle 50).
    inView: (path, editor) => { const views = viewsOf(app, path, editor); return views.length > 0 && !views.some(cellOpen); },
    // Wie `saveFrontmatter` in Obsidian: `setViewData` geht am Filter des Editors vorbei und zieht die Anzeige der Eigenschaften nach; für ungesichert hält es die Notiz erst mit `requestSave`.
    setText(path, editor, text): void {
      for (const view of viewsOf(app, path, editor)) { view.setViewData(text, false); view.requestSave(); }
    },
    // Obsidian zeichnet ein Feld mit der Schreibmarke nicht neu und sichert beim Verlassen, was darin steht: So kam der alte Wert über den neuen (gemessen in 1.16.2). In einem anderen Feld tippt die Person weiter.
    leaveField(path, before, after): boolean {
      let left = false;
      for (const { view } of app.workspace.getLeavesOfType("markdown")) {
        if (!(view instanceof MarkdownView) || view.file?.path !== path) continue;
        const field = openField(view);
        if (field === null || (before !== undefined && after !== undefined && !fieldChange(before, after)(field.key))) continue;
        field.el.blur();
        // Behält das Feld den Fokus, zählt es nicht: Der Schreiber finge sonst endlos von vorn an.
        left ||= view.containerEl.ownerDocument.activeElement !== field.el;
      }
      return left;
    },
    heldField(path, before, after): string | null {
      const changes = fieldChange(before, after);
      const held = propertyPanes(app, path).map(openField).find((field) => field !== null && changes(field.key));
      return held ? noteFieldText(path, held.key) : null;
    },
    // Obsidian zeichnet die Zeilen erst rund 14 ms nach dem Schreiben neu (gemessen in 1.16.2), nach einem Stillstand des Fensters später.
    fieldsShown(path, before, after): Promise<string | null> | null {
      const changes = fieldChange(before, after);
      const old = propertyPanes(app, path).flatMap(({ containerEl }) => Array.from(containerEl.querySelectorAll<HTMLElement>(".metadata-property"))
        .filter((row) => changes(row.getAttribute("data-property-key") ?? "")).map((row) => ({ doc: containerEl.ownerDocument, row, face: rowFace(row) })));
      return old.length === 0 ? null : untilShown(path, old);
    },
    vault: {
      async read(path: string): Promise<string> {
        const file = app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) throw new Error(`Note not found: ${path}`);
        return app.vault.read(file);
      },
      async process(path: string, fn: (text: string) => string): Promise<void> {
        const file = app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) throw new Error(`Note not found: ${path}`);
        // `vault.process` liest, ruft `fn` und schreibt selbst atomar (siehe obsidian.d.ts:
        // "Atomically read, modify, and save"). Nicht vorher selbst lesen und den Text hier
        // festhalten — das waere ein Schnappschuss, der zwischen Aufbau und Aufruf veralten
        // kann. Ein Wurf in `fn` propagiert unveraendert (kein try/catch): das ist Absicht,
        // `writeBlockBody` faengt `BlockChangedError` gezielt ab, alles andere zeigt `save()`
        // in `block-child.ts` als generischen Fehler an.
        await app.vault.process(file, fn);
      },
    },
  };
}
