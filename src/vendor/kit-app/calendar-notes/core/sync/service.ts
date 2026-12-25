// vendored from obsidian-kit@0.169.0, src/apps/calendar-notes/core/sync/service.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { DavCollection, Transport } from "../dav/types";
import { refreshCollection } from "../dav/refresh";
import { syncCollection, type SyncDelta } from "../dav/sync";
import type { NotePlan } from "../mirror/plan";
import { keepCollectionMark, keepFailed } from "./keep-failed";
import { hrefPath, resolveHref } from "../dav/url";
import { applyDelta, surelyInWindow } from "../mirror/apply";
import { healBytes, settleMissing } from "./missing";
import { expandKeyOf, filterDelta, filterKeyOf, reexpandSnapshot, refilterSnapshot } from "./filter";
import { protectDelta, protectStored } from "../transform/protect-delta";
import { healDataLines } from "../transform/heal-data-lines";
import { revealText } from "./execute";
import { windowFor, toDavTimeRange, type Window } from "../mirror/window";
import { effectiveProfile, collectionSupports, sourceOf, type CollectionConfig, type PluginSettings } from "../settings";
import { countEventComposition } from "../state/composition";
import { removeObject, withRun, type CollectionState, type RunInfo } from "../state/collection-state";
import type { CollectionRunResult, RunResult, SyncDeps } from "./types";
import { errorMessage } from "../../../../code-kit/error-message";

function zeroCounts(): RunInfo["counts"] {
  return { created: 0, updated: 0, skipped: 0, archived: 0, deleted: 0, errors: 0 };
}

function errorStringOf(applyErrors: { href: string; message: string }[], execErrors: { path: string; message: string }[]): string | undefined {
  const parts = [...applyErrors.map((e) => `${e.href}: ${e.message}`), ...execErrors.map((e) => `${e.path}: ${e.message}`)];
  return parts.length ? parts.join("; ") : undefined;
}

function skipped(collectionId: string, dryRun: boolean, reason: NonNullable<CollectionRunResult["skippedReason"]>): CollectionRunResult {
  return { collectionId, ok: true, dryRun, plans: [], counts: zeroCounts(), handEdited: [], skippedReason: reason };
}

/** `CollectionConfig` → `DavCollection`. Exportiert seit M6b, damit der Aufgaben-Abgleich
 *  fuer `listEtags` dieselbe Umrechnung nutzt statt eines Casts. */
export function baseCollectionOf(col: CollectionConfig): DavCollection {
  return {
    href: col.href,
    kind: col.kind,
    displayName: col.displayName,
    readOnly: col.readOnly,
    ...(col.components?.length ? { components: col.components } : {}),
    ...(col.ctag ? { ctag: col.ctag } : {}),
    ...(col.syncToken ? { syncToken: col.syncToken } : {}),
  };
}



/**
 * Orchestriert einen Sync-Lauf ueber alle (oder eine) konfigurierten Collections:
 * PROPFIND-Refresh, Server-Diff, `applyDelta`, Plan-Ausfuehrung, Zustand + Settings
 * zurueckschreiben, Meldungen. Pure bis auf die injizierten `SyncDeps`-Interfaces
 * (Transport, SecretStore, StateStore, PlanExecutor, Notifier) — kein Obsidian-,
 * Node- oder DOM-Import (`check:pure` deckt `src/core/**` ab).
 *
 * Kalender laufen IMMER ueber die etag-Diff-Strategie (Fenster erzwingt einen
 * vollstaendigen Fenster-Scan statt sync-collection, s. `syncCollection`-Aufruf
 * unten mit `syncToken: undefined`) — nur so kommen Termine, die neu ins Fenster
 * ruecken, als `changed` herein und `outOfWindow` wird ueberhaupt berechnet.
 * Adressbuecher nutzen sync-collection, wenn ein Token vorliegt (sync.ts entscheidet
 * das selbst anhand von `col.syncToken`).
 */
export class SyncService {
  private last: RunResult | undefined;

  constructor(private readonly deps: SyncDeps) {}

  /** Bidirektional mit `executeCommandPlan` geteilt (`deps.busy`, s. vendor/code-kit/busy-guard.ts) —
   *  laeuft gerade ein Kommando, meldet sich ein Sync-Lauf hier ebenfalls busy. */
  isRunning(): boolean {
    return this.deps.busy.isBusy();
  }

