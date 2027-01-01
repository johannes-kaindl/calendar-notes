// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/obsidian/command-flow.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { Notice, TFile, type App } from "obsidian";
import { commandsFor, findCommand } from "../core/commands/registry";
import { targetFromFrontmatter } from "../core/commands/target";
import type { CommandContext, CommandDescriptor, CommandPlan, CommandTarget } from "../core/commands/types";
import { planPushHandEdits } from "../core/commands/push-hand-edits";
import { hrefPath, resolveHref } from "../core/dav/url";
import { listEtags } from "../core/dav/sync";
import type { HandValueMode } from "../core/mirror/hand-value";
import { effectiveProfile, sourceOf, type Account, type CollectionConfig, type PluginSettings } from "../core/settings";
import type { ObjectState } from "../core/state/collection-state";
import { executeCommandPlan, executeCommandPlans, releaseInvite, resyncObject, revealText, type ExecuteResult } from "../core/sync/execute";
import { baseCollectionOf } from "../core/sync/service";
import { classifyTodos, type ClassifiedTodo, type TodoNoteState } from "../core/sync/todo-collect";
import { nichtUebertragbareKeys, planTodoCreate } from "../core/commands/todo-commands";
import type { SyncDeps } from "../core/sync/types";
import { describeExecuteError } from "./execute-i18n";
import { t } from "../strings";
import { inProfileFolder } from "../core/mirror/folder";
import { buildCommandContext } from "./command-context";
import { tr, trPlan, trTitle } from "./command-i18n";
import { commandFormOptions, formEntry } from "./command-modal";
import { pickSchemaForm } from "../../../kit-obsidian/schema-form-modal";
import type { InviteRouter } from "./invite";
import { pickItem } from "../../../kit-obsidian/pick-note";
import { openPlanPreview, planPreviewOptions } from "./plan-preview";
import { TodoSyncModal, type TodoSyncAuswahl } from "./todo-sync-modal";
import { describeError } from "./error-i18n";
import { noteFields } from "./vault-notes";
import { unquietValue } from "../../../kit/quiet-marks";

interface ResolvedTarget {
  ctx: CommandContext;
  file: TFile;
  account: Account;
  collection: CollectionConfig;
  obj: ObjectState;
  rid: string;
}

/**
 * Orchestriert die Kommando-Kommandos (`command-run`, `command-new-event`,
 * `command-new-contact`, `command-undo`, `command-push-hand-edits`) — main.ts registriert nur
 * noch `addCommand`, die eigentliche Kette (Ziel erkennen → Formular → Vorschau → ausfuehren
 * → Einladung ausliefern) lebt hier, damit main.ts nicht weiter waechst.
 */
/**
 * Auswahl → Arbeitsliste. Bewusst pur und exportiert, damit die Zuordnung ohne DOM testbar
 * ist: sie traegt die Regel, dass "Server gewinnt" KEIN DAV-Schreibvorgang ist, sondern ein
 * `resyncObject` — der einzige Weg, auf dem dieses Kommando Vault-Inhalt ueberschreibt.
 *
 * Beide Bauer duerfen `null` liefern (keine Rohdaten, kein Kontext, oder schlicht nichts zu
 * aendern, weil die bewahrende Rueckabbildung keinen Wechsel sieht). Das ist kein Fehler und
 * faellt hier still weg.
 */
export function planlisteAus(
  auswahl: TodoSyncAuswahl[],
  bauHandEdit: (a: TodoSyncAuswahl) => CommandPlan | null,
  bauCreate: (a: TodoSyncAuswahl) => CommandPlan | null,
): { plaene: CommandPlan[]; resync: { collectionId: string; href: string }[] } {
  const plaene: CommandPlan[] = [];
  const resync: { collectionId: string; href: string }[] = [];
  for (const a of auswahl) {
    if (a.entscheidung === "server") {
      const { collectionId, href } = a.note.note;
      // Ohne beides gibt es nichts nachzuholen — eine nie gespiegelte Notiz hat keinen
      // Serverstand, den der Server gewinnen koennte.
      if (collectionId && href) resync.push({ collectionId, href });
      continue;
    }
    const plan = a.note.group === "new" ? bauCreate(a) : bauHandEdit(a);
    if (plan) plaene.push(plan);
  }
  return { plaene, resync };
}

