// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/obsidian/app.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { Notice, Plugin, Platform, TFile, type App } from "obsidian";
import { candidateNotes, countTypeExcluded, matchItemsRevealed, type CandidateNote, type ServerItem } from "../core/adopt/match";
import { revealText } from "../core/sync/execute";
import { countInSyncWindow, planAdoption, stateAfterAdoption, type AdoptDecision, type LinkPlan } from "../core/adopt/plan";
import { windowFor } from "../core/mirror/window";
import { loadServerItems } from "../core/adopt/service";
import { protectDelta } from "../core/transform/protect-delta";
import { hrefPath } from "../core/dav/url";
import { discover, type DiscoveryResult } from "../core/dav/discovery";
import { discoverScheduling } from "../core/dav/scheduling";
import type { MappingProfile, ProfileKind } from "../core/mirror/profile";
import { suggestProfileFromNote } from "../core/mirror/profile-from-note";
import { assertNever } from "../core/mirror/kind";
import { addressHosts, effectiveProfile, normalizeSettings, repairSecretLinks, shouldSyncOnStartup, sourceOf, type Account, type CollectionConfig, type PluginSettings } from "../core/settings";
import type { CalendarNotesApi } from "../core/api/types";
import { ensureDefaultCommands } from "../core/commands/registry";
import type { RunInfo } from "../core/state/collection-state";
import { createEmitter, type SyncEvents } from "../core/sync/events";
import { SyncService } from "../core/sync/service";
import { applyHandDecisions, listHandDecisions } from "../core/sync/hand-decisions";
import type { CollectionRunResult, SyncDeps } from "../core/sync/types";
import { STRINGS, t } from "../strings";
import { initPluginLanguage } from "../../../kit-obsidian/plugin-language";
import { AdoptionModal, summarizeAdoption } from "./adoption-modal";
import { countWithheld, createPluginApi } from "./api";
import { calendarCliActions, cliState } from "./cli";
import { CommandFlow } from "./command-flow";
import { DecisionModal } from "./decision-modal";
import { InviteRouter } from "./invite";
import { buildSyncDeps, createMailTransportRegistry, handEditedText, type MailTransportRegistry } from "./plugin-host";
import { openPreview } from "./preview-modal";
import { CalendarNotesSettingTab, type SettingsHost } from "./settings-tab";
import { accountTransport } from "./transport";
import { deviceHosts, type DeviceHosts } from "./device-hosts";
import { noteFields, writeFields } from "./vault-notes";
import { isHttpsOrLoopbackUrl } from "../../../code-kit/loopback";
import { actionNotice } from "../../../kit-obsidian/action-notice";
import { pickItem } from "../../../kit-obsidian/pick-note";
import { settingsFile } from "../../../kit-obsidian/external-settings";
import { createDeviceSecrets, type DeviceSecrets, type DeviceSecretStore } from "../../../kit-obsidian/device-secrets";
import { redactUrlCredentials } from "../../../code-kit/redact";
import { adoptAccountSecrets, secretUses } from "./account-secrets";
import { pluginDir } from "../../../kit-obsidian/plugin-dir";
import { registerCliActions } from "../../../kit-obsidian/cli-actions";
import { obsidianSecretStore } from "../../../kit-obsidian/secrets";
import { describeError } from "./error-i18n";

/** "Profil aus Notiz" gibt es fuer Aufgaben bewusst nicht: dort ist der Weg der
 *  Ableitungs-Knopf aus TaskNotes (Spec § 5), der die Wertevokabulare mitbringt. Der engere
 *  Typ haelt `getItemText` erschoepfend, ohne einen Text fuer eine unerreichbare Sorte. */
type NoteProfileKind = Exclude<ProfileKind, "todo">;

function toRunInfo(finishedAt: string, r: CollectionRunResult): RunInfo {
  return { at: finishedAt, ok: r.ok, ...(r.error !== undefined ? { error: r.error } : {}), counts: r.counts, ...(r.composition ? { composition: r.composition } : {}) };
}

/** Lange genug, um den Knopf zu treffen; danach führen Befehl und Einstellungen ins Fenster. */
const DECISION_NOTICE_MS = 20000;

/** Der Ablauf der App. Die Mitglieder, die `mountCalendarNotes` am Plugin spiegelt (`index.ts`), sind die Naht fuer
 *  Plugin-API, GUI-Smoke und Aufnahme-Treiber. */