  lastResult(): RunResult | undefined {
    return this.last;
  }

  /** `interactive`: der Pseudonymizer darf sein Prüffenster öffnen (nur bei einem Abgleich, den der Nutzer selbst auslöst; Intervall und Start bleiben unbeaufsichtigt). */
  async runAll(opts?: { dryRun?: boolean; interactive?: boolean }): Promise<RunResult> {
    const dryRun = opts?.dryRun ?? false;
    if (!this.deps.busy.tryAcquire()) {
      const now = this.deps.now().toISOString();
      const settings = this.deps.settings();
      return { startedAt: now, finishedAt: now, collections: settings.collections.map((c) => skipped(c.id, dryRun, "busy")) };
    }
    try {
      const startedAt = this.deps.now().toISOString();
      const settings = this.deps.settings();
      const collections: CollectionRunResult[] = [];
      for (const col of settings.collections) {
        collections.push(await this.processCollection(col, dryRun, opts?.interactive ?? false));
      }
      const finishedAt = this.deps.now().toISOString();
      this.notifyHandEdited(collections);
      const result: RunResult = { startedAt, finishedAt, collections };
      this.last = result;
      return result;
    } finally {
      this.deps.busy.release();
    }
  }

  /** `rebuild`: die Sammlung vollständig neu aus dem Server aufbauen (Zustand des Abgleichs vergessen, jedes Objekt gilt als geändert). Der Weg, einen Bestand auf einen geänderten Schalter „Pseudonymisieren“ nachzuziehen, in beide Richtungen;
   *  von Hand geänderte Notizen bleiben dabei, wie sie sind, und werden genannt. */
  async runCollection(collectionId: string, opts?: { dryRun?: boolean; interactive?: boolean; rebuild?: boolean }): Promise<CollectionRunResult> {
    const dryRun = opts?.dryRun ?? false;
    if (!this.deps.busy.tryAcquire()) return skipped(collectionId, dryRun, "busy");
    try {
      const startedAt = this.deps.now().toISOString();
      const settings = this.deps.settings();
      const col = settings.collections.find((c) => c.id === collectionId);
      const result = col ? await this.processCollection(col, dryRun, opts?.interactive ?? false, opts?.rebuild ?? false) : skipped(collectionId, dryRun, "no-profile");
      const finishedAt = this.deps.now().toISOString();
      this.notifyHandEdited([result]);
      this.last = { startedAt, finishedAt, collections: [result] };
      return result;
    } finally {
      this.deps.busy.release();
    }
  }

  private notifyHandEdited(results: CollectionRunResult[]): void {
    const total = results.reduce((n, r) => n + r.handEdited.length, 0);
    if (total > 0) this.deps.notify.handEdited(total);
  }

