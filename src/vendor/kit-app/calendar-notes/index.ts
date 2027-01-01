// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/index.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Calendar and Contact Notes als App im Kit (Welle 42): CalDAV-Termine, CardDAV-Kontakte und VTODO-Aufgaben als Notiz-Spiegel,
 *  Kommandos mit Vorschau, Adoption, Einstellungs-Tab, Plugin-API v1 und CLI-Aktionen. Der Server ist die Wahrheit.
 *  Das Plugin im Repo traegt nur Manifest, `main.ts` (Klasse `extends Plugin`, ruft `mountCalendarNotes`) und `styles.css`
 *  (erzeugt aus `CALENDAR_NOTES_CSS` aus `./styles`). Kein Export ueber das Haupt-Barrel; vendort wird `src/apps/calendar-notes/`
 *  ueber `tools/kit-sync` nach `src/vendor/kit-app/calendar-notes/`. `core/` ist obsidian-, DOM- und node-frei.
 *
 *  Die Naht fuer Verbraucher (`plugin.api`, etwa mailstone), GUI-Smoke und Aufnahme-Treiber bleibt, wie sie am Plugin war. */
import type { Plugin } from "obsidian";
import { CalendarNotesApp } from "./obsidian/app";
import type { PluginSettings } from "./core/settings";
import { watchExternalSettings } from "../../kit-obsidian/external-settings";
import { START_OVER } from "./strings";

export { CalendarNotesApp } from "./obsidian/app";
export type { CalendarNotesApi } from "./core/api/types";
export { EN as CALENDAR_NOTES_STRINGS_EN, DE as CALENDAR_NOTES_STRINGS_DE } from "./strings";

/** Was `mountCalendarNotes` am Plugin-Objekt bereitstellt. */
export type CalendarNotesSeam = Pick<
  CalendarNotesApp,
  | "api" | "settings" | "secrets" | "service" | "mailTransports" | "inviteRouter" | "commandFlow" | "deps" | "settingTab"
  | "loadSettings" | "saveSettings" | "discoverAccount" | "startAdoption" | "createProfileFromNote" | "runAll"
>;

/** Laedt Einstellungen und Zustand und registriert Einstellungs-Tab, Befehle, CLI-Aktionen, Intervall und Start-Abgleich.
 *  Aufrufort: `onload`; das Entladen haengt an `plugin.register`. */
export async function mountCalendarNotes(plugin: Plugin): Promise<CalendarNotesApp> {
  const app = new CalendarNotesApp(plugin);
  // `plugin.settingTab` steht hier nicht: Obsidian setzt es in `addSettingTab` selbst (1.15.1: `this.settingTab = tab`). Eine reine
  // Getter-Eigenschaft liesse diese Zuweisung werfen, und `onload` braeche vor den Befehlen ab.
  Object.defineProperties(plugin, {
    api: { get: () => app.api, configurable: true },
    settings: { get: () => app.settings, set: (v: PluginSettings) => { app.settings = v; }, configurable: true },
    secrets: { get: () => app.secrets, configurable: true },
    service: { get: () => app.service, configurable: true },
    mailTransports: { get: () => app.mailTransports, configurable: true },
    inviteRouter: { get: () => app.inviteRouter, configurable: true },
    commandFlow: { get: () => app.commandFlow, configurable: true },
    deps: { get: () => app.deps, configurable: true },
    loadSettings: { value: () => app.loadSettings(), configurable: true },
    saveSettings: { value: () => app.saveSettings(), configurable: true },
    discoverAccount: { value: (...a: Parameters<CalendarNotesApp["discoverAccount"]>) => app.discoverAccount(...a), configurable: true },
    startAdoption: { value: (...a: Parameters<CalendarNotesApp["startAdoption"]>) => app.startAdoption(...a), configurable: true },
    createProfileFromNote: { value: (...a: Parameters<CalendarNotesApp["createProfileFromNote"]>) => app.createProfileFromNote(...a), configurable: true },
    runAll: { value: () => app.runAll(), configurable: true },
  });
  // Vor dem ersten loadData: Sync vom anderen Gerät neu einlesen (Kit `external-settings`).
  const external = watchExternalSettings(plugin, () => app.settings, (data) => { app.reloadSettings(data); }, { startOver: START_OVER });
  external.onUnload(() => app.unload());
  await external.start(() => app.load());
  return app;
}