export class CommandFlow {
  constructor(
    private readonly app: App,
    private readonly deps: SyncDeps,
    private readonly inviteRouter: InviteRouter,
  ) {}

  private fireAndForget(p: Promise<unknown>, what: string): void {
    p.catch((e: unknown) => new Notice(t("notice.unexpected", what, describeError(e))));
  }

  // ── command-run ──────────────────────────────────────────────────────────
  runOnActiveNote(): void {
    this.fireAndForget(this.startRun(), t("op.command"));
  }

  private async startRun(): Promise<void> {
    const file = this.activeFileOrNotice();
    if (!file) return;
    const resolved = await this.resolveTarget(file);
    if (!resolved) return;
    const applicable = commandsFor(resolved.ctx);
    if (applicable.length === 0) {
      new Notice(t("notice.noApplicableCommands"));
      return;
    }
    const descriptor = await pickItem(this.app, {
      items: applicable,
      itemText: (d) => { const { title, description } = tr(d); return `${title} — ${description}`; },
      placeholder: t("cmd.run.placeholder"),
    });
    if (descriptor) this.openForm(descriptor, resolved);
  }

  // ── command-new-event / command-new-contact ─────────────────────────────
  newEvent(): void {
    this.chooseCollectionForCreate("calendar", "event", t("cmd.newEvent.placeholder"));
  }

  newContact(): void {
    this.chooseCollectionForCreate("addressbook", "contact", t("cmd.newContact.placeholder"));
  }

  private chooseCollectionForCreate(kind: "calendar" | "addressbook", commandKind: "event" | "contact", placeholder: string): void {
    const settings = this.deps.settings();
    const enabled = settings.collections.filter((c) => c.enabled && c.kind === kind);
    if (enabled.length === 0) {
      new Notice(t("notice.noEnabledCollections"));
      return;
    }
    void pickItem(this.app, { items: enabled, itemText: (c) => c.displayName, placeholder }).then((col) => {
      if (col) this.fireAndForget(this.startCreate(col, commandKind), t("op.command"));
    });
  }

  private async startCreate(collection: CollectionConfig, kind: "event" | "contact"): Promise<void> {
    const settings = this.deps.settings();
    const profile = effectiveProfile(settings, collection);
    const account = settings.accounts.find((a) => a.id === collection.accountId);
    if (!profile || !account) {
      new Notice(t("notice.notCommandTarget"));
      return;
    }
    const target: CommandTarget = { kind, source: sourceOf(collection), new: true };
    const ctx: CommandContext = buildCommandContext({ app: this.app, deps: this.deps, settings, now: this.deps.now(), profile, collection, account, target });
    const descriptor = findCommand(kind === "event" ? "event.create" : "contact.create");
    if (!descriptor) {
      new Notice(t("notice.notCommandTarget"));
      return;
    }
    this.openFormOrDecide(descriptor, ctx, undefined);
  }

  // ── command-undo ─────────────────────────────────────────────────────────
  undoLast(): void {
    this.fireAndForget(this.runUndo(false), t("op.undo"));
  }

  /** Laeuft seit Fix-Runde 1 ueber die reguläre Registry statt direkt `planUndoLast()`
   *  aufzurufen — `undo.last` (`core/commands/undo.ts`) ist damit auf demselben Pfad wie
   *  jedes andere Kommando erreichbar (`findCommand`/`appliesTo`/`plan`), inklusive der
   *  Plugin-API (`api.plan("undo.last", …)`), s. GUI-Smoke P12. */
  private async runUndo(fresh: boolean): Promise<void> {
    const file = this.activeFileOrNotice();
    if (!file) return;
    const resolved = fresh ? await this.resolveTargetFresh(file) : await this.resolveTarget(file);
    if (!resolved) return;
    const descriptor = findCommand("undo.last");
    if (!descriptor || !descriptor.appliesTo(resolved.ctx)) {
      new Notice(t("notice.noHistory"));
      return;
    }
    let plan: CommandPlan;
    try {
      plan = descriptor.plan({}, resolved.ctx);
    } catch (e) {
      new Notice(t("notice.unexpected", t("op.undo"), describeError(e)));
      return;
    }
    await this.openPreview(plan, resolved, () => this.fireAndForget(this.runUndo(true), t("op.undo")));
  }