export class CalendarNotesApp {
  settings: PluginSettings = normalizeSettings(null);
  /** Der Schluesselbund, wie er auf diesem Geraet gilt; Passwoerter liest die App nur hierueber. */
  readonly secrets: DeviceSecretStore;
  private readonly deviceSecrets: DeviceSecrets;
  private readonly deviceHosts: DeviceHosts;
  service!: SyncService;
  /** Fremd-Plugin-Mail-Transporte (mailstone-Vertrag) — Task 7 exportiert register/unregister
   *  ueber die Plugin-API, `inviteRouter` liest den aktuellen Stand per Closure. */
  mailTransports!: MailTransportRegistry;
  inviteRouter!: InviteRouter;
  /** Plugin-API v1 (Task 7, Spec §5b) — `app.plugins.plugins["calendar-notes"].api`.
   *  Oeffentliches Feld, absichtlich: das IST die Schnittstelle nach aussen. */
  api!: CalendarNotesApi;
  private cliApi!: ReturnType<typeof createPluginApi>;
  commandFlow!: CommandFlow;
  deps!: SyncDeps;
  settingTab!: CalendarNotesSettingTab;
  private intervalHandle: number | undefined;
  private armedMinutes: number | undefined;
  private unloaded = false;
  private readonly decisionNotices = new Map<"asked" | "undecided", Notice>();
  private decisionModal: DecisionModal | undefined;
  private readonly lastRunCache = new Map<string, RunInfo>();

  constructor(readonly plugin: Plugin) {
    this.deviceSecrets = createDeviceSecrets(plugin.app, plugin.manifest.id, obsidianSecretStore(plugin.app));
    this.secrets = this.deviceSecrets.store;
    // Unlesbar gilt als vorhanden: dann wird nichts aus der Datei dazugenommen.
    this.deviceHosts = deviceHosts(plugin.app, plugin.manifest.id, (account) => { try { return (this.secrets.get(account.secretId) ?? "") !== ""; } catch { return true; } });
  }

  private get app(): App {
    return this.plugin.app;
  }

  async load(): Promise<void> {
    await this.loadSettings();
    initPluginLanguage({ strings: STRINGS }); // D1: die Sprache folgt Obsidian, keine eigene Wahl mehr

    // Einmalige Reparatur des 0.1.4-Schadens (ID statt Passwort im Schluesselbund) — muss vor
    // dem ersten Sync laufen, sonst meldet sich das Konto weiter mit dem Namen seines Eintrags an.
    const loaded = this.settings;
    const repaired = repairSecretLinks(loaded, this.secrets);
    // Vault-Salz vor der ersten Kennung, gespeichert BEVOR eine daraus entsteht (sonst waere der Eintrag beim naechsten Start verwaist).
    const salt = this.deviceSecrets.vaultSalt(repaired.vaultSalt, settingsFile(this.plugin));
    this.settings = { ...repaired, vaultSalt: salt.salt };
    if (repaired !== loaded || salt.changed) await this.plugin.saveData(this.settings);
    if (this.adoptSecrets()) await this.plugin.saveData(this.settings);
    this.deviceHosts.note(this.settings.accounts);
    this.deps = buildSyncDeps(this.app, pluginDir(this.plugin), this.secrets, {
      settings: () => this.settings,
      allowedHosts: (account) => this.deviceHosts.allowed(account),
      saveSettings: async (s) => {
        this.settings = s;
        await this.saveSettings();
      },
    });
    // `deps.busy` (vendor/code-kit/busy-guard.ts) wird in `buildSyncDeps` erzeugt und ist bidirektional
    // mit `executeCommandPlan` geteilt — SyncService braucht dafuer keine gesonderte Wiring
    // mehr (anders als der fruehere optionale `isBusy?()`).
    // `events` (core/sync/events.ts) wird HIER erzeugt und dem bereits gebauten `deps`
    // nachtraeglich angehaengt (`SyncDeps.events` ist optional) — SyncService/executeCommandPlan
    // lesen denselben Emitter ueber `this.deps`, die Plugin-API abonniert ihn unten.
    this.deps.events = createEmitter<SyncEvents>();
    this.deps.notify.decisions = (count) => this.announceDecisions("asked", t("notice.decisions", count));
    const handEdited = this.deps.notify.handEdited.bind(this.deps.notify);
    this.deps.notify.handEdited = (places, undecided) => (undecided ? this.announceDecisions("undecided", handEditedText(places)) : handEdited(places));
    this.service = new SyncService(this.deps);
    this.mailTransports = createMailTransportRegistry();
    this.inviteRouter = new InviteRouter(() => this.mailTransports.list(), this.app);
    // Fix-Runde 1, Punkt 0: OHNE diesen Aufruf blieb `commandRegistry()` zur Laufzeit leer —
    // `EVENT_COMMANDS`/`CONTACT_COMMANDS` (+ `undo.last`) wurden nirgends registriert, nur
    // Tests befuellten die Registry manuell. Vor `CommandFlow`/`createPluginApi`, weil beide
    // sich auf eine befuellte Registry verlassen (`commandsFor`/`findCommand`). Idempotent —
    // ein Plugin-Reload im selben Prozess wirft nicht "Doppelte Kommando-ID".
    ensureDefaultCommands();
    this.commandFlow = new CommandFlow(this.app, this.deps, this.inviteRouter);
    this.api = createPluginApi({ app: this.app, deps: this.deps, inviteRouter: this.inviteRouter, mailTransports: this.mailTransports });
    this.cliApi = createPluginApi({ app: this.app, deps: this.deps, inviteRouter: this.inviteRouter, mailTransports: this.mailTransports, stored: true });
    await this.hydrateRunCache();

    this.settingTab = new CalendarNotesSettingTab(this.app, this.plugin, this.settingsHost());
    this.plugin.addSettingTab(this.settingTab);

    this.registerCommands();
    // The commands at the Obsidian CLI (`calendar-notes:status` and the actions of `obsidian/cli.ts`); nothing on an app without the API.
    registerCliActions(this.plugin, calendarCliActions({ settings: () => this.settings, api: () => this.cliApi, withheld: (q) => countWithheld(this.deps, q) }), {
      state: () => cliState(this.settings, { busy: this.service.isRunning(), lastRun: (id) => this.lastRunCache.get(id) }),
    });
    this.rearmInterval();
    this.scheduleStartupSync();
  }

