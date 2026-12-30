// vendored from obsidian-kit@0.173.0, src/obsidian/secret-setting.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// obsidian-kit/src/obsidian/secret-setting.ts
//
// Die Geheimnis-Zeile (Welle 42, Einstellungs-Angleichung K3): maskiertes Feld mit Zeigen-Knopf, Ablage im Schlüsselbund. Eigenes Modul neben `secrets`, damit der Schlüsselbund-Zugang ohne
// Einstellungs-Gestalt bleibt. Vorbilder: wikijs-maintainer und paperless-storage `obsidian/settings-tab.ts` (maskiertes Feld ohne Zeigen, Speichern je Tastendruck).
//
// Vertrag:
// - Geschrieben wird in den Schlüsselbund (code-kit `pure/secret-value`, `persistSecretValue`), beim Verlassen des Felds und beim Abbau der Zeile; ein leeres Feld löscht den Eintrag. Nur nach einer
//   Eingabe: ein Feld, das leer erscheint, weil der Schlüsselbund nicht lesbar war, löscht nichts.
// - `onChange` kommt erst, wenn der Schlüsselbund den Wert hat (oder der Eintrag gelöscht ist); der Aufrufer führt seinen Wert im Speicher nach. In `data.json` gehört er nie.
// - Scheitert das Schreiben, steht die Meldung unter dem Feld, die Eingabe bleibt (auch über einen Neuaufbau, nur im Speicher), und das nächste Verlassen versucht es wieder.
// - Ohne Schlüsselbund (`store: null`) ist das Feld gesperrt und sagt warum; nichts wird ersatzweise im Klartext gespeichert.
// - Beim Laden migrieren bleibt Sache des Plugins (`loadSecretValue`; Umstieg von `SecretComponent`: `secret-link`).
//
// Drei Gestalten desselben Verhaltens (Welle 47, verbindlich für jedes Passwort- und Token-Feld):
// - `secretSettingDefinition` für `getSettingDefinitions()`;
// - `buildSecretSetting(containerEl, …)` für Fenster und selbstgebaute Konto-Zeilen;
// - `applySecretSetting(setting, …)` für eine vorhandene Zeile, an die der Aufrufer noch Knöpfe hängt (Zeile je Host).
// Die beiden letzten geben einen Abbau zurück, der Ungespeichertes schreibt: vor `contentEl.empty()`, in `onClose` und als Rückgabe eines `render`-Hatches aufrufen. Darauf, dass der Browser beim Entfernen
// des Felds noch `blur` meldet, baut niemand.
// In einem Dialog mit „Abbrechen“ bekommt die Zeile den Entwurf aus `createSecretDraft`, nicht den Schlüsselbund.
// Styles: `SETTING_STATUS_CSS` und `STATUS_INDICATOR_CSS`.
import { Setting, type SettingDefinitionRender } from "obsidian";
import { errorMessage } from "../code-kit/error-message";
import { persistSecretValue } from "../code-kit/secret-value";
import type { SecretStore } from "../code-kit/secrets";
import type { DeviceSecretStore } from "./device-secrets";
import { fillText, kitTexts, settingStatusBlock } from "./setting-status";

export interface SecretSettingTexts {
  /** Tooltip und zugänglicher Name des Zeigen-Knopfs im Zustand „verdeckt“ (Ist-Zustand, dann die Aktion). */
  hidden: string;
  shown: string;
  noKeychain: string;
  /** `{message}`. */
  readFailed: string;
  /** `{message}`. */
  saveFailed: string;
  /** `{message}`. */
  deleteFailed: string;
  /** `{message}`. */
  applyFailed: string;
  /** `{message}`; `onClearFailed` scheiterte, die Kopie des Trägers liegt noch. */
  clearCopyFailed: string;
  /** Unter dem leeren Feld, wenn die Einstellungen einen Wert erwarten, dieses Gerät aber keinen hat (`DeviceSecretStore.awaited`). */
  missing: string;
  /** Ebenso, wenn ein anderes Gerät Server oder Benutzername geändert hat. */
  targetChanged: string;
  /** Unter dem gerade geleerten Feld. */
  removed: string;
}