  // ── command-push-hand-edits ──────────────────────────────────────────────
  pushHandEdits(): void {
    this.fireAndForget(this.runPushHandEdits(false), t("op.pushHandEdits"));
  }

  private async runPushHandEdits(fresh: boolean): Promise<void> {
    const file = this.activeFileOrNotice();
    if (!file) return;
    // Wer seine Werte gerade sendet, will sie behalten: der frische Stand darf sie vorher in keiner Stellung ersetzen.
    const resolved = fresh ? await this.resolveTargetFresh(file, "ask") : await this.resolveTarget(file);
    if (!resolved) return;
    const frontmatter = noteFields(this.app, file) ?? {};
    const entry = resolved.obj.notes[resolved.rid];
    const { plan, skipped } = planPushHandEdits(resolved.ctx, frontmatter, entry?.written ?? {}, entry);
    const named = (why?: "undecided" | "allDay"): string => skipped.filter((s) => s.why === why).map((s) => s.key).join(", ");
    // Auch neben einem Plan wird genannt, was nicht mitgeht: es steht nur in der Notiz, und eine Änderung am Server ersetzt es.
    if (named("undecided")) new Notice(t("notice.handEditsUndecided", named("undecided"), t("cmd.decide")));
    if (named("allDay")) new Notice(t("notice.handEditsAllDay", named("allDay")));
    const onlyUnsupported = !plan && skipped.every((s) => s.why === undefined);
    if (named()) new Notice(t(onlyUnsupported ? "notice.handEditsSkipped" : "notice.handEditsPartly", named()));
    if (!plan) {
      if (skipped.length === 0) new Notice(t("notice.handEditsNone"));
      return;
    }
    await this.openPreview(plan, resolved, () => this.fireAndForget(this.runPushHandEdits(true), t("op.pushHandEdits")));
  }

  // ── command-todo-sync ────────────────────────────────────────────────────
  runTodoSync(): void {
    this.fireAndForget(this.startTodoSync(), t("op.command"));
  }

  /**
   * Der Einstiegspunkt des Sammel-Kommandos. Die Reihenfolge zaehlt: erst der Serverstand
   * (ein Request je SAMMLUNG, nicht je Notiz), dann klassifizieren, dann fragen, dann
   * schreiben — letzteres unter EINEM Busy-Guard (`executeCommandPlans`).
   */
  private async startTodoSync(): Promise<void> {
    const settings = this.deps.settings();
    const notes = await this.sammleTodoNotizen(settings);
    const klassifiziert = classifyTodos(notes, await this.holeServerEtags(settings, notes));
    if (klassifiziert.length === 0) {
      new Notice(t("todoSync.empty"));
      return;
    }
    new TodoSyncModal(
      this.app,
      klassifiziert,
      (auswahl) => this.fireAndForget(this.sendeAuswahl(auswahl), t("op.command")),
      (c) => this.nichtUebertragbarFuer(c, settings),
    ).open();
  }

  /** Welche geaenderten Felder dieser Zeile gehen NICHT mit (Spec §4)? Braucht das Profil,
   *  deshalb hier und nicht im Modal. */
  private nichtUebertragbarFuer(c: ClassifiedTodo, settings: PluginSettings): string[] {
    const col = settings.collections.find((x) => x.id === c.note.collectionId);
    const profile = col ? effectiveProfile(settings, col) : undefined;
    return profile ? nichtUebertragbareKeys(profile, c.changedKeys) : [];
  }