  private async processCollection(col: CollectionConfig, dryRun: boolean, interactive = false, rebuild = false): Promise<CollectionRunResult> {
    if (!col.enabled) return skipped(col.id, dryRun, "disabled");
    const settings = this.deps.settings();
    const account = settings.accounts.find((a) => a.id === col.accountId);
    const profile = effectiveProfile(settings, col);
    if (!account || !profile) return skipped(col.id, dryRun, "no-profile");
    if (!collectionSupports(col, profile.kind)) return skipped(col.id, dryRun, "unsupported-components");
    const secret = this.deps.secrets.get(account.secretId);
    if (secret === null || secret === "") return skipped(col.id, dryRun, "no-secret");

    const source = sourceOf(col);
    const stored = await this.deps.stateStore.load(source);
    // Der Filter gilt nur für Termine; ein Neuaufbau beginnt ohne die alte Merkliste.
    const filter = profile.kind === "event" ? col : { ...col, skipRecurring: false, skipTitles: [] };
    const refiltered = refilterSnapshot(stored, filterKeyOf(filter));
    let state = refiltered.state;
    if (rebuild) { const { filtered: _f, ...rest } = state; state = rest; }
    const expandWindow = windowFor(this.deps.now(), settings.sync.pastDays, settings.sync.futureDays);
    const reexpanded = reexpandSnapshot(state, refiltered.snapshot, profile.kind === "event" ? expandKeyOf(col, expandWindow) : undefined);
    state = reexpanded.state;
    if (profile.kind !== "todo") state = healDataLines(state, (line) => { const r = revealText(this.deps, col, line); return r.ok ? r.text : undefined; });
    // Ein Neuaufbau, der nicht fertig wird, darf den alten ctag nicht behalten: er gleicht dem Server, und kein Lauf holte das Liegengebliebene nach.
    const markToKeep = rebuild ? { ...state, snapshot: { etags: state.snapshot.etags } } : state;
    try {
      const transport: Transport = this.deps.transportFor(account, secret);
      const fresh = await refreshCollection(transport, baseCollectionOf(col));
      // Neu aufbauen: ohne Token und ohne bekannte ETags, damit der Server jedes Objekt liefert.
      const prevSnapshot = rebuild ? { etags: {} } : reexpanded.snapshot;

      const now = this.deps.now();
      let timeWindow: Window | undefined;
      let delta: SyncDelta;
      if (col.kind === "calendar") {
        // Das Fenster wird IMMER gesetzt — `applyDelta` braucht es fuer beide Sorten. Ob es
        // zusaetzlich an den SERVER geht, entscheidet dagegen `profile.kind`, nicht `col.kind`:
        // VEVENT und VTODO liegen beide in Sammlungen mit `kind === "calendar"` (mailbox.org
        // fuehrt sie getrennt, s. collectionSupports), und `calendarQueryBody` filtert fest auf
        // VEVENT. Eine Aufgaben-Sammlung ueber diesen Weg zu listen liefert deshalb immer null
        // Treffer — ohne Fehler, ohne Warnung.
        timeWindow = windowFor(now, settings.sync.pastDays, settings.sync.futureDays);
        if (profile.kind === "todo") {
          // Kein serverseitiges `time-range` fuer Aufgaben, und zwar auch dann nicht, wenn der
          // Query-Body eines Tages VTODO kann: die Fensterregel ist hier eine andere — offene
          // Aufgaben liegen IMMER im Fenster, auch ohne jedes Datum (Spec § 7). Ein
          // serverseitiger Filter wuerde genau die wegschneiden. Gefiltert wird clientseitig
          // in `todoInWindow`; die Listung laeuft ueber PROPFIND Depth 1.
          delta = await syncCollection(transport, { ...fresh, syncToken: undefined }, prevSnapshot, { batchSize: settings.sync.batchSize });
        } else {
          const timeRange = toDavTimeRange(timeWindow);
          delta = await syncCollection(transport, { ...fresh, syncToken: undefined }, prevSnapshot, { timeRange, batchSize: settings.sync.batchSize });
        }
      } else {
        delta = await syncCollection(transport, rebuild ? { ...fresh, syncToken: undefined } : fresh, prevSnapshot, { batchSize: settings.sync.batchSize });
      }

      const lookup = await this.deps.lookupFor(profile);
      // Eine Liste beweist keine Löschung: sie kann abgeschnitten sein, ein Objekt ohne ETag nennen, den Pfad anders schreiben oder (gefenstert) das Objekt nur nicht enthalten. Gelöscht ist nur, was der Server auf
      // Nachfrage verneint. Ein Termin, der aus dem Zeitraum gewandert ist, wird im Alltag ohne Nachfrage archiviert. Ein Neuaufbau listet ohne bekannte ETags, also fragt er nach jedem bekannten Objekt.
      const belongs = (hp: string, raw = state.objects[hp]?.raw): boolean => raw !== undefined && (profile.kind !== "event" || surelyInWindow(profile.kind, raw, timeWindow));
      const missing = rebuild ? Object.keys(state.objects).map((hp) => resolveHref(col.href, hp))
        : delta.strategy === "etag-diff" ? [...delta.deleted, ...delta.outOfWindow].filter((h) => belongs(hrefPath(h))) : [];
      const settled = await settleMissing(transport, fresh, delta, prevSnapshot.etags, missing, belongs, settings.sync.batchSize);
      delta = settled.delta;
      if (!rebuild) state = await healBytes(transport, fresh, state, settings.sync.batchSize);
      const confirmedGone = new Set<string>();
      if (rebuild) {
        const gone: string[] = [];
        for (const href of settled.gone) {
          const hp = hrefPath(href);
          const os = state.objects[hp];
          if (os === undefined) continue;
          // Ohne jede Notiz gibt es nichts wegzulegen: der Eintrag entfällt still, sonst meldete jeder Neuaufbau ihn erneut.
          if (Object.entries(os.notes).some(([rid, n]) => lookup.byPath(n.path) ?? lookup.byUid(os.uid, source, rid === "" ? undefined : rid))) gone.push(href);
          else state = removeObject(state, hp);
        }
        for (const href of gone) confirmedGone.add(href);
        delta = col.kind === "calendar" && profile.kind !== "todo" ? { ...delta, outOfWindow: [...delta.outOfWindow, ...gone] } : { ...delta, deleted: [...delta.deleted, ...gone] };
      }
      const resolveAttendee = this.deps.resolveAttendee?.();
      let noCreate = new Set<string>();
      if (profile.kind === "event") {
        const f = filterDelta(delta, state, filter, lookup, source);
        delta = f.delta;
        state = f.state;
        noCreate = f.noCreate;
      }
      // Pseudonymisieren vor Plan und Prüfsumme (Welle 48). Wartende Objekte kommen nicht in den Delta; solange eines wartet, rücken ctag und syncToken nicht vor,
      // sonst meldete der Server es nie wieder.
      const mode = col.pseudonymize ?? "off";
      const prot = await protectDelta({ kind: profile.kind, mode, port: mode === "off" ? undefined : this.deps.protectPort?.(mode), delta, prevEtags: rebuild ? {} : reexpanded.snapshot.etags, interactive });
      const held = prot.waiting.length + prot.errors.length > 0;
      // Solange etwas wartet, kann ein „Gelöschtes“ nur unter neuem Pfad liegen: dann bleibt es, und erst der nächste Neuaufbau fragt wieder danach.
      if (held) prot.delta = { ...prot.delta, deleted: prot.delta.deleted.filter((h) => !confirmedGone.has(h)), outOfWindow: prot.delta.outOfWindow.filter((h) => !confirmedGone.has(h)) };
      const applyResult = applyDelta({
        profile, source, delta: prot.delta, state, lookup, now,
        ...(timeWindow ? { timeWindow } : {}),
        ...(state.expandKey !== undefined ? { expand: { range: expandWindow, noCreate, windowOnly: new Set(Object.entries(prevSnapshot.etags).filter(([, e]) => e === "").map(([hp]) => hp)) } } : {}),
        ...(resolveAttendee ? { resolveAttendee } : {}),
        ...(prot.protect.size > 0 ? { protect: prot.protect, protectRaw: prot.protectRaw } : {}),
      });
      // Gemeldet wird beides: Handänderungen und unter Schutz stehen gebliebene Links mit Klarnamen.
      const handEdited = applyResult.plans.flatMap((p) => {
        const keys = [...new Set([...(p.op === "update" ? p.handEdited : p.op === "delete" ? p.handEdited ?? [] : []), ...((p.op === "update" || p.op === "skip" ? p.linkKept : undefined) ?? [])])];
        return keys.length > 0 ? [{ path: p.path, keys }] : [];
      });
      // Was ein gescheiterter Neuaufbau liegen ließ, holt dieser Lauf mit derselben Schonregel nach.
      const open = new Set(state.rebuildOpen ?? []);
      if (rebuild || open.size > 0) {
        // Eine von Hand geänderte Notiz bleibt, wie sie ist (der Abgleich im Alltag überschreibt sie, ein Neuaufbau über den ganzen Bestand tut es nicht); sie steht in `handEdited` und wird gemeldet.
        applyResult.plans.forEach((pl, k) => {
          const hp = applyResult.origin.get(pl);
          const rid = pl.op === "update" ? (pl.recurrenceId ?? "") : "";
          // Eine mit der Serie verschobene Notiz steht im alten Stand noch unter ihrer alten Kennung.
          const was = applyResult.movedFrom.get(pl) ?? rid;
          const before = hp === undefined ? undefined : state.objects[hp]?.notes[was];
          // Nur mit echtem Vergleichsstand überspringen: ohne ihn (weiteres Gerät, frische Adoption) behält der Plan die Handwerte ohnehin und füllt den Rest.
          if (!rebuild && (hp === undefined || !open.has(hp))) return;
          if (pl.op === "update" && pl.handEdited.length > 0 && before !== undefined && before.hash !== "") {
            applyResult.plans[k] = { op: "skip", path: pl.path, uid: pl.uid, reason: "unchanged" }; applyResult.counts.updated--; applyResult.counts.skipped++;
            // Die Notiz bleibt alt, also bleibt auch IHR Stand (written, hash) alt: sonst hielte der Zustand den neuen Stand und jedes Feld sähe beim Zurückschreiben wie eine Handänderung aus.
            // Nur diese Notiz: Rohtext und etag des Objekts und die Geschwister-Notizen einer Serie sind neu. Über `origin`, nicht über den Pfad: eine verschobene Notiz hat im Zustand noch den alten.
            const current = hp === undefined ? undefined : applyResult.state.objects[hp];
            if (hp !== undefined && current !== undefined) applyResult.state = { ...applyResult.state, objects: { ...applyResult.state.objects, [hp]: { ...current, notes: { ...Object.fromEntries(Object.entries(current.notes).filter(([k]) => k !== rid)), [was]: before } } } };
          }
        });
      }
      // Solange ein Objekt wartet, rückt der Stand der Sammlung nicht vor: sonst meldete der nächste Lauf „unverändert“ und das Wartende bliebe für immer unsichtbar.
      // Auch ein unlesbares Objekt hält den Stand der Sammlung: sonst käme seine Änderung nach der Reparatur nie mehr an.
      // Ohne gespeichertes Token darf nichts festgehalten werden: jeder Lauf wäre ein Erstabgleich und erführe nie von Gelöschtem.
      const retry = applyResult.retry && (markToKeep.snapshot.syncToken !== undefined || delta.strategy === "etag-diff");
      if (held || retry || settled.hold) applyResult.state = keepCollectionMark(applyResult.state, markToKeep);
      if (settled.open > 0) {
        applyResult.errors.push({ href: col.href, message: `entries missing from the server's list, with no clear answer whether they were deleted: ${String(settled.open)}. Their notes stay as they are` });
        applyResult.counts.errors += settled.open;
      }
      applyResult.errors.push(...prot.errors);
      applyResult.counts.errors += prot.errors.length;
      if (state.filtered?.length) applyResult.counts.filtered = state.filtered.length;

      if (dryRun) {
        const errorStr = errorStringOf(applyResult.errors, []);
        this.deps.events?.emit("synced", { collectionId: col.id, counts: applyResult.counts });
        return { collectionId: col.id, ok: true, dryRun: true, plans: applyResult.plans, counts: applyResult.counts, handEdited, strategy: delta.strategy, ...(prot.waiting.length > 0 ? { waiting: prot.waiting.map((w) => ({ href: w.href, reason: w.reason })) } : {}), ...(errorStr ? { error: errorStr } : {}) };
      }

      // `emit("changed", …)` laeuft AUSSERHALB des try-Blocks (Fix-Runde 1, Punkt 1) — `emit()`
      // faengt Listener-Fehler zwar bereits selbst (core/sync/events.ts), aber ein Aufruf
      // INNERHALB dieses try haette einen werfenden Listener sonst als Exec-Fehler DIESES
      // Plans gezaehlt, obwohl `executor.execute(plan)` erfolgreich war.
      const execErrors: { path: string; message: string }[] = [];
      const failed: NotePlan[] = [];
      for (const plan of applyResult.plans) {
        try {
          await this.deps.executor.execute(plan);
        } catch (e) {
          execErrors.push({ path: plan.path, message: errorMessage(e) });
          failed.push(plan);
          continue;
        }
        this.deps.events?.emit("changed", { path: plan.path, op: plan.op, uid: plan.uid });
      }
      // Was nicht geschrieben wurde, gilt nicht als erledigt: alter Stand samt etag, ctag und syncToken rücken nicht vor, die Zähler nennen nur Geschriebenes.
      if (failed.length > 0) {
        let next = keepCollectionMark(applyResult.state, markToKeep);
        next = keepFailed(next, state, prevSnapshot.etags, applyResult, new Set(failed));
        for (const plan of failed) {
          if (plan.op === "create") applyResult.counts.created--;
          else if (plan.op === "update") applyResult.counts.updated--;
          else if (plan.op === "archive") applyResult.counts.archived--;
          else if (plan.op === "delete") applyResult.counts.deleted--;
          applyResult.counts.errors++;
        }
        applyResult.state = next;
      }
      // Offen bleibt, was in diesem Lauf wieder scheiterte; was der Lauf nicht geholt hat, bleibt stehen.
      const failedObjects = new Set([...failed].map((p) => applyResult.origin.get(p)).filter((h): h is string => h !== undefined));
      const delivered = new Set(applyResult.origin.values());
      // Beim Neuaufbau zählt auch, was auf den Pseudonymizer wartet oder an ihm scheitert: sonst schriebe der nächste Lauf es ohne Schonregel.
      const unwritten = rebuild ? [...prot.waiting, ...prot.errors].map((w) => hrefPath(w.href)).filter((h) => applyResult.state.objects[h] !== undefined) : [];
      const stillOpen = [...new Set([...(rebuild ? [] : [...open].filter((h) => !delivered.has(h) && applyResult.state.objects[h] !== undefined)), ...[...failedObjects].filter((h) => rebuild || open.has(h)), ...unwritten])];
      const { rebuildOpen: _o, ...done } = applyResult.state;
      // Ohne ETag im Stand fiele eine Löschung am Server nicht auf; „*“ gleicht keinem und hält das Objekt bekannt.
      const marked = Object.fromEntries(stillOpen.filter((h) => done.snapshot.etags[h] === undefined).map((h) => [h, "*"]));
      applyResult.state = stillOpen.length > 0 ? { ...done, rebuildOpen: stillOpen, snapshot: { ...done.snapshot, etags: { ...done.snapshot.etags, ...marked } } } : done;
      const errorStr = errorStringOf(applyResult.errors, execErrors);
      const runOk = applyResult.errors.length === 0 && execErrors.length === 0;
      const composition = profile.kind === "event" ? countEventComposition(applyResult.state) : undefined;
      const runInfo: RunInfo = { at: now.toISOString(), ok: runOk, counts: applyResult.counts, ...(composition ? { composition } : {}), ...(errorStr ? { error: errorStr } : {}) };
      // Neuaufbau unter Schalter: der Verlauf trägt Rohtext aus der Zeit davor, also Klartext; er entfällt (Rückgängig beginnt neu).
      const kept = rebuild && mode !== "off"
        ? { ...applyResult.state, objects: Object.fromEntries(Object.entries(applyResult.state.objects).map(([h, o]) => [h, { ...o, history: [] }])) }
        : applyResult.state;
      const shielded = rebuild ? await protectStored(kept, { kind: profile.kind, mode, port: mode === "off" ? undefined : this.deps.protectPort?.(mode) }, prot.protectRaw) : kept;
      const newState: CollectionState = withRun(shielded, runInfo);
      await this.deps.stateStore.save(newState);

      // Auf den Stand JETZT aufsetzen: während des Laufs können die Einstellungen neu gekommen sein (Sync, Einstellungs-Tab).
      const live = this.deps.settings();
      const newSettings: PluginSettings = {
        ...live,
        collections: live.collections.map((c) =>
          c.id === col.id && !held && !retry && !settled.hold && failed.length === 0 ? { ...c, ...(delta.snapshot.ctag ? { ctag: delta.snapshot.ctag } : {}), ...(delta.snapshot.syncToken ? { syncToken: delta.snapshot.syncToken } : {}) } : c,
        ),
      };
      await this.deps.saveSettings(newSettings);

      if (errorStr && errorStr !== state.lastRun?.error) this.deps.notify.warn(`${col.displayName}: ${errorStr}`);

      this.deps.events?.emit("synced", { collectionId: col.id, counts: applyResult.counts });
      return { collectionId: col.id, ok: runOk, dryRun: false, plans: applyResult.plans, counts: applyResult.counts, ...(composition ? { composition } : {}), handEdited, strategy: delta.strategy, ...(prot.waiting.length > 0 ? { waiting: prot.waiting.map((w) => ({ href: w.href, reason: w.reason })) } : {}), ...(prot.plain > 0 ? { plainCount: prot.plain } : {}), ...(errorStr ? { error: errorStr } : {}) };
    } catch (e) {
      const message = errorMessage(e);
      const isNew = message !== state.lastRun?.error;
      if (!dryRun) {
        const runInfo: RunInfo = { at: this.deps.now().toISOString(), ok: false, error: message, counts: zeroCounts() };
        // `stored`, nicht `state`: die neuen Marken (Filter, Serien-Zeitraum) gelten erst, wenn ein Lauf die Objekte dazu geholt hat.
        await this.deps.stateStore.save(withRun(stored, runInfo));
      }
      if (isNew) this.deps.notify.warn(`${col.displayName}: ${message}`);
      this.deps.events?.emit("synced", { collectionId: col.id, counts: zeroCounts() });
      return { collectionId: col.id, ok: false, dryRun, plans: [], counts: zeroCounts(), handEdited: [], error: message };
    }
  }
}