  unload(): void {
    if (this.intervalHandle !== undefined) window.clearInterval(this.intervalHandle);
    // Die Fragen selbst liegen im gespeicherten Stand und sind nach dem nächsten Laden wieder da.
    this.unloaded = true;
    for (const n of this.decisionNotices.values()) n.hide();
    this.decisionModal?.close();
  }

  // ── Settings ─────────────────────────────────────────────────────────────
  async loadSettings(): Promise<void> {
    const raw: unknown = await this.plugin.loadData();
    this.settings = normalizeSettings(raw);
    // D1 (Einstellungs-Angleichung Runde 2): die gespeicherte Sprache ist verworfen, der alte Schlüssel wird einmal weggeschrieben.
    if (typeof raw === "object" && raw !== null && "language" in raw) await this.plugin.saveData(this.settings);
  }

  /** data.json kam von außen (Sync): derselbe Prüfweg wie beim Start, ohne zu speichern. */
  reloadSettings(data: Record<string, unknown>): void {
    const repaired = repairSecretLinks(normalizeSettings(data), this.secrets);
    // Eine ältere Datei ohne Salz behält das laufende; ein neues entstünde sonst bei jedem Einlesen.
    const salt = this.deviceSecrets.vaultSalt(repaired.vaultSalt, settingsFile(this.plugin), this.settings.vaultSalt);
    this.settings = { ...repaired, vaultSalt: salt.salt };
    this.adoptSecrets();
    this.deviceHosts.note(this.settings.accounts);
    this.rearmInterval();
    this.settingTab.update();
    void this.hydrateRunCache().then(() => { this.settingTab.update(); });
  }

  /** Stellt fest, welcher Passwort-Eintrag je Konto auf diesem Gerät gilt; `true`, wenn die Konten zu speichern sind. */
  private adoptSecrets(): boolean {
    const adopted = adoptAccountSecrets(this.settings, this.deviceSecrets);
    this.settings = adopted.settings;
    for (const account of adopted.conflicts) new Notice(t("notice.secretConflict", account.name), 10000);
    for (const account of adopted.moved) new Notice(t("notice.accountTargetChanged", account.name, redactUrlCredentials(account.baseUrl)), 10000);
    return adopted.changed;
  }

  async saveSettings(): Promise<void> {
    this.deviceSecrets.follow(secretUses(this.settings));
    this.deviceHosts.note(this.settings.accounts);
    await this.plugin.saveData(this.settings);
    this.rearmInterval();
  }

  private async hydrateRunCache(): Promise<void> {
    for (const c of this.settings.collections) {
      const state = await this.deps.stateStore.load(sourceOf(c));
      if (state.lastRun) this.lastRunCache.set(c.id, state.lastRun);
    }
  }