  private async sendeAuswahl(auswahl: TodoSyncAuswahl[]): Promise<void> {
    const settings = this.deps.settings();
    // Die Plaene werden VORHER gebaut, weil `bauTodoHandEdit` Rohdaten nachlaedt und damit
    // asynchron ist — `planlisteAus` bleibt bewusst synchron und pur, sonst waere die
    // Zuordnungsregel (insbesondere "Server gewinnt" → kein Plan) nicht ohne DOM testbar.
    const vorbereitet = new Map<string, CommandPlan | null>();
    let veraltet = 0;
    for (const a of auswahl) {
      if (a.entscheidung !== "vault") continue;
      const plan = a.note.group === "new" ? this.bauTodoCreate(a, settings) : await this.bauTodoHandEdit(a, settings);
      if (plan === "stale") veraltet++;
      vorbereitet.set(a.note.note.path, plan === "stale" ? null : plan);
    }
    const nachschlagen = (a: TodoSyncAuswahl): CommandPlan | null => vorbereitet.get(a.note.note.path) ?? null;
    const { plaene, resync } = planlisteAus(auswahl, nachschlagen, nachschlagen);

    const ergebnisse = await executeCommandPlans(this.deps, settings, plaene);
    const nachgezogen = await this.holeServerstand(settings, resync);
    const ok = ergebnisse.filter((e) => e.result.ok).length;
    const konflikte = ergebnisse.filter((e) => !e.result.ok && e.result.conflict).length;
    if (ergebnisse.length > 0) new Notice(t("todoSync.result", ok, ergebnisse.length - ok));
    if (konflikte > 0) new Notice(t("todoSync.resultConflict", konflikte));
    if (veraltet > 0) new Notice(t("todoSync.resultStale", veraltet));
    if (nachgezogen > 0) new Notice(t("todoSync.resultResync", nachgezogen));
    if (nachgezogen < resync.length) new Notice(t("todoSync.resultResyncFailed", resync.length - nachgezogen));
  }

  /**
   * "Server gewinnt" ausfuehren: den Serverstand in die Notiz holen.
   *
   * Unter dem Busy-Guard, weil `resyncObject` gegen den Collection-State SCHREIBT — dieselbe
   * Luecke, die M4/Review-Runde 3 in `resolveTargetFresh` geschlossen hat. Ohne ihn liefe das
   * hier parallel zu einem `SyncService.runAll()` gegen denselben State.
   */
  private async holeServerstand(settings: PluginSettings, resync: { collectionId: string; href: string }[]): Promise<number> {
    if (resync.length === 0) return 0;
    if (!this.deps.busy.tryAcquire()) {
      new Notice(describeExecuteError("busy"));
      return 0;
    }
    let ok = 0;
    try {
      for (const r of resync) {
        const col = settings.collections.find((c) => c.id === r.collectionId);
        try {
          // Der Stand kennt nur den Pfad, die Abfrage braucht die ganze Adresse.
          const res = await resyncObject(this.deps, settings, r.collectionId, col ? resolveHref(col.href, r.href) : r.href, { handValues: "server" });
          if (!res.error) ok += 1;
        } catch {
          // Ein werfender Resync (Transportfehler) darf den Lauf nicht abbrechen: die PUTs
          // sind zu diesem Zeitpunkt schon geschrieben, und ihre Ergebnis-Meldung steht noch
          // aus. Sie zu verschlucken waere schlimmer als ein nicht nachgezogener Serverstand.
        }
      }
    } finally {
      this.deps.busy.release();
    }
    return ok;
  }

