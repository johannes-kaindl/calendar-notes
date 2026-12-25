// vendored from obsidian-kit@0.171.1, src/obsidian/pick-note.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Lets the user pick a file in Obsidian's own fuzzy dialog (`FuzzySuggestModal`, the quick switcher's control: no own frontend, UI-STANDARD
 *  §1) behind a promise: the picked file, or `null` when the user closes the dialog (Escape, click outside). Sister of `promptText`.
 *
 *  The known trap: Obsidian calls `onClose` before `onChooseItem` when an item is chosen (the dialog closes, then reports the choice).
 *  A dialog that answers `null` in `onClose` overwrites the choice, one that answers nothing never settles on Escape (protocol-droid
 *  `src/obsidian/import-ui.ts:23`, local-image-generator `src/obsidian/image-picker.ts:11`: the promise of their caller waits forever).
 *  Here the cancel is reported one macrotask after `onClose` and only if nothing was chosen; the first answer wins and later ones are
 *  dropped (vault-rag `src/note_picker.ts:4`, best exemplar: `settle` guard plus a cancel after one tick).
 *
 *  The list (`files`, else every file of the vault) is narrowed by `folder` (code-kit `isInFolder`, `recursive`), `extensions` (default
 *  `["md"]` when no `files` are given; lower case without dot) and `filter`, then ordered by `sort` (diachronic puts notes with the
 *  same name stem first). The list is read once per opened dialog, not per keystroke. `itemText` names an entry (default the vault path,
 *  as all carriers), `query` seeds the search field once the dialog is open (Obsidian empties it on `open()`; vault-rag's template picker seeds
 *  it in the constructor, where it is lost), `strings` is the kit's text override (`{ lang: "de" }`
 *  or `{ placeholder: "…" }`, as `captureSelection` and `link-settings`), `instructions` are the native hint line.
 *
 *  Accessibility: it is the native dialog (keyboard, list roles, focus), nothing added; the pilot `auswahl-geraet` compares the
 *  accessible name of its search field with the quick switcher's.
 *
 *  Carriers (read, not converted): vault-rag `src/note_picker.ts:4` and `src/template_picker.ts:5`, koda-agent
 *  `src/obsidian/note-picker.ts:5` (a copy of vault-rag's), diachronic `src/obsidian/exchange-io.ts:49`, protocol-droid
 *  `src/obsidian/import-ui.ts:23`, local-image-generator `src/obsidian/image-picker.ts:11`. */

import { FuzzySuggestModal, SuggestModal, renderResults, type App, type FuzzyMatch, type TFile, type TFolder } from "obsidian";
import { isInFolder } from "../code-kit/folder-scope";

export interface PickNoteStrings {
  placeholder: string;
}

export const PICK_NOTE_STRINGS_EN: PickNoteStrings = { placeholder: "Pick a note…" };
export const PICK_NOTE_STRINGS_DE: PickNoteStrings = { placeholder: "Notiz wählen …" };

export type PickNoteStringsOverride = Partial<PickNoteStrings> & { lang?: "en" | "de" };

/** The base texts of `lang` (default English), with the given fields replaced. */
export function resolvePickNoteStrings(override?: PickNoteStringsOverride): PickNoteStrings {
  const base = override?.lang === "de" ? PICK_NOTE_STRINGS_DE : PICK_NOTE_STRINGS_EN;
  if (!override) return base;
  const { lang: _lang, ...fields } = override;
  return { ...base, ...(Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<PickNoteStrings>) };
}

export interface PickNoteOptions {
  /** The candidates. Default: every file of the vault (`getFiles()`), narrowed by `extensions`. */
  files?: readonly TFile[] | (() => readonly TFile[]);
  /** Only files in this folder (code-kit `isInFolder`; an empty folder holds nothing, so leave it out for the whole vault). */
  folder?: string;
  /** With `folder`: default `true`, all depths. */
  recursive?: boolean;
  /** Extensions that count (case and a leading dot do not matter). Default `["md"]` without `files`, no limit with `files`. */
  extensions?: readonly string[];
  filter?: (file: TFile) => boolean;
  sort?: (a: TFile, b: TFile) => number;
  /** The text of an entry, which the fuzzy search matches. Default the vault path. */
  itemText?: (file: TFile) => string;
  /** Seeds the search field. */
  query?: string;
  /** Texts: `{ lang: "de" }` for the German defaults, single fields replace them. */
  strings?: PickNoteStringsOverride;
  instructions?: { command: string; purpose: string }[];
}

/** The list the dialog shows, for the options given; exported for tests and for a caller that wants to know before it opens the dialog. */
export function pickNoteItems(app: App, options: PickNoteOptions = {}): TFile[] {
  const given = typeof options.files === "function" ? options.files() : options.files;
  const extensions = (options.extensions ?? (given === undefined ? ["md"] : undefined))?.map((e) => e.toLowerCase().replace(/^\./, ""));
  let list = [...(given ?? app.vault.getFiles())];
  if (options.folder !== undefined) {
    const folder = options.folder;
    list = list.filter((f) => isInFolder(f.path, folder, { recursive: options.recursive ?? true }));
  }
  if (extensions !== undefined) list = list.filter((f) => extensions.includes(f.extension.toLowerCase()));
  if (options.filter) list = list.filter(options.filter);
  if (options.sort) list.sort(options.sort);
  return list;
}

/** The shared core of `pickItem`, `pickNote` and `pickFolder`: Obsidian's suggestion dialogs behind a promise (Welle 39, K12: the folder pick
 *  is the same task with another set, so both run through this core rather than two copies). */
interface PickCore<T> {
  items: () => T[];
  /** Set: the caller filters (`SuggestModal`); unset: Obsidian's fuzzy search over `items` (`FuzzySuggestModal`). */
  search?: (query: string) => readonly T[];
  itemText: (item: T) => string;
  detail?: (item: T) => string | undefined;
  renderItem?: (item: T, el: HTMLElement) => void;
  placeholder: string;
  emptyText?: string;
  query?: string;
  instructions?: { command: string; purpose: string }[];
  signal?: AbortSignal;
}

/** The two-line row of the quick switcher (`mod-complex`): no CSS of our own. */
function renderRow(el: HTMLElement, title: (into: HTMLElement) => void, detail: string): void {
  el.addClass("mod-complex");
  const content = el.createDiv({ cls: "suggestion-content" });
  title(content.createDiv({ cls: "suggestion-title" }));
  content.createDiv({ cls: "suggestion-note", text: detail });
}

function setUp<T>(modal: SuggestModal<unknown> | FuzzySuggestModal<T>, core: PickCore<T>): void {
  modal.setPlaceholder(core.placeholder);
  if (core.instructions) modal.setInstructions(core.instructions);
  if (core.emptyText !== undefined) modal.emptyStateText = core.emptyText;
}

/** Obsidian empties the search field on `open()`, so a value set in the constructor is gone (measured, pilot `auswahl-geraet`; vault-rag
 *  `src/template_picker.ts` seeds there). Seed after opening and announce it, so the list filters as if typed. */
function seed(input: HTMLInputElement, query: string | undefined): void {
  if (query === undefined) return;
  input.value = query;
  input.dispatchEvent(new Event("input"));
}

/** `onClose` runs before `onChoose…` on a choice: report the cancel one macrotask later, so a choice wins. */
// `done` is a promise's `resolve`: it settles once, so the first answer wins and a later one is dropped without a guard here.
function cancelLater<T>(done: (item: T | null) => void): void {
  window.setTimeout(() => { done(null); }, 0);
}

class PickModal<T> extends FuzzySuggestModal<T> {
  private items: T[] | null = null;

  constructor(app: App, private readonly core: PickCore<T>, private readonly done: (item: T | null) => void) {
    super(app);
    setUp(this, core);
  }

  onOpen(): void {
    void super.onOpen();
    seed(this.inputEl, this.core.query);
  }
  // Obsidian asks on every keystroke; the list is the one of the moment the dialog opened.
  getItems(): T[] { return (this.items ??= this.core.items()); }
  getItemText(item: T): string { return this.core.itemText(item); }
  renderSuggestion(match: FuzzyMatch<T>, el: HTMLElement): void {
    if (this.core.renderItem) { this.core.renderItem(match.item, el); return; }
    const detail = this.core.detail?.(match.item);
    if (detail === undefined) { super.renderSuggestion(match, el); return; }
    renderRow(el, (title) => { renderResults(title, this.core.itemText(match.item), match.match); }, detail);
  }
  onChooseItem(item: T): void { this.done(item); }
  onClose(): void {
    super.onClose();
    cancelLater(this.done);
  }
}

/** The dialog for a caller that filters itself (substring search, a fixed first row, a capped list). */
class SearchModal<T> extends SuggestModal<T> {
  constructor(app: App, private readonly core: PickCore<T>, private readonly done: (item: T | null) => void) {
    super(app);
    setUp(this, core);
  }

  onOpen(): void {
    void super.onOpen();
    seed(this.inputEl, this.core.query);
  }
  getSuggestions(query: string): T[] { return [...(this.core.search?.(query) ?? [])]; }
  renderSuggestion(item: T, el: HTMLElement): void {
    if (this.core.renderItem) { this.core.renderItem(item, el); return; }
    const detail = this.core.detail?.(item);
    if (detail === undefined) { el.setText(this.core.itemText(item)); return; }
    renderRow(el, (title) => { title.setText(this.core.itemText(item)); }, detail);
  }
  onChooseSuggestion(item: T): void { this.done(item); }
  onClose(): void {
    super.onClose();
    cancelLater(this.done);
  }
}

function openPick<T>(app: App, core: PickCore<T>): Promise<T | null> {
  const { signal } = core;
  if (signal?.aborted === true) return Promise.resolve(null);
  return new Promise((resolve) => {
    const abort = (): void => { modal.close(); };
    const done = (item: T | null): void => { signal?.removeEventListener("abort", abort); resolve(item); };
    const modal = core.search ? new SearchModal(app, core, done) : new PickModal(app, core, done);
    signal?.addEventListener("abort", abort);
    modal.open();
  });
}

export interface PickItemOptions<T> {
  /** A list, searched fuzzily over `itemText`, or a function of the search text that returns the rows to show (own filter, a fixed first
   *  row such as "New …", a list that depends on the text). */
  items: readonly T[] | ((query: string) => readonly T[]);
  itemText: (item: T) => string;
  /** A second line under the text, in Obsidian's own two-line suggestion layout; `undefined` leaves the row single-line. */
  detail?: (item: T) => string | undefined;
  /** Draws the row instead of `itemText` and `detail`, without highlighting the match; the search still reads `itemText`. For a text that must
   *  not stand in the light DOM (`obsidian/snapshot-private`). */
  renderItem?: (item: T, el: HTMLElement) => void;
  /** Required: what is being picked differs from caller to caller. */
  placeholder: string;
  /** The line when nothing matches (Obsidian's default otherwise; a capped list says so here). */
  emptyText?: string;
  /** Seeds the search field. */
  query?: string;
  instructions?: { command: string; purpose: string }[];
  /** Aborting closes the open dialog and counts as `null` (as in `confirmAction` and `askChoice`): a plugin passes the signal it aborts in `onunload`. */
  signal?: AbortSignal;
}

/** Lets the user pick one of any list behind a promise: the item, or `null` when the dialog is closed (Escape, click outside). The sibling
 *  of `pickNote`/`pickFolder` for every other list; same trap and same answer as there (`onClose` runs before the choice).
 *
 *  Carriers (read, not converted): vault-crews `obsidian/app.ts` (team picker), vault-retrieval `reformat_picker`, calendar-notes (contact,
 *  collection, profile kind, template, sender), settings-assistant `export-state`, finance-ledger `csvVersions`, mailstone test-mail
 *  sender (whose own `onClose` answered `null` before the choice arrived), pseudonymizer (owner with a fixed first row, person with a second
 *  line), slide-deck `insert-slot` (second line), json-editor go-to-path (capped list with its own empty line). Their differences:
 *  - **Fuzzy or substring:** a list is searched fuzzily; a function keeps the caller's own filter (pseudonymizer person fields, the fixed
 *    first row, json-editor's capped path list).
 *  - **Cancel after a tick, a microtask or at once:** one behaviour (`setTimeout 0`); "at once" was the bug. */
export function pickItem<T>(app: App, options: PickItemOptions<T>): Promise<T | null> {
  const { items } = options;
  const { itemText, detail, renderItem, placeholder, emptyText, query, instructions, signal } = options;
  const core: PickCore<T> = typeof items === "function"
    ? { items: () => [], search: items, itemText, detail, renderItem, placeholder, emptyText, query, instructions, signal }
    : { items: () => [...items], itemText, detail, renderItem, placeholder, emptyText, query, instructions, signal };
  return openPick(app, core);
}

/** Opens the fuzzy dialog over the files of `options`; resolves with the picked file or `null` on cancel. See the module comment. */
export function pickNote(app: App, options: PickNoteOptions = {}): Promise<TFile | null> {
  return openPick(app, {
    items: () => pickNoteItems(app, options),
    itemText: (file) => (options.itemText ? options.itemText(file) : file.path),
    placeholder: resolvePickNoteStrings(options.strings).placeholder,
    query: options.query,
    instructions: options.instructions,
  });
}

/** `pickFolder` (Welle 39, K12): the sibling of `pickNote` for folders, through the same core (`PickModal`): same text convention, same cancel
 *  (`null` one macrotask after `onClose`, a choice wins), `query` seeded after opening. Only existing folders are offered; the fuzzy search is the
 *  suggestion while typing. Carriers (read, not converted): mailstone `src/obsidian/modals/folder-prompt.ts` (text field with `FolderSuggest`, OK and
 *  Cancel, empty input = `null`), koda-agent `src/obsidian/folder-picker.ts` (text field with `FolderSuggest`, Enter or „Add“, empty = root). Their
 *  differences, each with its reason:
 *  - **A new folder typed freely: not offered.** Both callers read from the folder (mailstone imports the `.eml` files in it, koda-agent adds its
 *    notes); a typed name that does not exist only fails later. Free text was the shell of a text field, not a need. Creating a folder is
 *    `ensureVaultFolder`.
 *  - **The root: off by default, `includeRoot: true` offers it** (shown as `/`, the picked `TFolder` has `isRoot()`). koda-agent rejects the root
 *    with a notice (it would add every note), mailstone treats empty input as cancel; neither wants it, a target-folder picker might.
 *  - **Title and field label:** the fuzzy dialog has a placeholder, no title; the carriers' label goes into `strings.placeholder`.
 *  - **Result:** the `TFolder` (as `pickNote` returns the `TFile`), not the typed string; the carriers take `.path`. */
export const PICK_FOLDER_STRINGS_EN: PickNoteStrings = { placeholder: "Pick a folder…" };
export const PICK_FOLDER_STRINGS_DE: PickNoteStrings = { placeholder: "Ordner wählen …" };

/** The folder texts of `lang` (default English), with the given fields replaced; same shape as `resolvePickNoteStrings`. */
export function resolvePickFolderStrings(override?: PickNoteStringsOverride): PickNoteStrings {
  const base = override?.lang === "de" ? PICK_FOLDER_STRINGS_DE : PICK_FOLDER_STRINGS_EN;
  if (!override) return base;
  const { lang: _lang, ...fields } = override;
  return { ...base, ...(Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as Partial<PickNoteStrings>) };
}

export interface PickFolderOptions {
  /** The candidates. Default: every folder of the vault (`getAllFolders`), the root only with `includeRoot`. */
  folders?: readonly TFolder[] | (() => readonly TFolder[]);
  /** Only folders inside this folder, not the folder itself (code-kit `isInFolder`). */
  folder?: string;
  /** With `folder`: default `true`, all depths. */
  recursive?: boolean;
  /** Offer the vault root (shown as `/`). Default `false`. */
  includeRoot?: boolean;
  filter?: (folder: TFolder) => boolean;
  sort?: (a: TFolder, b: TFolder) => number;
  /** The text of an entry, which the fuzzy search matches. Default the vault path (the root's path is `/`, measured in the pilot `auswahl-geraet`). */
  itemText?: (folder: TFolder) => string;
  query?: string;
  /** Texts: `{ lang: "de" }` for the German defaults, single fields replace them. */
  strings?: PickNoteStringsOverride;
  instructions?: { command: string; purpose: string }[];
}

/** The list `pickFolder` shows, for the options given. */
export function pickFolderItems(app: App, options: PickFolderOptions = {}): TFolder[] {
  const given = typeof options.folders === "function" ? options.folders() : options.folders;
  const includeRoot = options.includeRoot ?? false;
  let list = [...(given ?? app.vault.getAllFolders(includeRoot))];
  if (!includeRoot) list = list.filter((f) => !f.isRoot());
  if (options.folder !== undefined) {
    const folder = options.folder;
    list = list.filter((f) => isInFolder(f.path, folder, { recursive: options.recursive ?? true }));
  }
  if (options.filter) list = list.filter(options.filter);
  if (options.sort) list.sort(options.sort);
  return list;
}

/** Opens the fuzzy dialog over the folders of `options`; resolves with the picked folder or `null` on cancel. */
export function pickFolder(app: App, options: PickFolderOptions = {}): Promise<TFolder | null> {
  return openPick(app, {
    items: () => pickFolderItems(app, options),
    itemText: (folder) => (options.itemText ? options.itemText(folder) : folder.path),
    placeholder: resolvePickFolderStrings(options.strings).placeholder,
    query: options.query,
    instructions: options.instructions,
  });
}