export const SECRET_SETTING_TEXTS_EN: SecretSettingTexts = {
  hidden: "Value hidden. Click to show.",
  shown: "Value shown. Click to hide.",
  noKeychain: "No keychain is available on this device, so this value cannot be stored here. It is not written to the settings file instead.",
  readFailed: "The keychain could not be read: {message}",
  saveFailed: "Not stored in the keychain: {message}. Your input stays in the field.",
  deleteFailed: "The keychain entry could not be removed: {message}",
  applyFailed: "Stored in the keychain, but applying it failed: {message}",
  clearCopyFailed: "The value could not be removed from the settings file either: {message}",
  missing: "Nothing is stored on this device yet. Enter the value here.",
  targetChanged: "Another device changed the server or the user name. The value stored on this device is not used for it. Enter the one that belongs to it.",
  removed: "Removed from this device. Other devices keep theirs. To make the value invalid everywhere, change or revoke it with the provider.",
};

export const SECRET_SETTING_TEXTS_DE: SecretSettingTexts = {
  hidden: "Wert verdeckt. Klick zeigt ihn.",
  shown: "Wert sichtbar. Klick verdeckt ihn.",
  noKeychain: "Auf diesem Gerät gibt es keinen Schlüsselbund, deshalb lässt sich der Wert hier nicht speichern. In die Einstellungsdatei wird er stattdessen nicht geschrieben.",
  readFailed: "Der Schlüsselbund ließ sich nicht lesen: {message}",
  saveFailed: "Nicht im Schlüsselbund gespeichert: {message}. Deine Eingabe bleibt im Feld.",
  deleteFailed: "Der Eintrag im Schlüsselbund ließ sich nicht löschen: {message}",
  applyFailed: "Im Schlüsselbund gespeichert, aber das Übernehmen scheiterte: {message}",
  clearCopyFailed: "Auch aus der Einstellungsdatei ließ sich der Wert nicht entfernen: {message}",
  missing: "Auf diesem Gerät ist noch nichts gespeichert. Gib den Wert hier ein.",
  targetChanged: "Ein anderes Gerät hat den Server oder den Benutzernamen geändert. Der hier gespeicherte Wert wird dafür nicht benutzt. Gib den passenden ein.",
  removed: "Auf diesem Gerät entfernt. Andere Geräte behalten ihren Wert. Damit er überall ungültig wird, ändere oder widerrufe ihn beim Anbieter.",
};

/** Die Texte von `lang` (Vorgabe Englisch), die angegebenen Felder ersetzt. */
export function resolveSecretSettingTexts(override?: Partial<SecretSettingTexts> & { lang?: "en" | "de" }): SecretSettingTexts {
  return kitTexts({ en: SECRET_SETTING_TEXTS_EN, de: SECRET_SETTING_TEXTS_DE }, override);
}

export interface SecretSettingOptions {
  name: string;
  desc?: string;
  /** Zusätzliche Suchbegriffe; „token“, „password“, „api key“, „secret“ und die deutschen Wörter stehen immer dabei. */
  aliases?: string[];
  /** Der Schlüsselbund (`obsidianSecretStore(app)`); `null`, wenn es keinen gibt. Mit `DeviceSecrets.store` sagt die Zeile unter dem leeren Feld auch, warum hier nichts gilt. */
  store: SecretStore | DeviceSecretStore | null;
  /** Schlüsselbund-Id, fest je Feld (`secretIdFor`). */
  id: string;
  /** Der Wert im Speicher des Plugins; Vorgabe: aus dem Schlüsselbund gelesen. */
  value?: () => string;
  /** Bei jeder Eingabe, noch bevor sie gilt. Was sich daraufhin in der Ansicht ändert (ein Ergebnis gilt nicht mehr), gehört hierher und nicht in `onChange`: Das kommt beim Verlassen des Felds, also auch
   *  beim Drücken der Maus auf einen Knopf, und rutscht der dabei weg, geht der Klick verloren (gemessen am „OK“ von mailstone). */
  onInput?: () => void;
  /** Der Wert, den der Schlüsselbund jetzt hat (`""` nach dem Löschen). */
  onChange?: (value: string) => void | Promise<void>;
  /** Das Feld wurde geleert, der Schlüsselbund ließ den Eintrag aber nicht löschen (`onChange` kommt dann nicht). Für Träger, die außer dem Eintrag noch eine eigene Kopie halten (Klartext-Altwert in `data.json`): hier wird sie geleert. Der Eintrag kann beim nächsten Laden wiederkommen. */
  onClearFailed?: () => void | Promise<void>;
  placeholder?: string;
  lang?: "en" | "de";
  texts?: Partial<SecretSettingTexts>;
}

const SEARCH_WORDS = ["token", "password", "api key", "apikey", "secret", "passwort", "schlüssel"];