  /** `interactive`: der Nutzer hat den Lauf ausgeloest und bekommt fehlende Passwoerter gemeldet. */
  private recordRun(finishedAt: string, results: CollectionRunResult[], interactive: boolean): void {
    const unsent = new Set<string>();
    for (const r of results) {
      // dryRun schreibt nichts; "busy" (Ueberlappung mit einem anderen Lauf) ist ebenfalls kein
      // echtes Ergebnis — beides wuerde sonst den zuletzt ECHTEN Status im Cache ueberschreiben.
      if (r.dryRun || r.skippedReason === "busy") continue;
      // Ohne Passwort ging nichts hinaus: das ist kein gelungener Lauf.
      const error = r.skippedReason === "no-secret" ? this.noSecretMessage(r.collectionId) : undefined;
      if (error !== undefined) unsent.add(error);
      this.lastRunCache.set(r.collectionId, toRunInfo(finishedAt, error !== undefined ? { ...r, ok: false, error } : r));
    }
    if (interactive) for (const message of unsent) new Notice(message);
    this.settingTab.update();
  }

  private noSecretMessage(collectionId: string): string {
    const accountId = this.settings.collections.find((c) => c.id === collectionId)?.accountId;
    return t("core.error.noSecret", this.settings.accounts.find((a) => a.id === accountId)?.name ?? accountId ?? collectionId);
  }

  /** Fire-and-forget fuer Kommandos/Timer: eine Ablehnung (Wurf VOR dem Try/Catch je Sammlung
   *  im SyncService, oder in `recordRun`/`settingTab.update()` selbst) darf nicht stumm im
   *  Nirwana landen — der Nutzer soll wenigstens eine Notice sehen. */
  private fireAndForget(p: Promise<unknown>, what: string): void {
    p.catch((e: unknown) => new Notice(t("notice.unexpected", what, describeError(e))));
  }

  private settingsHost(): SettingsHost {
    const host: SettingsHost = {
      settings: this.settings,
      saveSettings: () => this.saveSettings(),
      secrets: this.secrets,
      discover: (account) => this.discoverAccount(account),
      allowedHosts: (account) => this.deviceHosts.allowed(account),
      syncNow: (collectionId) => {
        if (collectionId) this.fireAndForget(this.service.runCollection(collectionId, { interactive: true }).then((r) => this.recordRun(new Date().toISOString(), [r], true)), t("notice.what.sync"));
        else this.fireAndForget(this.runAll({ interactive: true }), t("notice.what.sync"));
      },
      preview: () => this.fireAndForget(this.previewSync(), t("notice.what.preview")),
      decide: () => this.fireAndForget(this.openDecisions(), t("notice.what.decide")),
      status: (collectionId) => ({ lastRun: this.lastRunCache.get(collectionId), running: this.service.isRunning() }),
      rand: () => Math.random(),
      removeState: (source) => this.fireAndForget(this.deps.stateStore.remove(source), t("notice.what.removeState")),
      adopt: (collectionId) => this.fireAndForget(this.startAdoption(collectionId), t("notice.what.adopt")),
      rebuild: (collectionId) => this.fireAndForget(this.rebuildCollection(collectionId), t("notice.what.rebuild")),
      profileFromActiveNote: () => this.fireAndForget(this.startProfileFromNote(), t("notice.what.profileFromNote")),
    };
    // `settings` lebt im Plugin (Kommandos/Sync-Deps lesen es dort); der Tab schreibt ueber den
    // Host — beide Sichten zeigen auf dasselbe Objekt, ohne this-Alias im Host.
    Object.defineProperty(host, "settings", {
      get: () => this.settings,
      set: (v: PluginSettings) => {
        this.settings = v;
      },
    });
    return host;
  }