  /**
   * Alle Aufgaben-Notizen mit ihrem zuletzt geschriebenen Stand.
   *
   * Zwei Quellen, und beide werden gebraucht: der Collection-State kennt die **gespiegelten**
   * Aufgaben (uid/href/etag/written), der Profilordner zusaetzlich die **neuen**, die es dort
   * noch nicht gibt. Ohne die zweite Quelle fehlte die Gruppe „neu" komplett.
   *
   * Die beiden Schleifen laufen NACHEINANDER ueber alle Sammlungen, nicht ineinander: sonst
   * haelt die Ordner-Schleife eine gespiegelte Notiz fuer neu, weil ihre Sammlung erst spaeter
   * an der Reihe ist — und legt sie bei zwei Aufgaben-Sammlungen zweimal an.
   */
  private async sammleTodoNotizen(settings: PluginSettings): Promise<TodoNoteState[]> {
    const out: TodoNoteState[] = [];
    const gesehen = new Set<string>();
    const cols = settings.collections.filter((c) => c.enabled && effectiveProfile(settings, c)?.kind === "todo");

    for (const col of cols) {
      const state = await this.deps.stateStore.load(sourceOf(col));
      // Der State-Schluessel IST der href-Pfad — genau der Vertrag, auf den `classifyTodos`
      // seine ETag-Karte stuetzt. Deshalb `entries`, nicht `values`.
      for (const [hp, obj] of Object.entries(state.objects)) {
        for (const note of Object.values(obj.notes)) {
          if (!this.app.vault.getFileByPath(note.path)) continue;
          gesehen.add(note.path);
          out.push({
            path: note.path,
            frontmatter: this.frontmatterVon(note.path),
            prevWritten: note.written ?? {},
            uid: obj.uid,
            href: hrefPath(resolveHref(col.href, hp)),
            etag: obj.etag,
            collectionId: col.id,
            ...(note.open ? { open: note.open } : {}),
            ...(note.unsure ? { unsure: note.unsure } : {}),
          });
        }
      }
    }

    for (const col of cols) {
      const profile = effectiveProfile(settings, col);
      if (!profile) continue;
      for (const file of this.app.vault.getMarkdownFiles()) {
        if (gesehen.has(file.path)) continue;
        const frontmatter = noteFields(this.app, file) ?? {};
        if (!inProfileFolder(profile, file.path, frontmatter["type"])) continue;
        if (frontmatter[profile.uidField]) continue; // traegt eine dav_uid → gehoert dem State
        gesehen.add(file.path); // zwei Sammlungen duerfen sich denselben Ordner teilen
        out.push({ path: file.path, frontmatter, prevWritten: {}, collectionId: col.id });
      }
    }
    return out;
  }

  private frontmatterVon(path: string): Record<string, unknown> {
    const file = this.app.vault.getFileByPath(path);
    return file ? (noteFields(this.app, file) ?? {}) : {};
  }

  /**
   * Der Serverstand als ETag-Karte — **ein** Request je Sammlung, nicht einer je Notiz.
   *
   * Das ist der Grund, warum die vollstaendige Konfliktanzeige bezahlbar ist (Spec §3): bei
   * zwanzig geaenderten Aufgaben in einer Sammlung kostet sie einen Request, nicht zwanzig.
   */
  private async holeServerEtags(settings: PluginSettings, notes: TodoNoteState[]): Promise<Map<string, string>> {
    const karte = new Map<string, string>();
    const ids = new Set(notes.map((n) => n.collectionId).filter((x): x is string => !!x));
    for (const id of ids) {
      const col = settings.collections.find((c) => c.id === id);
      const account = col ? settings.accounts.find((a) => a.id === col.accountId) : undefined;
      if (!col || !account) continue;
      const secret = this.deps.secrets.get(account.secretId);
      if (secret === null || secret === "") continue;
      try {
        const etags = await listEtags(this.deps.transportFor(account, secret), baseCollectionOf(col), {});
        for (const [href, etag] of Object.entries(etags)) karte.set(href, etag);
      } catch {
        // Eine unerreichbare Sammlung darf den ganzen Lauf nicht toeten: ihre Notizen landen
        // dann in "conflict" (kein ETag gefunden) und werden dem Nutzer vorgelegt, statt
        // stillschweigend ueberschrieben zu werden.
      }
    }
    return karte;
  }