/** Nicht gespeicherte Eingaben je Id, nur im Speicher, damit sie ein Neuaufbau der Zeile nicht verwirft. */
const unsaved = new Map<string, { text: string; message: string; base: string }>();

/** In dieser Sitzung geleerte Felder: Der Hinweis überlebt einen Neuaufbau der Zeile. */
const removed = new Set<string>();

/** Zeichnet die Geheimnis-Zeile in eine vorhandene `Setting`-Zeile (Name, Beschreibung, Feld, Zeigen-Knopf) und gibt den Abbau zurück. */
export function applySecretSetting(setting: Setting, o: SecretSettingOptions): () => void {
  const texts = resolveSecretSettingTexts({ ...o.texts, lang: o.lang });
  setting.setName(o.name);
  if (o.desc !== undefined) setting.setDesc(o.desc);
  const status = settingStatusBlock(setting);
  let dead = false;
  const report = (message: string): void => { if (!dead) status(message === "" ? [] : [{ phase: "error", text: message }]); };

  /** Warum das Feld leer ist; ohne Grund verschwindet die Zeile. */
  const hint = (): void => {
    if (dead) return;
    const why = o.store !== null && "awaited" in o.store ? o.store.awaited(o.id) : null;
    if (why !== null) status([why === "target" ? { phase: "warning", text: texts.targetChanged } : { phase: "idle", text: texts.missing }]);
    else status(removed.has(o.id) ? [{ phase: "idle", text: texts.removed }] : []);
  };

  /** Mit `DeviceSecrets.store` gehört das Feld zu dem Server, der jetzt dasteht. */
  const field = o.store !== null && "field" in o.store ? o.store.field(o.id) : null;

  let shownValue = "";
  let problem = "";
  if (o.store === null) problem = texts.noKeychain;
  try {
    shownValue = o.value !== undefined ? o.value() : o.store?.get(o.id) ?? "";
  } catch (e) {
    problem = fillText(texts.readFailed, { message: errorMessage(e) });
  }
  // Der Entwurf gilt nur, solange noch derselbe Wert gespeichert ist wie beim Scheitern; ein neuerer Wert gewinnt.
  const stored = shownValue;
  let draft = unsaved.get(o.id);
  if (draft !== undefined && draft.base !== stored) { unsaved.delete(o.id); draft = undefined; }
  if (draft !== undefined) { shownValue = draft.text; problem = draft.message; }

  let dirty = draft !== undefined;
  let read: () => string = () => shownValue;
  const commit = (): void => {
    if (!dirty || o.store === null) return;
    const text = read();
    const current = (): string => { try { return o.value !== undefined ? o.value() : o.store?.get(o.id) ?? ""; } catch { return ""; } };
    const keep = (message: string): void => { dirty = true; unsaved.set(o.id, { text, message, base: current() }); report(message); };
    dirty = false;
    if (field?.moved() === true) {
      // Ein anderes Gerät hat inzwischen den Server geändert: Das Getippte gilt für den bisherigen, der Speicher der App und die Hinweise gehören schon zum neuen.
      unsaved.delete(o.id);
      const { error } = persistSecretValue(text, field, o.id);
      if (error !== undefined) report(fillText(text === "" ? texts.deleteFailed : texts.saveFailed, { message: error }));
      else hint();
      return;
    }
    const had = current() !== "";
    const result = persistSecretValue(text, field ?? o.store, o.id);
    if (result.state === "kept") { keep(fillText(texts.saveFailed, { message: result.error ?? "" })); return; }
    if (result.error !== undefined) {
      const message = fillText(texts.deleteFailed, { message: result.error });
      const failedClear = (e: unknown): void => { keep(fillText(texts.clearCopyFailed, { message: errorMessage(e) })); };
      // Vor `keep`: dessen Entwurf merkt sich den dann gespeicherten Wert.
      // Über eine async-Funktion: auch ein sofortiger Wurf kommt als Ablehnung an, also nach `keep(message)` (sonst verdeckte dieses den Hinweis).
      void (async () => { await o.onClearFailed?.(); })().catch(failedClear);
      keep(message);
      return;
    }
    unsaved.delete(o.id);
    if (result.value !== "") removed.delete(o.id);
    else if (had) removed.add(o.id);
    hint();
    const failed = (e: unknown): void => { keep(fillText(texts.applyFailed, { message: errorMessage(e) })); };
    // Synchron gerufen: der Aufrufer hat den Wert im Speicher, bevor ein Neuaufbau ihn liest.
    try { void Promise.resolve(o.onChange?.(result.value)).catch(failed); } catch (e) { failed(e); }
  };

  setting.addText((tx) => {
    tx.inputEl.type = "password";
    tx.inputEl.setAttribute("autocomplete", "off");
    tx.inputEl.setAttribute("autocapitalize", "off");
    tx.inputEl.setAttribute("spellcheck", "false");
    tx.inputEl.setAttribute("aria-label", o.name);
    tx.setValue(shownValue);
    if (o.placeholder !== undefined) tx.setPlaceholder(o.placeholder);
    if (o.store === null) tx.setDisabled(true);
    read = () => tx.getValue();
    tx.onChange(() => { dirty = true; o.onInput?.(); });
    tx.inputEl.addEventListener("change", commit);
    tx.inputEl.addEventListener("blur", commit);
    setting.addButton((b) => {
      const paint = (visible: boolean): void => {
        tx.inputEl.type = visible ? "text" : "password";
        b.setIcon(visible ? "eye" : "eye-off").setTooltip(visible ? texts.shown : texts.hidden);
        b.buttonEl.setAttribute("aria-pressed", String(visible));
      };
      paint(false);
      b.onClick(() => { paint(tx.inputEl.type === "password"); });
    });
  });
  if (problem === "" && shownValue === "") hint();
  else report(problem);
  return () => { commit(); dead = true; };
}