  async discoverAccount(account: Account): Promise<DiscoveryResult> {
    const password = this.secrets.get(account.secretId);
    if (password === null) throw new Error(t("notice.noSecret"));
    // Nur hier, beim Einrichten, darf ein neuer Server das Passwort bekommen und wird dabei gelernt.
    const hosts = new Set(this.deviceHosts.allowed(account));
    const transport = accountTransport({ ...account, hosts: [...hosts] }, password, { timeoutMs: this.settings.sync.requestTimeoutMs, learnHost: (h) => hosts.add(h) });
    const result = await discover(transport, account.baseUrl);
    // Scheduling-Discovery (RFC 6638) ist ein optionaler Zusatzschritt — scheitert sie (Server
    // ohne schedule-outbox/-inbox, Rechteproblem, Timeout), bleibt `scheduling` einfach
    // unveraendert statt die ganze Discovery scheitern zu lassen (settings-tab.ts wertet nur
    // `result` aus, `account.scheduling` wird HIER direkt in den Settings aktualisiert).
    let scheduling: Account["scheduling"];
    try {
      scheduling = await discoverScheduling(transport, result.principal);
    } catch {
      /* optional — Server ohne Scheduling-Unterstuetzung ist kein Fehler */
    }
    // Auch Adressen, die die Erkennung nur nennt (Sammlungen), braucht der Abgleich — aber keine im Klartext an fremde Rechner.
    for (const h of addressHosts({}, [{ href: account.baseUrl }])) hosts.add(h);
    for (const h of addressHosts({ ...result, ...(scheduling ? { scheduling } : {}) }, result.collections, isHttpsOrLoopbackUrl)) hosts.add(h);
    // Wurde die Adresse inzwischen geändert, gehört das Ergebnis zum alten Server und wird nicht gespeichert.
    if (this.settings.accounts.find((a) => a.id === account.id)?.baseUrl !== account.baseUrl) return result;
    this.deviceHosts.learned(account, [...hosts]);
    this.settings = { ...this.settings, accounts: this.settings.accounts.map((a) => (a.id === account.id ? { ...a, hosts: [...hosts], ...(scheduling ? { scheduling } : {}) } : a)) };
    await this.saveSettings();
    return result;
  }

  // ── Kommandos ────────────────────────────────────────────────────────────
  private registerCommands(): void {
    this.plugin.addCommand({ id: "sync-all", name: t("cmd.syncAll"), callback: () => this.fireAndForget(this.runAll({ interactive: true }), t("notice.what.sync")) });
    this.plugin.addCommand({ id: "sync-preview", name: t("cmd.syncPreview"), callback: () => this.fireAndForget(this.previewSync(), t("notice.what.preview")) });
    this.plugin.addCommand({ id: "sync-collection", name: t("cmd.syncCollection"), callback: () => this.openCollectionSuggester() });
    this.plugin.addCommand({ id: "rebuild-collection", name: t("cmd.rebuildCollection"), callback: () => this.openRebuildSuggester() });
    this.plugin.addCommand({ id: "adopt-collection", name: t("cmd.adoptCollection"), callback: () => this.openAdoptSuggester() });
    this.plugin.addCommand({ id: "profile-from-note", name: t("cmd.profileFromNote"), callback: () => this.fireAndForget(this.startProfileFromNote(), t("notice.what.profileFromNote")) });
    // IDs bewusst OHNE das Wort „command" (obsidianmd/commands/no-command-in-command-id, Teil
    // des Store-Scanners) — der Task-Auftrag nennt die Kommandos „command-run" etc., das ist
    // hier der GESPRAECHSNAME, nicht die addCommand-ID.
    this.plugin.addCommand({ id: "run-on-note", name: t("cmd.run"), callback: () => this.commandFlow.runOnActiveNote() });
    this.plugin.addCommand({ id: "new-event", name: t("cmd.newEvent"), callback: () => this.commandFlow.newEvent() });
    this.plugin.addCommand({ id: "new-contact", name: t("cmd.newContact"), callback: () => this.commandFlow.newContact() });
    this.plugin.addCommand({ id: "undo-last-change", name: t("cmd.undo"), callback: () => this.commandFlow.undoLast() });
    this.plugin.addCommand({ id: "decide-hand-values", name: t("cmd.decide"), callback: () => this.fireAndForget(this.openDecisions(), t("notice.what.decide")) });
    this.plugin.addCommand({ id: "push-hand-edits", name: t("cmd.pushHandEdits"), callback: () => this.commandFlow.pushHandEdits() });
    this.plugin.addCommand({
      id: "todo-sync",
      name: t("todoSync.title"),
      // `checkCallback`, weil das Kommando ohne aktivierte Aufgaben-Sammlung nichts tun
      // KANN — gemessen an der Sammlung, nicht am blossen Vorhandensein eines Profils:
      // ein angelegtes, aber nirgends zugewiesenes Profil ergaebe ein Kommando, das sich
      // mit "nichts zu senden" meldet, obwohl gar nichts eingerichtet ist.
      checkCallback: (checking: boolean) => {
        const moeglich = this.settings.collections.some((c) => c.enabled && effectiveProfile(this.settings, c)?.kind === "todo");
        if (moeglich && !checking) this.commandFlow.runTodoSync();
        return moeglich;
      },
    });
  }

