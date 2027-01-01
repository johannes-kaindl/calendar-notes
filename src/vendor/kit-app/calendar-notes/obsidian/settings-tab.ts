// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/obsidian/settings-tab.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Deklarative Settings — `minAppVersion` liegt über 1.13.0 (manifest.json), deshalb OHNE
// den zweigleisigen Fallback-Walker (REGISTRY „Zweigleisige deklarative Settings — eine-
// Wahrheit-Walker" rät ausdrücklich zum Abbau, sobald der deklarative Floor trägt; der Store-Scanner
// markiert ein zusätzliches `display()` bei vorhandenem `getSettingDefinitions()` sogar als
// Warnung — `obsidianmd/settings-tab/no-deprecated-display`). Bedingte Zeilen werden
// WEGGELASSEN, nicht per `visible` versteckt. `settingBodyHost` bleibt im Einsatz — nicht für
// den Fallback-Renderpfad, sondern als Hatch-Baustein für die Mehrfeld-Zeilen (Konto, Sammlung).
import {
  Notice,
  PluginSettingTab,
  Setting,
  SettingPage,
  type App,
  type ExtraButtonComponent,
  type Plugin,
  type SettingDefinitionGroup,
  type SettingDefinitionItem,
  type SettingDefinitionList,
  type SettingGroupItem,
} from "obsidian";
import type { DiscoveryResult } from "../core/dav/discovery";
import { defaultTodoProfile, profileTemplates, validateProfile, type MappingProfile, type ProfileTemplate, profileJson } from "../core/mirror/profile";
import { HAND_VALUE_MODES, type HandValueMode } from "../core/mirror/hand-value";
import { addressHosts, collectionSupports, effectiveProfile, newId, sourceOf, type Account, type CollectionConfig, type PluginSettings } from "../core/settings";
import type { RunInfo } from "../core/state/collection-state";
import { t } from "../strings";
import { confirmAction } from "../../../kit-obsidian/confirm";
import { pickItem } from "../../../kit-obsidian/pick-note";
import { accountSecretId } from "./account-secrets";
import { secretSettingDefinition } from "../../../kit-obsidian/secret-setting";
import { lineListSettingDefinition } from "../../../kit-obsidian/line-list-setting";
import { FolderSuggest } from "../../../kit-obsidian/folder-suggest";
import { githubHelpUrls } from "../../../kit-obsidian/help-setting";
import { installSettingsOverviewRefresh, settingsOverviewDefinitions, type SettingsArea } from "../../../kit-obsidian/settings-overview";
import { getLang } from "../../../code-kit/i18n";
import { renderSettingDefinitions, settingBodyHost } from "../../../kit-obsidian/settings_walker";
import { promptText } from "../../../kit-obsidian/prompt-text";
import { profileFromTaskNotes, readTaskNotes } from "./tasknotes";
import type { DeviceSecretStore } from "../../../kit-obsidian/device-secrets";
import { describeError } from "./error-i18n";
import { buildSegmentedControl } from "../../../kit-obsidian/segmented-control";
import type { PseudonymizeMode } from "../../../kit/pseudonymize-mode";

/** Was der Tab vom Plugin braucht — als Interface, damit Tests eine Attrappe geben können. */
export interface SettingsHost {
  settings: PluginSettings;
  saveSettings(): Promise<void>;
  secrets: DeviceSecretStore;
  /** Baut einen Transport mit dem hinterlegten Passwort, ruft core discover(). */
  discover(account: Account): Promise<DiscoveryResult>;
  /** Die Server, die auf diesem Gerät das Passwort neben dem der Kontoadresse bekommen. */
  allowedHosts(account: Account): string[];
  syncNow(collectionId?: string): void;
  preview(): void;
  /** Öffnet das Fenster der offenen Entscheidungen. */
  decide(): void;
  status(collectionId: string): { lastRun?: RunInfo; running: boolean };
  rand(): number;
  /** Entfernt den gespeicherten Sync-Zustand einer Sammlung (`state/<source>.json`) —
   *  gebraucht beim Konto-Löschen, damit ein spaeter neu angelegtes Konto mit gleicher
   *  Sammlung nicht auf verwaisten Snapshot/Verlauf trifft. */
  removeState(source: string): void;
  /** Startet den Adoptions-Fluss (Server-Eintraege ↔ bestehende Notizen) fuer eine Sammlung. */
  adopt(collectionId: string): void;
  /** Baut eine Sammlung vollständig neu aus dem Server auf (Vorschau, dann Lauf). */
  rebuild(collectionId: string): void;
  /** Leitet aus der aktiven Notiz ein neues Zuordnungsprofil ab (Kind-Wahl passiert im Host). */
  profileFromActiveNote(): void;
}

/** Gleiches Schema, gleicher Host und Port; was sich nicht lesen lässt, gleicht nur demselben Text (Regel wie `sameServer` in code-kit `endpoint_config`, dort nicht exportiert). */
function sameServer(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.protocol === y.protocol && x.host === y.host && x.host !== "";
  } catch {
    return a.trim() === b.trim();
  }
}

const COLLECTION_KEY = /^collections\.([^.]+)\.(enabled|profileId|skipRecurring|expandSeries)$/;