/** Ein Geheimnis in einem Dialog, dessen Felder erst mit dem Bestätigen gelten. */
export interface SecretDraft {
  /** Für die Geheimnis-Zeile (`store`): Sie schreibt nur in den Entwurf, der Schlüsselbund bleibt unberührt. */
  readonly store: SecretStore;
  /** Das Getippte, sonst der gespeicherte Wert. Für die Zeile (`value`) und eine Prüfung im Dialog. */
  value(): string;
  /** `true`, wenn hier getippt oder geleert wurde. */
  changed(): boolean;
  /** Beim Bestätigen: schreibt das Getippte unter `id`, ohne Eingabe nichts. Liefert `""` oder die Meldung für den Nutzer; dann bleibt der Dialog offen, die Eingabe steht noch im Entwurf. */
  commit(id: string): string;
}

/** Der Entwurf zur Geheimnis-Zeile eines Dialogs mit „OK“ und „Abbrechen“ (mailstone). Ohne ihn schreibt die Zeile schon beim Verlassen des Felds: Nach einem Abbruch gälte das neue Passwort für den alten Server, und das alte wäre weg.
 *  Beim Abbrechen den Entwurf verwerfen. Beim Bestätigen erst die Zeile abbauen (sie übernimmt eine offene Eingabe), dann `commit`, dann die übrigen Felder speichern. `stored` liest den gespeicherten Wert. */
export function createSecretDraft(o: { store: SecretStore | DeviceSecretStore; stored: () => string; lang?: "en" | "de"; texts?: Partial<SecretSettingTexts> }): SecretDraft {
  let typed: string | undefined;
  const value = (): string => typed ?? o.stored();
  return {
    store: { get: () => typed ?? null, has: () => value() !== "", set: (_id, text) => { typed = text; }, delete: () => { typed = ""; } },
    value,
    changed: () => typed !== undefined,
    commit: (id) => {
      if (typed === undefined) return "";
      // Der Dialog trägt Server und Geheimnis zusammen: Es gilt für den Server, der jetzt gespeichert wird, nicht für den beim Öffnen.
      const { error } = persistSecretValue(typed, "field" in o.store ? o.store.field(id) : o.store, id);
      if (error === undefined) return "";
      const texts = resolveSecretSettingTexts({ ...o.texts, lang: o.lang });
      return fillText(typed === "" ? texts.deleteFailed : texts.saveFailed, { message: error });
    },
  };
}

/** Die Geheimnis-Zeile ohne Definitionen (Fenster, Konto-Zeile): baut die Zeile in `containerEl`. */
export function buildSecretSetting(containerEl: HTMLElement, o: SecretSettingOptions): { setting: Setting; teardown: () => void } {
  const setting = new Setting(containerEl);
  return { setting, teardown: applySecretSetting(setting, o) };
}

/** Die Geheimnis-Zeile als deklarative Definition (Render-Hatch). */
export function secretSettingDefinition(o: SecretSettingOptions): SettingDefinitionRender {
  return { name: o.name, ...(o.desc !== undefined ? { desc: o.desc } : {}), aliases: [...(o.aliases ?? []), ...SEARCH_WORDS], render: (setting) => applySecretSetting(setting, o) };
}
