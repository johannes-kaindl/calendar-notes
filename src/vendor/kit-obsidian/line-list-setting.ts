// vendored from obsidian-kit@0.169.0, src/obsidian/line-list-setting.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// obsidian-kit/src/obsidian/line-list-setting.ts
//
// Zeilenliste für Muster und Ausschlüsse (Welle 42, Einstellungs-Angleichung K1): ein Eintrag je Zeile, volle Breite, Prüfhinweis je Zeile und „trifft derzeit N“. Vorher sieben Eigenbauten
// (docs-mirror, filename-sanitizer, ghostline, shadow-tree, vault-crews, llm-lab, vault-rag).
//
// Vertrag:
// - Das Feld zeigt den gespeicherten TEXT und gibt ihn unverändert zurück, dazu die Einträge (`split-list` je Zeile: getrimmt, ohne Leerzeilen). Wer Text speichert (Leerzeilen und Kommentare eines
//   Musters zählen), nimmt den Text; wer eine Liste speichert, nimmt die Einträge. Ein gespeicherter Wert wird nie umgeschrieben, solange niemand tippt.
// - Gespeichert wird beim Verlassen des Felds (`change`, `blur`) und beim Abbau der Zeile (`update()`, Tabwechsel, Schließen), nicht je Tastendruck: eine halb getippte Zeile soll keinen Index neu
//   bauen. `onChange` ruft nie `update()` (die Zeile würde neu gebaut).
// - Ein Rückgabetext von `onChange` ist eine Ablehnung (die Liste darf nicht leer sein): er steht unter dem Feld, die Eingabe bleibt, auch über einen Neuaufbau der Zeile (je `id`, im Speicher).
// - `validate` und `countMatches` laufen beim Aufbau und nach dem Speichern, nicht beim Tippen. Ein überholtes Zählergebnis wird verworfen.
// Styles: `LINE_LIST_CSS`, `SETTING_STATUS_CSS` und `STATUS_INDICATOR_CSS`, wortgleich in die `styles.css` des Plugins.
import type { Setting, SettingDefinitionRender } from "obsidian";
import { errorMessage } from "../code-kit/error-message";
import { splitList } from "../code-kit/split-list";
import { fillText, kitTexts, settingStatusBlock, type SettingStatusLine } from "./setting-status";

export interface LineListTexts {
  /** `{entry}`, `{problem}`. */
  invalid: string;
  /** `{count}`: weitere Zeilen mit Hinweis, die nicht einzeln gezeigt werden. */
  more: string;
  counting: string;
  /** `{count}`. */
  matches: string;
  /** `{message}`. */
  countFailed: string;
  /** `{message}`. */
  saveFailed: string;
}

export const LINE_LIST_TEXTS_EN: LineListTexts = {
  invalid: "“{entry}”: {problem}",
  more: "{count} more entries have a problem.",
  counting: "Counting matches…",
  matches: "Currently matches {count}",
  countFailed: "Matches could not be counted: {message}",
  saveFailed: "Not saved: {message}. Your input stays in the field.",
};

export const LINE_LIST_TEXTS_DE: LineListTexts = {
  invalid: "„{entry}“: {problem}",
  more: "{count} weitere Einträge haben ein Problem.",
  counting: "Treffer werden gezählt…",
  matches: "Trifft derzeit {count}",
  countFailed: "Treffer ließen sich nicht zählen: {message}",
  saveFailed: "Nicht gespeichert: {message}. Deine Eingabe bleibt im Feld.",
};

export interface LineListSettingOptions {
  name: string;
  desc?: string;
  aliases?: string[];
  /** Schlüssel für eine abgelehnte Eingabe über einen Neuaufbau; Vorgabe `name` samt `desc`. Gleichnamige Zeilen ohne Beschreibung brauchen eine eigene. */
  id?: string;
  /** Der gespeicherte Text, ein Eintrag je Zeile; wer eine Liste speichert: `() => liste.join("\n")`. Bei jedem Zeichnen frisch gelesen. */
  value: () => string;
  /** Speichert. `text` wie getippt, `entries` je nicht leere Zeile. Ein zurückgegebener Text lehnt ab (Meldung unter dem Feld, Eingabe bleibt). */
  onChange: (text: string, entries: string[]) => void | string | Promise<void | string>;
  /** Ein Problem eines Eintrags, sonst `null`/`undefined`. Nur ein Hinweis: gespeichert wird trotzdem. */
  validate?: (entry: string) => string | null | undefined;
  /** Wie viele Dinge die Einträge derzeit treffen, auch asynchron. */
  countMatches?: (entries: string[]) => number | Promise<number>;
  placeholder?: string;
  rows?: number;
  lang?: "en" | "de";
  texts?: Partial<LineListTexts>;
}

const MAX_HINTS = 5;

/** Abgelehnte Eingaben je Zeile, damit sie ein Neuaufbau nicht verwirft. */
const rejected = new Map<string, { text: string; message: string }>();