  /** Der Kommando-Kontext einer Auswahlzeile — wie `resolveTarget`, nur ohne die aktive
   *  Datei, weil der Sammellauf ueber viele Notizen geht. */
  private ctxFuer(a: TodoSyncAuswahl, settings: PluginSettings, raw?: string, etag?: string): CommandContext | undefined {
    const n = a.note.note;
    const col = settings.collections.find((c) => c.id === n.collectionId);
    const account = col ? settings.accounts.find((x) => x.id === col.accountId) : undefined;
    const profile = col ? effectiveProfile(settings, col) : undefined;
    if (!col || !account || !profile) return undefined;
    const source = sourceOf(col);
    // `n.href` ist ein href-PFAD (Schluessel-Vertrag aus Task 4); der PUT braucht die volle URL.
    const target: CommandTarget =
      n.href && n.uid
        ? { kind: "todo", source, href: resolveHref(col.href, n.href), uid: n.uid }
        : { kind: "todo", source, new: true };
    return buildCommandContext({
      app: this.app, deps: this.deps, settings, now: this.deps.now(), profile, collection: col, account, target,
      ...(raw !== undefined ? { raw } : {}),
      ...(etag !== undefined ? { etag } : {}),
    });
  }

  /** „stale“: Seit das Fenster offen ist, kam ein neuer Serverstand, oder ein gezeigter Wert steht nicht mehr so in der Notiz. Gesendet würde, was die Person nicht mehr sieht, und es überschriebe den neueren Wert. */
  private async bauTodoHandEdit(a: TodoSyncAuswahl, settings: PluginSettings): Promise<CommandPlan | null | "stale"> {
    const n = a.note.note;
    if (!n.collectionId || !n.href) return null;
    const col = settings.collections.find((c) => c.id === n.collectionId);
    if (!col) return null;
    const obj = (await this.deps.stateStore.load(sourceOf(col))).objects[n.href];
    if (!obj) return null;
    const heute = this.frontmatterVon(n.path);
    if (obj.etag !== n.etag || a.note.changedKeys.some((k) => JSON.stringify(heute[k]) !== JSON.stringify(n.frontmatter[k]))) return "stale";
    const ctx = this.ctxFuer(a, settings, obj.raw, obj.etag);
    if (!ctx) return null;
    const { plan, skipped } = planPushHandEdits(ctx, n.frontmatter, n.prevWritten);
    if (skipped.length > 0) new Notice(t("notice.handEditsPartly", skipped.map((s) => s.key).join(", ")));
    return plan;
  }

  private bauTodoCreate(a: TodoSyncAuswahl, settings: PluginSettings): CommandPlan | null {
    const ctx = this.ctxFuer(a, settings);
    if (!ctx) return null;
    const plan = planTodoCreate(ctx, a.note.note.frontmatter, a.note.note.path);
    if (plan.keep) new Notice(t("notice.handEditsPartly", plan.keep.join(", ")));
    return plan;
  }