  async runAll(opts?: { interactive?: boolean }): Promise<void> {
    const result = await this.service.runAll(opts?.interactive ? { interactive: true } : undefined);
    this.recordRun(result.finishedAt, result.collections, opts?.interactive === true);
  }

  // ── Offene Entscheidungen ────────────────────────────────────────────────
  /** Ein Lauf im Hintergrund meldet nur; das Fenster öffnet der Nutzer. Eine neue Meldung löst die alte derselben Art ab. */
  private announceDecisions(kind: "asked" | "undecided", text: string): void {
    if (this.unloaded) return;
    this.decisionNotices.get(kind)?.hide();
    this.decisionNotices.set(kind, actionNotice(text, [{ label: t("notice.decisions.open"), run: () => this.fireAndForget(this.openDecisions(), t("notice.what.decide")) }], { duration: DECISION_NOTICE_MS }));
  }

  async openDecisions(): Promise<void> {
    const open = await listHandDecisions(this.deps);
    if (this.unloaded) return;
    this.decisionModal?.close();
    if (open.length === 0) {
      new Notice(t("decide.none"));
      return;
    }
    // Pseudonymisierende Sammlung: der Serverwert trägt Platzhalter; gezeigt wird der Klartext, soweit der Rückweg ihn hergibt.
    const reveal = (source: string, text: string): string => {
      const r = revealText(this.deps, this.settings.collections.find((c) => sourceOf(c) === source), text);
      return r.ok ? r.text : text;
    };
    this.decisionModal = new DecisionModal(this.app, open, { apply: (d) => applyHandDecisions(this.deps, d), reveal });
    this.decisionModal.open();
  }

  private async previewSync(): Promise<void> {
    const result = await this.service.runAll({ dryRun: true });
    openPreview(
      this.app,
      result,
      () => this.fireAndForget(this.runAll({ interactive: true }), t("notice.what.sync")),
      (id) => this.settings.collections.find((c) => c.id === id)?.displayName ?? id,
    );
  }

  private openCollectionSuggester(): void {
    const enabled = this.settings.collections.filter((c) => c.enabled);
    if (enabled.length === 0) {
      new Notice(t("notice.noEnabledCollections"));
      return;
    }
    void this.pickCollection(enabled, t("cmd.syncCollection.placeholder")).then((c) => {
      if (c) this.fireAndForget(this.service.runCollection(c.id, { interactive: true }).then((r) => this.recordRun(new Date().toISOString(), [r], true)), t("notice.what.sync"));
    });
  }

  /** Eine der AKTIVIERTEN Sammlungen waehlen (Einzel-Sync, Verknuepfen). */
  private pickCollection(collections: CollectionConfig[], placeholder: string): Promise<CollectionConfig | null> {
    return pickItem(this.app, { items: collections, itemText: (c) => c.displayName, placeholder });
  }

  // ── Adoption ─────────────────────────────────────────────────────────────
  private openRebuildSuggester(): void {
    const enabled = this.settings.collections.filter((c) => c.enabled);
    if (enabled.length === 0) {
      new Notice(t("notice.noEnabledCollections"));
      return;
    }
    void this.pickCollection(enabled, t("cmd.rebuildCollection.placeholder")).then((c) => {
      if (c) this.fireAndForget(this.rebuildCollection(c.id), t("notice.what.rebuild"));
    });
  }

  /** Baut eine Sammlung vollständig neu aus dem Server auf (Probelauf mit Vorschau, dann nach Bestätigung der Lauf): der Weg, einen Bestand auf den Schalter „Pseudonymisieren“ nachzuziehen oder zurückzunehmen. */
  async rebuildCollection(collectionId: string): Promise<void> {
    const startedAt = new Date().toISOString();
    const dry = await this.service.runCollection(collectionId, { dryRun: true, rebuild: true });
    openPreview(
      this.app,
      { startedAt, finishedAt: new Date().toISOString(), collections: [dry] },
      () => this.fireAndForget(this.service.runCollection(collectionId, { interactive: true, rebuild: true }).then((r) => this.recordRun(new Date().toISOString(), [r], true)), t("notice.what.rebuild")),
      (id) => this.settings.collections.find((c) => c.id === id)?.displayName ?? id,
    );
  }