export class CalendarNotesSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    plugin: Plugin,
    private readonly host: SettingsHost,
  ) {
    super(app, plugin);
    installSettingsOverviewRefresh(this, () => this.areas());
  }

  // ── Die eine Wahrheit ────────────────────────────────────────────────────
  getSettingDefinitions(): SettingDefinitionItem[] {
    return settingsOverviewDefinitions({
      // UI-STANDARD §8 help row: always the first element, before every area.
      help: {
        ...githubHelpUrls("calendar-notes"),
        texts: {
          name: t("settings.help.name"),
          desc: t("settings.help.desc"),
          openDocs: t("settings.help.openDocs"),
          reportIssue: t("settings.help.reportIssue"),
        },
      },
      areas: this.areas(),
      lang: getLang() === "de" ? "de" : "en",
    });
  }

  /** Die Bereiche der Seite (Einstellungs-Angleichung Runde 2): rund 15 Zeilen, also eine Seite mit Abschnitten. Die Zeilen der Sammlungen (fünf je Sammlung) liegen auf der Konto-Seite, die als `page`-Fabrik nur eine Zeile zählt — so kippt die Gestalt nicht mit der ersten entdeckten Sammlung. Konten sind die Verbindung, dazu drei Fachbereiche. */
  private areas(): SettingsArea[] {
    return [
      { kind: "fach", name: t("settings.collections.heading"), desc: t("settings.area.collections.desc"), items: [this.collectionsGroup()] },
      { kind: "fach", name: t("settings.area.profiles"), desc: t("settings.area.profiles.desc"), items: [this.profilesIntroGroup(), this.profilesGroup()] },
      {
        kind: "fach",
        name: t("settings.sync.heading"),
        desc: t("settings.area.sync.desc"),
        items: [{ name: t("settings.sync.intro"), desc: t("settings.sync.introDesc") }, this.syncGroup(), this.actionsGroup()],
      },
      // Die Konten-Liste steht vorn, ohne Erklärkasten davor: der fachliche Satz dazu steht beim Abgleich.
      { kind: "connection", items: [this.accountsGroup()] },
    ];
  }

  // ── Konten ───────────────────────────────────────────────────────────────
  private accountsGroup(): SettingDefinitionList {
    const accounts = this.host.settings.accounts;
    const items: SettingGroupItem[] = accounts.map((acc) => ({
      name: acc.name || acc.baseUrl,
      render: (setting: Setting) => this.renderAccountRow(setting, acc),
    }));
    return {
      type: "list",
      heading: t("settings.accounts.heading"),
      items,
      emptyState: t("settings.accounts.empty"),
      onDelete: (index) => this.confirmDeleteAccount(accounts[index]!.id),
      addItem: { name: t("settings.accounts.add"), action: () => this.addAccount() },
    };
  }

  private renderAccountRow(setting: Setting, account: Account): () => void {
    const host = settingBodyHost(setting);
    // Die Adresse gilt erst beim Verlassen des Feldes (oder beim Abbau der Zeile): nie eine halb getippte.
    let draftUrl: string | undefined;
    const commitUrl = (): void => {
      if (draftUrl === undefined) return;
      const baseUrl = draftUrl;
      draftUrl = undefined;
      this.updateAccount(account.id, { baseUrl });
    };
    new Setting(host).setName(t("settings.accounts.name")).setDesc(t("settings.accounts.nameDesc")).addText((c) => c.setValue(account.name).onChange((v) => this.updateAccount(account.id, { name: v })));
    new Setting(host).setName(t("settings.accounts.baseUrl")).setDesc(t("settings.accounts.baseUrlDesc")).addText((c) => {
      c.setValue(account.baseUrl).onChange((v) => { draftUrl = v; });
      c.inputEl.addEventListener("blur", commitUrl);
    });
    new Setting(host).setName(t("settings.accounts.insecureHttp")).setDesc(t("settings.accounts.insecureHttpDesc")).addToggle((c) => c.setValue(account.allowInsecureHttp === true).onChange((v) => this.updateAccount(account.id, { allowInsecureHttp: v })));
    new Setting(host).setName(t("settings.accounts.username")).setDesc(t("settings.accounts.usernameDesc")).addText((c) => c.setValue(account.username).onChange((v) => this.updateAccount(account.id, { username: v })));

    const releasePassword = this.renderPasswordRow(host, account.id);

    new Setting(host)
      .setName(t("settings.accounts.testButton"))
      .setDesc(t("settings.accounts.testButtonDesc"))
      .addButton((b) => b.setButtonText(t("settings.accounts.testButton")).onClick(() => {
        commitUrl(); // ein Tipp nimmt dem Feld nicht überall den Fokus
        void this.testAccount(account);
      }));

    const servers = [...new Set([...addressHosts({}, [{ href: account.baseUrl }]), ...this.host.allowedHosts(account)])];
    if (servers.length > 0) new Setting(host).setName(t("settings.accounts.hosts")).setDesc(t("settings.accounts.hostsDesc", servers.join(", ")));

    this.renderCollectionPicker(host, account);
    return () => {
      commitUrl();
      releasePassword();
    };
  }

  /** Die Passwort-Zeile (Kit `secretSettingDefinition`): geschrieben wird immer unter der eigenen Id des Kontos. Ein Konto, das auf einen
   *  fremden Schlüsselbund-Eintrag verweist (früher per Auswahl verknüpft), liest ihn weiter; eine Eingabe hängt das Konto auf den eigenen
   *  Eintrag um, der fremde bleibt unverändert. Gibt den Abbau zurück (er schreibt eine noch offene Eingabe). */
  private renderPasswordRow(host: HTMLElement, accountId: string): () => void {
    const ownId = accountSecretId(this.host.settings, accountId);
    const linked = (): string => this.host.settings.accounts.find((a) => a.id === accountId)?.secretId ?? "";
    const stored = (): string => (linked() === "" ? "" : this.host.secrets.get(linked()) ?? "");
    const source = (): string => this.host.secrets.source(linked());
    const notes = [
      source() !== "" && source() !== ownId ? t("settings.accounts.linkedSecret", source()) : "",
      t("settings.accounts.passwordDesc"),
    ];
    const row = secretSettingDefinition({
      name: t("settings.accounts.password"),
      desc: notes.filter((n) => n !== "").join(" "),
      store: this.host.secrets,
      id: ownId,
      value: stored,
      // Als Platzhalter, nicht in der Beschreibung: dort bliebe der Satz nach dem Eintippen stehen.
      placeholder: t("settings.accounts.noSecret"),
      lang: getLang() === "de" ? "de" : "en",
      // `previousSecretId` muss beim Tippen weg: sonst holte der naechste Start nach einem geleerten Feld den alten Wert zurueck.
      onChange: () => { this.updateAccount(accountId, { secretId: ownId, previousSecretId: "" }); },
    });
    const release = row.render(new Setting(host), undefined as never) as (() => void) | undefined;
    return () => release?.();
  }

  /** Die Auswahl „was soll gespiegelt werden?" — direkt unter dem Discovery-Button.
   *
   *  Sie stand bis 0.1.9 ausschliesslich unter „Kalender & Adressbuecher", dort aber eine
   *  Ebene tief hinter einer Seite, die den KONTOnamen traegt (eine Obsidian-Gruppe darf keine
   *  Gruppe enthalten, nur Seiten — s. Kommentar an `collectionsGroup`). Beim Erstkontakt
   *  2026-08-29 las sich das als „ich habe nur eine Sammlung", und die Anschlussfrage war, ob
   *  der zweite Menuepunkt ueberhaupt noetig sei. Entschieden am 2026-08-30: die AUSWAHL kommt
   *  hierher, die Feineinstellung (Profil, Ordner, Abgleichen, Verknuepfen) bleibt dort — ein
   *  Einrichtungsweg, aber ohne fuenf Zeilen je Sammlung in einer aufklappbaren Zeile zu stapeln.
   *
   *  Der Haken ist derselbe Wert wie auf der Sammlungs-Seite (`enabled`), kein zweiter Zustand. */
  private renderCollectionPicker(host: HTMLElement, account: Account): void {
    new Setting(host).setName(t("settings.accounts.collectionsHeading")).setHeading();
    const cols = this.host.settings.collections.filter((c) => c.accountId === account.id);
    if (cols.length === 0) {
      new Setting(host).setDesc(t("settings.accounts.collectionsEmpty"));
      return;
    }
    for (const c of cols) {
      new Setting(host)
        .setName(c.displayName)
        .setDesc(this.enabledDesc(c))
        .addToggle((tg) => tg.setValue(c.enabled).onChange((v) => this.updateCollection(c.id, { enabled: v })));
    }
  }

  /** Erklaerung am „spiegeln"-Schalter — EINE Quelle fuer beide Orte, an denen er steht.
   *  Zwei Texte fuer denselben Schalter waeren zwei Wahrheiten; die Warnung „diese Sammlung
   *  fuehrt keine Termine" ist genau die, die man an der Auswahl braucht, nicht erst danach. */
  private enabledDesc(c: CollectionConfig): string {
    const profile = effectiveProfile(this.host.settings, c);
    if (!profile || collectionSupports(c, profile.kind)) return t("settings.collections.enabledDesc");
    return t("settings.collections.enabledMismatch", (c.components ?? []).join(", "));
  }

  private updateAccount(id: string, patch: Partial<Account>): void {
    // Ein anderer Server (Schema, Host, Port): die gelernten gelten nicht weiter (`[]` füllt das nächste Laden nicht neu).
    const apply = (a: Account): Account => ({ ...a, ...patch, ...(patch.baseUrl !== undefined && !sameServer(patch.baseUrl, a.baseUrl) ? { hosts: [] } : {}) });
    this.host.settings = { ...this.host.settings, accounts: this.host.settings.accounts.map((a) => (a.id === id ? apply(a) : a)) };
    void this.host.saveSettings();
  }

  private addAccount(): void {
    const id = newId("acc", () => this.host.rand());
    const account: Account = { id, name: t("settings.accounts.newAccountDefaultName"), baseUrl: "", username: "", secretId: accountSecretId(this.host.settings, id) };
    this.host.settings = { ...this.host.settings, accounts: [...this.host.settings.accounts, account] };
    void this.host.saveSettings();
    this.update();
  }

  private confirmDeleteAccount(id: string): void {
    const account = this.host.settings.accounts.find((a) => a.id === id);
    if (!account) return;
    const n = this.host.settings.collections.filter((c) => c.accountId === id).length;
    void confirmAction(this.app, {
      title: t("settings.accounts.deleteTitle"),
      message: t("settings.accounts.deleteMessage", account.name || account.baseUrl, n),
      confirmLabel: t("settings.accounts.deleteConfirm"),
      cancelLabel: t("adopt.cancel"),
    }).then((ok) => {
      if (ok) this.deleteAccount(id);
      else this.update();
    });
  }

  private deleteAccount(id: string): void {
    const s = this.host.settings;
    const removedCollections = s.collections.filter((c) => c.accountId === id);
    this.host.settings = { ...s, accounts: s.accounts.filter((a) => a.id !== id), collections: s.collections.filter((c) => c.accountId !== id) };
    void this.host.saveSettings();
    for (const c of removedCollections) this.host.removeState(sourceOf(c));
    // Geloescht werden nur die eigenen Eintraege des Kontos, fuer jeden Server. Ein frueher verknuepfter fremder Eintrag gehoert dem Nutzer und bleibt.
    try {
      this.host.secrets.deleteAll(accountSecretId(s, id));
    } catch (e) {
      new Notice(t("notice.unexpected", t("op.removeSecret"), describeError(e)));
    }
    this.update();
  }

  private async testAccount(rendered: Account): Promise<void> {
    // Die Zeile wurde mit dem Stand beim Zeichnen gebaut; seitdem Getipptes (Adresse, Benutzer, Passwort-Verweis) steht in den Einstellungen.
    const account = this.host.settings.accounts.find((a) => a.id === rendered.id) ?? rendered;
    try {
      const result = await this.host.discover(account);
      if (this.mergeDiscoveredCollections(account, result)) new Notice(t("notice.discoverOk", result.collections.length, result.warnings.length));
      else new Notice(t("notice.discoverStale"));
    } catch (e) {
      new Notice(t("notice.discoverFailed", describeError(e)));
    }
    this.update();
  }

  /** `false`: die Adresse wurde während der Erkennung geändert, das Ergebnis wird verworfen. */
  private mergeDiscoveredCollections(account: Account, result: DiscoveryResult): boolean {
    const s = this.host.settings;
    if (s.accounts.find((a) => a.id === account.id)?.baseUrl !== account.baseUrl) return false;
    const existingByHref = new Map(s.collections.filter((c) => c.accountId === account.id).map((c) => [c.href, c]));
    const merged: CollectionConfig[] = [];
    const seenHrefs = new Set<string>();
    for (const dc of result.collections) {
      seenHrefs.add(dc.href);
      const prev = existingByHref.get(dc.href);
      if (prev) {
        // `components` wird bewusst GESETZT ODER GELOESCHT (nicht wie ctag/syncToken nur bei
        // Vorhandensein uebernommen): zieht der Server seine Angabe zurueck, bliebe eine
        // Sammlung sonst dauerhaft gesperrt, weil der alte Wert als Wahrheit stehenbleibt.
        const { components: _drop, ...rest } = prev;
        merged.push({ ...rest, displayName: dc.displayName, readOnly: dc.readOnly, ...(dc.components?.length ? { components: dc.components } : {}), ...(dc.ctag ? { ctag: dc.ctag } : {}), ...(dc.syncToken ? { syncToken: dc.syncToken } : {}) });
      } else {
        const isTodoOnly = dc.kind === "calendar" && dc.components?.length
          ? dc.components.some((x) => x.toUpperCase() === "VTODO") && !dc.components.some((x) => x.toUpperCase() === "VEVENT")
          : false;
        const profileId = dc.kind !== "calendar" ? "default-contact" : isTodoOnly ? "default-todo" : "default-event";
        merged.push({ id: newId("col", () => this.host.rand()), accountId: account.id, href: dc.href, kind: dc.kind, displayName: dc.displayName, enabled: false, profileId, readOnly: dc.readOnly, ...(dc.components?.length ? { components: dc.components } : {}) });
      }
    }
    // Sammlungen dieses Kontos, die die Discovery diesmal NICHT zurueckgab (Server-seitig
    // temporaer weg, Timeout, Filter) bleiben unveraendert bestehen — sonst verliert eine
    // aktivierte Sammlung stillschweigend ihre Konfiguration (enabled/profileId/folderOverride).
    const keptExisting = s.collections.filter((c) => c.accountId === account.id && !seenHrefs.has(c.href));
    const untouched = s.collections.filter((c) => c.accountId !== account.id);
    const accounts = s.accounts.map((a) =>
      a.id === account.id
        ? { ...a, principal: result.principal, ...(result.calendarHome ? { calendarHome: result.calendarHome } : {}), ...(result.addressbookHome ? { addressbookHome: result.addressbookHome } : {}) }
        : a,
    );
    this.host.settings = { ...s, accounts, collections: [...untouched, ...merged, ...keptExisting] };
    void this.host.saveSettings();
    return true;
  }

  // ── Sammlungen ───────────────────────────────────────────────────────────
  // Eine Gruppe kann laut Obsidian-Typing (`SettingGroupItem` = `SettingDefinition |
  // SettingDefinitionPage`, KEINE verschachtelte `SettingDefinitionGroup`) keine Gruppe
  // enthalten — nur Seiten oder einfache Zeilen. Konto-Ebene wird deshalb als navigierbare
  // `page` gefuehrt, und zwar als Fabrik (`page`) statt mit `items`: die Kit-Uebersicht zaehlt
  // die Zeilen hinter `items` mit und kippt ab 20 auf Unterseiten, ein `update()` nach der
  // Verbindungspruefung spraenge dann auf die Uebersicht.
  private collectionsGroup(): SettingDefinitionGroup {
    const s = this.host.settings;
    const items: SettingGroupItem[] = [{ name: t("settings.collections.intro"), desc: t("settings.collections.introDesc") }];
    for (const account of s.accounts) {
      const cols = s.collections.filter((c) => c.accountId === account.id);
      if (cols.length === 0) continue;
      // Die Seite traegt den KONTOnamen, weil eine Obsidian-Gruppe keine Gruppe enthalten darf
      // (nur Seiten). Ohne Zusatz liest sich der Kontoname wie der Name einer Sammlung — genau
      // dieser Eindruck entstand beim Erstkontakt 2026-08-29 ("sieht aus, als haette ich nur eine").
      const name = t("settings.collections.accountPage", account.name, String(cols.length));
      items.push({ type: "page", name, page: () => this.collectionsPage(account.id, name) });
    }
    if (items.length === 1) items.push({ name: t("settings.collections.empty") });
    return { type: "group", items };
  }

  /** Die Konto-Seite: je Sammlung eine Gruppe, gezeichnet vom Kit-Zeichner aus denselben Definitionen. Gelesen wird beim Oeffnen, nicht beim Bau der Uebersicht. */
  private collectionsPage(accountId: string, title: string): SettingPage {
    const definitions = (): SettingDefinitionGroup[] => {
      const s = this.host.settings;
      return s.collections.filter((c) => c.accountId === accountId).map((c) => this.collectionGroup(c, s));
    };
    const draw = (el: HTMLElement, redraw: () => void): (() => void) =>
      renderSettingDefinitions(el, definitions(), {
        getControlValue: (key) => this.getControlValue(key),
        setControlValue: async (key, value) => {
          await this.setControlValue(key, value);
          // Das Profil bestimmt die Warnung am Schalter derselben Sammlung.
          if (key.endsWith(".profileId")) redraw();
        },
      }, this.app);
    // Die Klasse entsteht erst beim Oeffnen: ein `extends` auf Modulebene braeuchte `SettingPage` schon beim Import.
    class CollectionsPage extends SettingPage {
      private cleanup: (() => void) | undefined;
      readonly definitions = definitions;
      display(): void {
        this.cleanup?.();
        this.containerEl.empty();
        this.cleanup = draw(this.containerEl, () => this.display());
      }
      hide(): void {
        this.cleanup?.();
        this.cleanup = undefined;
        super.hide();
      }
    }
    const page = new CollectionsPage();
    page.title = title;
    return page;
  }

  private collectionGroup(c: CollectionConfig, s: PluginSettings): SettingDefinitionGroup {
    // Angeboten wird, was zur Sammlung passt: Adressbuch -> Kontakt; Kalender -> Termin, und Aufgabe, wenn die
    // Sammlung ausdruecklich VTODO fuehrt. Das GESETZTE Profil steht immer darunter — sonst zeigt das Dropdown
    // fuer eine Aufgaben-Sammlung nichts an (gemessen 2026-10-14), obwohl der Sync dieses Profil nutzt.
    const offersTodo = (c.components ?? []).some((x) => x.toUpperCase() === "VTODO");
    const fits = (p: MappingProfile): boolean => p.id === c.profileId || (c.kind === "addressbook" ? p.kind === "contact" : p.kind === "event" || (offersTodo && p.kind === "todo"));
    const profileOptions: Record<string, string> = {};
    for (const p of s.profiles.filter(fits)) profileOptions[p.id] = p.name;
    return {
      type: "group",
      heading: c.displayName,
      items: [
        // Eine Sammlung, die keine Termine fuehrt, wird vom Sync uebersprungen — das muss an
        // der Zeile stehen, sonst schaltet der Nutzer sie ein und wartet wortlos auf nichts.
        {
          name: t("settings.collections.enabled"),
          desc: this.enabledDesc(c),
          control: { type: "toggle", key: `collections.${c.id}.enabled` },
        },
        { name: t("settings.collections.profile"), desc: t("settings.collections.profileDesc"), control: { type: "dropdown", key: `collections.${c.id}.profileId`, options: profileOptions } },
        { name: t("settings.collections.folder"), desc: t("settings.collections.folderDesc"), render: (setting: Setting) => this.renderFolderOverride(setting, c) },
        // Import-Filter: nur Termine.
        ...(s.profiles.find((p) => p.id === c.profileId)?.kind === "event" ? this.eventImportItems(c) : []),
        // Aufgaben (VTODO) tragen keine Personendaten dieser Art: der Schalter gilt nur für Termine und Kontakte.
        ...(s.profiles.find((p) => p.id === c.profileId)?.kind === "todo" ? [] : [{ name: t("settings.collections.pseudonymize"), desc: t("settings.collections.pseudonymizeDesc"), render: (setting: Setting) => this.renderPseudonymize(setting, c) }]),
        { name: t("settings.collections.syncButton"), desc: this.statusDesc(c), action: () => this.host.syncNow(c.id) },
        ...(s.profiles.find((p) => p.id === c.profileId)?.kind === "todo" ? [] : [{ name: t("settings.collections.rebuildButton"), desc: t("settings.collections.rebuildButtonDesc"), action: () => this.host.rebuild(c.id) }]),
        { name: t("settings.collections.adoptButton"), desc: t("settings.collections.adoptButtonDesc"), action: () => this.host.adopt(c.id) },
      ],
    };
  }

  private eventImportItems(c: CollectionConfig): SettingGroupItem[] {
    return [
      { name: t("settings.collections.expandSeries"), desc: t("settings.collections.expandSeriesDesc"), control: { type: "toggle", key: `collections.${c.id}.expandSeries` } },
      { name: t("settings.collections.skipRecurring"), desc: t("settings.collections.skipRecurringDesc"), control: { type: "toggle", key: `collections.${c.id}.skipRecurring` } },
      lineListSettingDefinition({
        id: `skipTitles:${c.id}`,
        name: t("settings.collections.skipTitles"),
        desc: t("settings.collections.skipTitlesDesc"),
        lang: getLang() === "de" ? "de" : "en",
        value: () => (this.host.settings.collections.find((x) => x.id === c.id)?.skipTitles ?? []).join("\n"),
        onChange: (_text, entries) => this.updateCollection(c.id, { skipTitles: entries.length > 0 ? entries : undefined }),
      }),
    ];
  }

  /** Der Schalter „Pseudonymisieren“ einer Sammlung: Aus / Wenn verfügbar / Verlangt als Segment-Schalter (UI-STANDARD §8). */
  private renderPseudonymize(setting: Setting, c: CollectionConfig): void {
    buildSegmentedControl<PseudonymizeMode>(setting.controlEl, {
      options: [
        { value: "off", label: t("settings.pseudonymize.off") },
        { value: "if-available", label: t("settings.pseudonymize.ifAvailable") },
        { value: "required", label: t("settings.pseudonymize.required") },
      ],
      value: c.pseudonymize ?? "off",
      ariaLabel: t("settings.collections.pseudonymize"),
      onChange: (v) => this.updateCollection(c.id, { pseudonymize: v === "off" ? undefined : v }),
    });
  }

  private renderFolderOverride(setting: Setting, c: CollectionConfig): void {
    setting.addText((tc) => {
      tc.setValue(c.folderOverride ?? "").onChange((v) => this.updateCollection(c.id, { folderOverride: v || undefined }));
      new FolderSuggest(this.app, tc.inputEl);
    });
  }

  private statusDesc(c: CollectionConfig): string {
    const st = this.host.status(c.id);
    if (st.running) return t("settings.collections.status.running");
    const run = st.lastRun;
    if (!run) return t("settings.collections.status.never");
    if (!run.ok || run.error) return t("settings.collections.status.error", run.error ?? "?");
    const n = run.counts;
    const base = t("settings.collections.status.ok", n.created, n.updated, n.archived, n.deleted, n.skipped, n.errors);
    const skippedNote = (n.filtered ? ` ${t("settings.collections.status.filtered", n.filtered)}` : "") + (n.waiting ? ` ${t("settings.collections.status.waiting", n.waiting)}` : "");
    const comp = run.composition;
    if (!comp || comp.allDay + comp.timed === 0) return `${base}${skippedNote}`;
    // Mehr als neun von zehn Terminen ganztaegig (Geburtstage, Feiertage): die Ganztags-Vorlage passt besser.
    const hint = comp.allDay * 10 >= (comp.allDay + comp.timed) * 9 ? ` ${t("settings.collections.compositionAllDayHint")}` : "";
    return `${base}${skippedNote} ${t("settings.collections.composition", comp.allDay, comp.timed)}${hint}`;
  }

  private updateCollection(id: string, patch: Partial<CollectionConfig>): void {
    this.host.settings = { ...this.host.settings, collections: this.host.settings.collections.map((c) => (c.id === id ? { ...c, ...patch } : c)) };
    void this.host.saveSettings();
  }

  // ── Profile ──────────────────────────────────────────────────────────────
  /** Erklaerung + der Weg zum ersten Profil. Bewusst NICHT in `profilesGroup()`: dort wuerde
   *  jede Fremdzeile die `onDelete`-Indizes der Liste verschieben. */
  private profilesIntroGroup(): SettingDefinitionGroup {
    return {
      type: "group",
      items: [
        { name: t("settings.profiles.intro"), desc: t("settings.profiles.introDesc") },
        { name: t("settings.profiles.fromNote"), desc: t("settings.profiles.fromNoteDesc"), action: () => this.host.profileFromActiveNote() },
      ],
    };
  }

  private profilesGroup(): SettingDefinitionList {
    const s = this.host.settings;
    const items: SettingGroupItem[] = s.profiles.map((p) => ({
      name: p.name,
      desc: p.kind === "contact" ? t("settings.profiles.kindContact") : p.kind === "todo" ? t("settings.profiles.kindTodo") : t("settings.profiles.kindEvent"),
      render: (setting: Setting) => this.renderProfileRow(setting, p),
    }));
    // Der Knopf wird nur gerendert, wenn readTaskNotes(...) tatsaechlich etwas liefert — ein
    // toter Knopf, der beim Druecken nur eine Fehlermeldung zeigt, ist schlechter als keiner.
    const tasknotesAvailable = readTaskNotes(this.app) !== undefined;
    return {
      type: "list",
      items,
      emptyState: t("settings.profiles.empty"),
      onDelete: (index) => this.deleteProfile(s.profiles[index]!.id),
      addItem: { name: t("settings.profiles.add"), action: () => this.addProfile() },
      extraButtons: [
        (btn) => btn.setIcon("clipboard-paste").setTooltip(t("settings.profiles.import")).onClick(() => this.openImportModal()),
        (btn) => btn.setIcon("wand").setTooltip(t("settings.profiles.fromNoteButton")).onClick(() => this.host.profileFromActiveNote()),
        ...(tasknotesAvailable
          ? [(btn: ExtraButtonComponent) => btn.setIcon("list-checks").setTooltip(t("settings.profiles.fromTaskNotes")).onClick(() => this.addProfileFromTaskNotes())]
          : []),
      ],
    };
  }

  private addProfileFromTaskNotes(): void {
    const reading = readTaskNotes(this.app);
    if (!reading) {
      new Notice(t("notice.tasknotesUnavailable"));
      return;
    }
    const frueher = this.host.settings.profiles.find((x) => x.kind === "todo" && x.taskNotesSpec !== undefined);
    if (frueher?.taskNotesSpec !== undefined && frueher.taskNotesSpec !== reading.specVersion) {
      // Die API ist ein Release Candidate. Der Bruch faellt genau HIER auf — im Sync nie, weil
      // das Profil eingefroren laeuft (Spec § 5). Deshalb sagen, statt still zu ueberschreiben.
      new Notice(t("notice.tasknotesSpecChanged", frueher.taskNotesSpec, reading.specVersion), 10000);
    }
    const id = newId("profile", () => this.host.rand());
    const { profile, warnings } = profileFromTaskNotes(reading, defaultTodoProfile(), t("settings.profiles.fromTaskNotes.name"), id);
    this.host.settings = { ...this.host.settings, profiles: [...this.host.settings.profiles, profile] };
    void this.host.saveSettings();
    this.update();
    if (warnings.includes("cancelled-collides-with-completed")) new Notice(t("notice.tasknotesCancelledCollides"), 10000);
    else new Notice(t("notice.tasknotesProfileCreated", profile.name));
  }

  private renderProfileRow(setting: Setting, p: MappingProfile): void {
    setting.addButton((b) => b.setButtonText(t("settings.profiles.edit")).onClick(() => this.openEditModal(p)));
    setting.addButton((b) => b.setButtonText(t("settings.profiles.export")).onClick(() => void this.exportProfile(p)));
  }

  private openEditModal(p: MappingProfile): void {
    void this.askProfileJson(profileJson(p)).then((raw) => { if (raw !== null) this.saveProfileJson(p.id, raw); });
  }

  private openImportModal(): void {
    void this.askProfileJson("").then((raw) => { if (raw !== null) this.importProfileJson(raw); });
  }

  private askProfileJson(initial: string): Promise<string | null> {
    return promptText(this.app, {
      title: t("settings.profiles.jsonTitle"),
      initial,
      multiline: true,
      rows: 16,
      okLabel: t("settings.profiles.save"),
      cancelLabel: t("settings.profiles.cancel"),
    });
  }

  private saveProfileJson(originalId: string, raw: string): void {
    const parsed = this.parseJson(raw);
    if (parsed === undefined) return;
    const v = validateProfile(parsed);
    if (!v.ok) {
      new Notice(t("notice.profileInvalid", v.errors.join("; ")));
      return;
    }
    const profile: MappingProfile = { ...v.profile, id: originalId };
    this.host.settings = { ...this.host.settings, profiles: this.host.settings.profiles.map((x) => (x.id === originalId ? profile : x)) };
    void this.host.saveSettings();
    this.update();
  }

  private importProfileJson(raw: string): void {
    const parsed = this.parseJson(raw);
    if (parsed === undefined) return;
    const v = validateProfile(parsed);
    if (!v.ok) {
      new Notice(t("notice.profileInvalid", v.errors.join("; ")));
      return;
    }
    const s = this.host.settings;
    const idTaken = s.profiles.some((x) => x.id === v.profile.id);
    const profile = idTaken ? { ...v.profile, id: newId("profile", () => this.host.rand()) } : v.profile;
    this.host.settings = { ...s, profiles: [...s.profiles, profile] };
    void this.host.saveSettings();
    this.update();
  }

  private parseJson(raw: string): unknown {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      new Notice(t("notice.jsonInvalid"));
      return undefined;
    }
  }

  private deleteProfile(id: string): void {
    const s = this.host.settings;
    if (s.collections.some((c) => c.profileId === id)) {
      new Notice(t("notice.profileInUse"));
      return;
    }
    this.host.settings = { ...s, profiles: s.profiles.filter((p) => p.id !== id) };
    void this.host.saveSettings();
    this.update();
  }

  /** Eine Vorlage waehlen (Termin, Ganztags-Kalender, Kontakt, Aufgaben) statt immer dasselbe Standardprofil. */
  private addProfile(): void {
    void pickItem(this.app, { items: profileTemplates(), itemText: (tpl) => t(`settings.profiles.template.${tpl.key}`), placeholder: t("settings.profiles.template.placeholder") })
      .then((tpl) => { if (tpl) this.addProfileFromTemplate(tpl); });
  }

  private addProfileFromTemplate(tpl: ProfileTemplate): void {
    const base = tpl.build();
    const profile: MappingProfile = { ...base, id: newId("profile", () => this.host.rand()), name: t(`settings.profiles.template.${tpl.key}`) };
    this.host.settings = { ...this.host.settings, profiles: [...this.host.settings.profiles, profile] };
    void this.host.saveSettings();
    this.update();
  }

  private async exportProfile(p: MappingProfile): Promise<void> {
    const json = profileJson(p);
    // Property-Read VOR jedem Zugriff prüfen (REGISTRY „Text in die Zwischenablage schreiben"):
    // in non-secure Contexts wirft schon das Lesen von `navigator.clipboard` synchron.
    const clipboard = navigator.clipboard;
    if (!clipboard) {
      new Notice(t("notice.clipboardUnavailable"));
      return;
    }
    try {
      await clipboard.writeText(json);
      new Notice(t("notice.copied"));
    } catch (e) {
      new Notice(t("notice.copyFailed", describeError(e)));
    }
  }

  // ── Synchronisation ──────────────────────────────────────────────────────
  private syncGroup(): SettingDefinitionGroup {
    const items: SettingGroupItem[] = [
      { name: t("settings.sync.intervalMinutes"), desc: t("settings.sync.intervalMinutesDesc"), control: { type: "number", key: "sync.intervalMinutes", min: 0 } },
      { name: t("settings.sync.mobileIntervalMinutes"), desc: t("settings.sync.mobileIntervalMinutesDesc"), control: { type: "number", key: "sync.mobileIntervalMinutes", min: 0 } },
      { name: t("settings.sync.pastDays"), desc: t("settings.sync.pastDaysDesc"), control: { type: "number", key: "sync.pastDays", min: 0 } },
      { name: t("settings.sync.futureDays"), desc: t("settings.sync.futureDaysDesc"), control: { type: "number", key: "sync.futureDays", min: 0 } },
      { name: t("settings.sync.startupDelaySeconds"), desc: t("settings.sync.startupDelaySecondsDesc"), control: { type: "number", key: "sync.startupDelaySeconds", min: 0 } },
      { name: t("settings.sync.handValues"), desc: t("settings.sync.handValuesDesc"), render: (setting) => this.renderHandValues(setting) },
    ];
    return { type: "group", items };
  }

  /** Die drei Stellungen für Handwerte als Segment-Schalter (UI-STANDARD §8), wie „Pseudonymisieren“. */
  private renderHandValues(setting: Setting): void {
    buildSegmentedControl<HandValueMode>(setting.controlEl, {
      options: HAND_VALUE_MODES.map((value) => ({ value, label: t(`settings.sync.handValues.${value}`) })),
      value: this.host.settings.sync.handValues,
      ariaLabel: t("settings.sync.handValues"),
      onChange: (v) => { void this.setControlValue("sync.handValues", v); },
    });
  }

  // ── Aktionen ─────────────────────────────────────────────────────────────
  private actionsGroup(): SettingDefinitionGroup {
    return {
      type: "group",
      items: [
        { name: t("settings.actions.preview"), desc: t("settings.actions.previewDesc"), action: () => this.host.preview() },
        { name: t("settings.actions.syncAll"), desc: t("settings.actions.syncAllDesc"), action: () => this.host.syncNow() },
        { name: t("settings.actions.decide"), desc: t("settings.actions.decideDesc"), action: () => this.host.decide() },
      ],
    };
  }

  // ── Kontroll-Werte für den nativen 1.13-Renderer ────────────────────────
  getControlValue(key: string): unknown {
    if (key.startsWith("sync.")) return (this.host.settings.sync as unknown as Record<string, unknown>)[key.slice("sync.".length)];
    const m = COLLECTION_KEY.exec(key);
    if (m) {
      const [, id, field] = m as unknown as [string, string, "enabled" | "profileId" | "skipRecurring" | "expandSeries"];
      const c = this.host.settings.collections.find((x) => x.id === id);
      return c ? c[field] : undefined;
    }
    return undefined;
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (key.startsWith("sync.")) {
      const field = key.slice("sync.".length);
      this.host.settings = { ...this.host.settings, sync: { ...this.host.settings.sync, [field]: value } };
    } else {
      const m = COLLECTION_KEY.exec(key);
      if (!m) return;
      const [, id, field] = m as unknown as [string, string, "enabled" | "profileId" | "skipRecurring" | "expandSeries"];
      this.host.settings = { ...this.host.settings, collections: this.host.settings.collections.map((c) => (c.id === id ? { ...c, [field]: value } : c)) };
    }
    // Kein this.refresh() hier: keine Zeile wird abhängig von sync/collections-Feldern
    // ein-/ausgeblendet — der 1.13-Renderer kommittiert den geänderten Regler selbst. Ein Full-Rebuild
    // würde zudem jede Render-Hatch (u. a. die Passwort-Zeile je Konto) unnötig neu ausführen.
    await this.host.saveSettings();
  }
}