  // ── gemeinsame Bausteine ─────────────────────────────────────────────────
  private activeFileOrNotice(): TFile | undefined {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice(t("notice.noActiveFile"));
      return undefined;
    }
    return file;
  }

  /** Loest die aktive Notiz zu ihrem vollen Kommando-Kontext auf: Frontmatter → Ziel-Erkennung
   *  (`targetFromFrontmatter`) → Sammlung/Profil/Konto → passendes `ObjectState` im
   *  Collection-State (per `uid` + `notes[rid].path` als Gegenprobe) → `href` per
   *  `resolveHref(collection.href, hp)` rekonstruiert (der State kennt nur den URL-Pfad).
   *  Meldet passende Notices und liefert `undefined`, wenn irgendein Schritt scheitert. */
  private async resolveTarget(file: TFile): Promise<ResolvedTarget | undefined> {
    const settings = this.deps.settings();
    const frontmatter = noteFields(this.app, file) ?? {};
    const ft = targetFromFrontmatter(settings, frontmatter);
    if (!ft) {
      new Notice(t("notice.notCommandTarget"));
      return undefined;
    }
    const collection = settings.collections.find((c) => c.id === ft.collectionId);
    const profile = collection ? effectiveProfile(settings, collection) : undefined;
    const account = collection ? settings.accounts.find((a) => a.id === collection.accountId) : undefined;
    if (!collection || !profile || !account) {
      new Notice(t("notice.notCommandTarget"));
      return undefined;
    }
    const state = await this.deps.stateStore.load(ft.source);
    const rid = ft.recurrenceId ?? "";
    const entry = Object.entries(state.objects).find(([, o]) => unquietValue(o.uid) === ft.uid && o.notes[rid]?.path === file.path);
    if (!entry) {
      new Notice(t("notice.stateObjectMissing"));
      return undefined;
    }
    const [hp, obj] = entry;
    // Befehle wirken auf den Serien-Termin: aus der Notiz eines Vorkommens verschöbe eine geänderte Zeit die ganze Serie.
    if (obj.notes[rid]?.occurrence) {
      new Notice(t("notice.occurrenceNote"));
      return undefined;
    }
    const href = resolveHref(collection.href, hp);
    // Laufzeit unerreichbar (targetFromFrontmatter sortiert Todo-Profile aus), aber der Compiler
    // verlangt die Entscheidung. Kein Wurf: hier ist "kein Kommando-Ziel" die richtige,
    // bereits vorhandene Antwort an den Nutzer.
    if (profile.kind === "todo") {
      new Notice(t("notice.notCommandTarget"));
      return undefined;
    }
    const target: CommandTarget = { kind: profile.kind, source: ft.source, href, uid: obj.uid };
    const ctx: CommandContext = buildCommandContext({
      app: this.app, deps: this.deps, settings, now: this.deps.now(), profile, collection, account, target,
      raw: obj.raw, etag: obj.etag, history: obj.history,
    });
    return { ctx, file, account, collection, obj, rid };
  }

  /** Wie `resolveTarget`, zieht aber VORHER einmal gezielt den Server-Stand des Objekts nach
   *  (`resyncObject`) — genutzt fuer den „Mit frischem Stand erneut"-Pfad nach einem
   *  If-Match-Konflikt, damit der zweite Versuch nicht mit demselben veralteten Etag
   *  scheitert. Ein normaler Aufruf (`fresh: false` in `runUndo`/`runPushHandEdits`) spart
   *  sich diesen Request. */
  /** M4 (Review-Runde 3): laeuft jetzt unter `deps.busy` — vorher konnte ein `resyncObject()`
   *  hier PARALLEL zu einem laufenden `SyncService.runAll()` GEGEN denselben Collection-State
   *  schreiben (der Busy-Guard ist bidirektional zwischen SyncService/`executeCommandPlan`
   *  geteilt, s. `vendor/code-kit/busy-guard.ts` — dieser Aufruf hier war die eine Luecke). Busy → Notice
   *  statt eines racenden Resyncs. */
  private async resolveTargetFresh(file: TFile, handValues?: HandValueMode): Promise<ResolvedTarget | undefined> {
    const first = await this.resolveTarget(file);
    if (!first) return undefined;
    const href = "href" in first.ctx.target ? first.ctx.target.href : undefined;
    if (!href) return first; // sollte durch resolveTarget() ausgeschlossen sein (baut immer ein href-Target)
    if (!this.deps.busy.tryAcquire()) {
      new Notice(describeExecuteError("busy"));
      return undefined;
    }
    try {
      await resyncObject(this.deps, this.deps.settings(), first.collection.id, href, handValues ? { handValues } : {});
    } catch (e) {
      new Notice(t("notice.unexpected", t("op.command"), describeError(e)));
      return undefined;
    } finally {
      this.deps.busy.release();
    }
    return this.resolveTarget(file);
  }

  private openForm(descriptor: CommandDescriptor, resolved: ResolvedTarget): void {
    this.openFormOrDecide(descriptor, resolved.ctx, resolved.file);
  }

  /** Formular oeffnen, ausser es gibt nichts zu fragen (Eingabe steht fest) oder nichts zu waehlen (Auswahl ohne Option); s. `formEntry`. */
  private openFormOrDecide(descriptor: CommandDescriptor, ctx: CommandContext, file: TFile | undefined): void {
    const entry = formEntry(descriptor.schema);
    if (entry.kind === "no-choices") {
      new Notice(t("notice.noChoices", entry.field));
      return;
    }
    if (entry.kind === "decided") {
      this.applyPlan(descriptor, entry.input, ctx, file);
      return;
    }
    this.fireAndForget(
      pickSchemaForm(this.app, commandFormOptions(this.app, descriptor, ctx)).then((input) => { if (input) this.applyPlan(descriptor, input, ctx, file); }),
      t("op.command"),
    );
  }

  private applyPlan(descriptor: CommandDescriptor, input: Record<string, unknown>, ctx: CommandContext, file: TFile | undefined): void {
    let plan: CommandPlan;
    try {
      plan = descriptor.plan(input, ctx);
    } catch (e) {
      new Notice(t("notice.unexpected", trTitle(descriptor), describeError(e)));
      return;
    }
    const onRetry = file ? () => this.fireAndForget(this.retryForm(descriptor, file), t("op.command")) : undefined;
    this.fireAndForget(this.openPreview(plan, { ctx, file, account: ctx.account }, onRetry), t("op.command"));
  }

  private async retryForm(descriptor: CommandDescriptor, file: TFile): Promise<void> {
    const resolved = await this.resolveTargetFresh(file);
    if (!resolved) return;
    this.openForm(descriptor, resolved);
  }

  private async routeHintFor(account: Account, plan: CommandPlan): Promise<string> {
    const { route, transport } = await this.inviteRouter.route(account, plan);
    if (route === "server") return t("plan.invite.server");
    // M3 (Review-Runde 3): den TATSAECHLICH von route() gewaehlten Transport anzeigen, nicht
    // pauschal transports()[0] — bei mehreren registrierten Transporten kann das ein anderer
    // sein (der erste ohne Identitaeten waere gar nicht waehlbar gewesen).
    if (route === "transport") return t("plan.invite.transport", transport?.label ?? "");
    return t("plan.invite.ics");
  }

  private async openPreview(plan: CommandPlan, resolved: { ctx: CommandContext; file?: TFile; account: Account }, onRetry?: () => void): Promise<void> {
    const hint = plan.invite ? await this.routeHintFor(resolved.account, plan) : undefined;
    const onExecute = async (): Promise<ExecuteResult> => {
      const settings = this.deps.settings();
      const result = await executeCommandPlan(this.deps, settings, plan);
      if (result.ok) {
        // I1a (Review-Runde 3): ein erfolgreicher Server-Schreibvorgang OHNE erfolgreichen
        // Resync (`resynced: false`) ist KEIN reiner Erfolg — die lokale Notiz spiegelt den
        // neuen Server-Stand (noch) nicht. Eine stille "Erledigt"-Notice waere irrefuehrend.
        if (!result.resynced) new Notice(t("notice.commandDoneNoResync", result.resyncError === "pseudonymizer-waiting" ? describeExecuteError(result.resyncError) : result.resyncError ?? ""));
        else new Notice(t("notice.commandDone", trPlan(plan)));
        if (plan.invite) {
          // Die Einladung geht hinaus: Platzhalter aus dem Pseudonymisieren werden vorher zurückgesetzt, sonst steht „Person_…“ in der Mail. Bleibt einer unauflösbar, geht nichts raus.
          const col = settings.collections.find((c) => sourceOf(c) === plan.target.source);
          const released = releaseInvite(this.deps, col, plan);
          if (!released) new Notice(t("execute.error.placeholder-unresolved"));
          else {
            this.fireAndForget(
              this.inviteRouter.deliver(resolved.account, released, { now: this.deps.now(), ...(resolved.file ? { notePath: resolved.file.path } : {}), ...(col?.pseudonymize !== undefined && col.pseudonymize !== "off" ? { noVaultFile: true } : {}) }),
              t("op.invite"),
            );
          }
        }
      }
      return result;
    };
    // Vorschau und Diff zeigen bei einer pseudonymisierenden Sammlung den Klartext, soweit der Rückweg ihn hergibt (sonst bleiben die Platzhalter stehen).
    const col = this.deps.settings().collections.find((c) => sourceOf(c) === plan.target.source);
    const reveal = (text: string): string => { const r = revealText(this.deps, col, text); return r.ok ? r.text : text; };
    const outcome = await openPlanPreview(this.app, planPreviewOptions(plan, { execute: onExecute, canRetry: onRetry !== undefined, ...(hint ? { hint } : {}) }), reveal);
    if (outcome === "retry") onRetry?.();
  }
}