  private openAdoptSuggester(): void {
    const enabled = this.settings.collections.filter((c) => c.enabled);
    if (enabled.length === 0) {
      new Notice(t("notice.noEnabledCollections"));
      return;
    }
    void this.pickCollection(enabled, t("cmd.adoptCollection.placeholder")).then((c) => {
      if (c) this.fireAndForget(this.startAdoption(c.id), t("notice.what.adopt"));
    });
  }

  async startAdoption(collectionId: string): Promise<void> {
    const { items, profile, source, skipped } = await loadServerItems(this.deps, this.settings, collectionId);
    const notes = await this.loadCandidateNotes(profile);
    // Pseudonymisierende Sammlung: die Notizen tragen Platzhalter, verglichen wird gegen ihren Klartext (soweit der Rückweg ihn hergibt).
    const col = this.settings.collections.find((c) => c.id === collectionId);
    const { suggestions, unmatchedItems, unmatchedNotes } = matchItemsRevealed(items, notes, { profile }, (text) => { const r = revealText(this.deps, col, text); return r.ok ? r.text : text; });
    const typeExcludedCount = countTypeExcluded(notes, profile);
    const { pastDays, futureDays } = this.settings.sync;
    const unmatchedInWindow = countInSyncWindow(unmatchedItems, profile, windowFor(new Date(), pastDays, futureDays));
    new AdoptionModal(
      this.app,
      { suggestions, unmatchedItems, unmatchedNotes, profile, skipped, typeExcludedCount, unmatchedInWindow, syncWindow: { pastDays, futureDays } },
      (decisions) => this.confirmAdoption(decisions, profile, source, items),
    ).open();
  }

  /** Kandidaten-Notizen fuer die Adoption: per Frontmatter (aus dem `metadataCache`, ohne
   *  Datei-Zugriff) auf `candidateNotes()` vorfiltern. `CandidateNote.body` wird vom Matcher
   *  nicht ausgewertet — deshalb bleibt er leer, statt fuer jede Kandidatin extra `cachedRead`
   *  zu bezahlen. */
  private async loadCandidateNotes(profile: MappingProfile): Promise<CandidateNote[]> {
    const files = this.app.vault.getMarkdownFiles();
    const draft: CandidateNote[] = files.map((f) => ({
      path: f.path,
      basename: f.basename,
      frontmatter: noteFields(this.app, f) ?? {},
      body: "",
    }));
    return candidateNotes(draft, profile);
  }

  /** Pseudonymisierende Sammlung: der Zustand legt den Rohtext einer verknüpften Notiz nur in der ersetzten Form ab (Welle 48). Ein Objekt, das wartet oder scheitert, bleibt aus dem Zustand heraus
   *  (fail closed): die Notiz ist verknüpft, der nächste Abgleich holt das Objekt und schreibt es geschützt. Aus: die Objekte bleiben, wie sie sind. */
  private async shieldAdoptedItems(source: string, profile: MappingProfile, items: ServerItem[]): Promise<ServerItem[]> {
    const col = this.settings.collections.find((c) => sourceOf(c) === source);
    const mode = col?.pseudonymize ?? "off";
    if (mode === "off" || profile.kind === "todo") return items;
    const port = this.deps.protectPort?.(mode);
    const out: ServerItem[] = [];
    for (const it of items) {
      const hp = hrefPath(it.href);
      const prot = await protectDelta({ kind: profile.kind, mode, port, delta: { changed: [{ href: it.href, etag: it.etag, data: it.raw }], deleted: [], outOfWindow: [], snapshot: { etags: {} }, strategy: "etag-diff", unchanged: false }, prevEtags: {}, interactive: true });
      const raw = prot.protectRaw.get(hp);
      if (prot.delta.changed.length === 1) out.push(raw !== undefined ? { ...it, raw } : it); // `plain` („Wenn verfügbar“ ohne Plugin): bleibt Klartext wie gemeldet
    }
    return out;
  }