/** Die Texte von `lang` (Vorgabe Englisch), die angegebenen Felder ersetzt. */
export function resolveLineListTexts(override?: Partial<LineListTexts> & { lang?: "en" | "de" }): LineListTexts {
  return kitTexts({ en: LINE_LIST_TEXTS_EN, de: LINE_LIST_TEXTS_DE }, override);
}

/** Die Zeilenliste als deklarative Definition (Render-Hatch). Im Übersichts-Baustein zählt sie als eine Zeile. */
export function lineListSettingDefinition(o: LineListSettingOptions): SettingDefinitionRender {
  const texts = resolveLineListTexts({ ...o.texts, lang: o.lang });
  const key = o.id ?? `${o.name}\u0000${o.desc ?? ""}`;
  const draw = (setting: Setting): (() => void) => {
    setting.setName(o.name);
    if (o.desc !== undefined) setting.setDesc(o.desc);
    setting.settingEl.addClass("okit-line-list");
    const status = settingStatusBlock(setting);
    let dead = false;
    let dirty = false;
    let run = 0;
    let read: () => string = () => o.value();
    let hints: SettingStatusLine[] = [];
    let counted: SettingStatusLine[] = [];
    let problem: SettingStatusLine[] = [];
    const paint = (): void => { if (!dead) status([...problem, ...hints, ...counted]); };

    const inspect = (): void => {
      if (dead) return;
      const entries = splitList(o.value(), "\n");
      const bad: SettingStatusLine[] = [];
      for (const entry of entries) {
        const found = o.validate?.(entry);
        if (typeof found === "string" && found !== "") bad.push({ phase: "warning", text: fillText(texts.invalid, { entry, problem: found }) });
      }
      hints = bad.length > MAX_HINTS ? [...bad.slice(0, MAX_HINTS), { phase: "warning", text: fillText(texts.more, { count: String(bad.length - MAX_HINTS) }) }] : bad;
      const count = o.countMatches;
      if (count === undefined) { paint(); return; }
      const mine = ++run;
      counted = [{ phase: "checking", text: texts.counting }];
      paint();
      void new Promise<number>((resolve) => { resolve(count(entries)); }).then(
        (n) => { if (mine !== run) return; counted = [{ phase: "idle", text: fillText(texts.matches, { count: String(n) }) }]; paint(); },
        (e: unknown) => { if (mine !== run) return; counted = [{ phase: "error", text: fillText(texts.countFailed, { message: errorMessage(e) }) }]; paint(); },
      );
    };

    const commit = (): void => {
      if (!dirty) return;
      dirty = false;
      const text = read();
      if (text === o.value()) { rejected.delete(key); problem = []; paint(); return; }
      const refuse = (message: string): void => {
        rejected.set(key, { text, message });
        problem = [{ phase: "error", text: message }];
        paint();
      };
      const failed = (e: unknown): void => { refuse(fillText(texts.saveFailed, { message: errorMessage(e) })); };
      let answer: ReturnType<LineListSettingOptions["onChange"]>;
      // Synchron gerufen: ein Aufrufer setzt seinen Wert, bevor ein Neuaufbau ihn liest.
      try { answer = o.onChange(text, splitList(text, "\n")); } catch (e) { failed(e); return; }
      void Promise.resolve(answer).then((message) => {
        if (typeof message === "string" && message !== "") { refuse(message); return; }
        rejected.delete(key);
        problem = [];
        inspect();
      }, failed);
    };

    const draft = rejected.get(key);
    setting.addTextArea((ta) => {
      ta.setValue(draft?.text ?? o.value());
      if (o.placeholder !== undefined) ta.setPlaceholder(o.placeholder);
      ta.inputEl.rows = o.rows ?? 5;
      ta.inputEl.addClass("okit-line-list-textarea");
      ta.inputEl.setAttribute("aria-label", o.name);
      ta.inputEl.setAttribute("spellcheck", "false");
      read = () => ta.getValue();
      ta.onChange(() => { dirty = true; });
      ta.inputEl.addEventListener("change", commit);
      ta.inputEl.addEventListener("blur", commit);
    });
    if (draft !== undefined) problem = [{ phase: "error", text: draft.message }];
    inspect();
    return () => { commit(); dead = true; };
  };
  return { name: o.name, ...(o.desc !== undefined ? { desc: o.desc } : {}), ...(o.aliases !== undefined ? { aliases: o.aliases } : {}), render: draw };
}

/** Styles der Zeilenliste: Name und Beschreibung oben, das Textfeld darunter über die volle Breite (am Telefon sonst die halbe, gemessen 1.15.1). Nur Theme-Variablen. */
export const LINE_LIST_CSS = `
.okit-line-list { flex-wrap: wrap; }
.okit-line-list > .setting-item-info { flex: 1 1 100%; }
.okit-line-list > .setting-item-control { flex: 1 1 100%; justify-content: flex-start; margin-top: var(--size-4-2); }
.okit-line-list-textarea { width: 100%; min-height: 6em; resize: vertical; font-family: var(--font-monospace); }
`;