  /** Verknuepft sequentiell (nicht parallel) — ein Fehlschlag beim Schreiben bei
   *  Notiz N darf die uebrigen Notizen nicht verhindern, und `stateAfterAdoption` bekommt
   *  danach IMMER nur die tatsaechlich erfolgreichen Links, sonst behauptet der State-Eintrag
   *  eine Verknuepfung, die im Frontmatter gar nicht steht. */
  private async confirmAdoption(decisions: AdoptDecision[], profile: MappingProfile, source: string, items: ServerItem[]): Promise<void> {
    const { links, createUids, skippedUids } = planAdoption(decisions, profile, source);
    const succeeded: LinkPlan[] = [];
    const failed: { path: string; message: string }[] = [];
    for (const link of links) {
      try {
        const file = this.app.vault.getFileByPath(link.path);
        if (!file) throw new Error(`Notiz nicht gefunden: ${link.path}`);
        await writeFields(this.app, file, profile, (fm) => {
          Object.assign(fm, link.set);
        });
        succeeded.push(link);
      } catch (e) {
        failed.push({ path: link.path, message: describeError(e) });
      }
    }
    // load/save separat abgesichert: ein State-Store-Fehler (z. B. kaputtes JSON, Disk voll)
    // darf die bereits geschriebenen Frontmatter-Links nicht verschweigen — die Notice-Zeilen
    // unten laufen in jedem Fall, und das Promise resolved statt zu werfen (sonst verschluckt
    // `void ...then()` im Modal den Fehler wieder, s. adoption-modal.ts).
    try {
      const state = await this.deps.stateStore.load(source);
      const newState = stateAfterAdoption(state, succeeded, await this.shieldAdoptedItems(source, profile, items), profile, this.deps.now());
      await this.deps.stateStore.save(newState);
    } catch (e) {
      new Notice(t("notice.unexpected", t("notice.what.adopt"), describeError(e)));
    }
    const summary = summarizeAdoption(succeeded, failed);
    new Notice(t("notice.adoptDone", summary.linkedCount, skippedUids.length, createUids.length));
    if (summary.failedCount > 0) new Notice(t("notice.adoptFailed", summary.failedCount, summary.failedPaths.join(", ")));
  }

  // ── Profil aus Notiz ─────────────────────────────────────────────────────
  private async startProfileFromNote(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice(t("notice.noActiveFile"));
      return;
    }
    const kinds: NoteProfileKind[] = ["contact", "event"];
    const kind = await pickItem(this.app, {
      items: kinds,
      itemText: (k) => (k === "contact" ? t("adopt.kind.contact") : k === "event" ? t("adopt.kind.event") : assertNever(k, "Profilsorten-Auswahl")),
      placeholder: t("cmd.profileFromNote.placeholder"),
    });
    if (kind) this.fireAndForget(this.createProfileFromNote(kind, file), t("notice.what.profileFromNote"));
  }

  async createProfileFromNote(kind: NoteProfileKind, file: TFile): Promise<void> {
    const frontmatter = noteFields(this.app, file) ?? {};
    const folder = file.parent && file.parent.path !== "/" ? file.parent.path : "";
    const name = t("adopt.profileFromNote.name", file.basename);
    const { profile, mapped, unmapped } = suggestProfileFromNote(kind, frontmatter, { folder, name, rand: Math.random });
    this.settings = { ...this.settings, profiles: [...this.settings.profiles, profile] };
    await this.saveSettings();
    new Notice(t("notice.profileCreated", Object.keys(mapped).length, unmapped.length));
    this.settingTab.update();
  }

  // ── Auslöser ─────────────────────────────────────────────────────────────
  /** `registerInterval` traegt den Timer in Obsidians eigene Aufraeum-Liste ein (Cleanup bei
   *  onunload); ein `window.clearInterval` VORHER (beim Re-Arm nach Settings-Aenderung) ist
   *  unschaedlich doppelt, weil ein ungueltiges Handle keinen Effekt hat. */
  private rearmInterval(): void {
    const minutes = Platform.isMobile ? this.settings.sync.mobileIntervalMinutes : this.settings.sync.intervalMinutes;
    if (minutes === this.armedMinutes) return; // unveraendert — kein Grund, den laufenden Timer zu kappen
    if (this.intervalHandle !== undefined) {
      window.clearInterval(this.intervalHandle);
      this.intervalHandle = undefined;
    }
    this.armedMinutes = minutes;
    if (minutes <= 0) return;
    this.intervalHandle = this.plugin.registerInterval(
      window.setInterval(() => {
        if (this.service.isRunning()) return;
        this.fireAndForget(this.runAll(), t("notice.what.sync"));
      }, minutes * 60000),
    );
  }

  private scheduleStartupSync(): void {
    this.app.workspace.onLayoutReady(() => {
      if (!shouldSyncOnStartup(this.settings, Platform.isMobile)) return;
      const id = window.setTimeout(() => this.fireAndForget(this.runAll(), t("notice.what.sync")), this.settings.sync.startupDelaySeconds * 1000);
      this.plugin.register(() => window.clearTimeout(id));
    });
  }
}
