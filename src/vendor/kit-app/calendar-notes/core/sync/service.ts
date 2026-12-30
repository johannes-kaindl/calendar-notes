// vendored from obsidian-kit@0.173.0, src/apps/calendar-notes/core/sync/service.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { DavCollection, Transport } from "../dav/types";
import { refreshCollection } from "../dav/refresh";
import { syncCollection, type ServerDelta, type SyncSnapshot } from "../dav/sync";
import type { NotePlan } from "../mirror/plan";
import type { MappingProfile } from "../mirror/profile";
import { keepCollectionMark, keepFailed, keepOpen } from "./keep-failed";
import { hrefPath, resolveHref } from "../dav/url";
import { applyDelta, surelyInWindow } from "../mirror/apply";
import { healBytes, recallLost, settleMissing } from "./missing";
import { expandKeyOf, filterDelta, filterKeyOf, markReread, reexpandSnapshot, refilterSnapshot, rereadDue, rereadMarked, rewindowSnapshot, stampRead } from "./filter";
import { answers, protectDelta, protectStored } from "../transform/protect-delta";
import { healDataLines } from "../transform/heal-data-lines";
import { revealRaw, revealText } from "./execute";
import { windowFor, toDavTimeRange, type Window } from "../mirror/window";
import { effectiveProfile, collectionSupports, sourceOf, type CollectionConfig, type PluginSettings } from "../settings";
import { countEventComposition } from "../state/composition";
import { removeObject, withRun, type CollectionState, type ObjectState, type RunInfo } from "../state/collection-state";
import type { CollectionRunResult, RunResult, SyncDeps } from "./types";
import { errorMessage } from "../../../../code-kit/error-message";
import { redactUrlCredentials } from "../../../../code-kit/redact";
import { decodePercent } from "../../../../kit/link-target";

/** 1: Abfragen in Backticks und Codeblöcken. 2: das Zeichen in jedem Feldwert, der es braucht (`quietValue` seit 0.171.2). 3: der Block durch dieselbe Regel wie beim Schreiben (`serverZone`). Kommt eine Form dazu, wird die Zahl erhöht: dann sieht der nächste Abgleich die Notizen noch einmal durch. */
const QUIET_AS = 3;

function zeroCounts(): RunInfo["counts"] {
  return { created: 0, updated: 0, skipped: 0, archived: 0, deleted: 0, errors: 0 };
}

function errorStringOf(applyErrors: { href: string; message: string }[], execErrors: { path: string; message: string }[]): string | undefined {
  const parts = [...applyErrors.map((e) => `${e.href}: ${e.message}`), ...execErrors.map((e) => `${e.path}: ${e.message}`)];
  // Die Adresse vor der Meldung kann Benutzer und Passwort tragen; der Text steht im Hinweis und im Status.
  return parts.length ? redactUrlCredentials(parts.join("; "), { mode: "strip" }) : undefined;
}

/** Die ersten Einträge einer Meldung beim Namen: an ihm findet man den kaputten Eintrag am Server. */
function namesOf(paths: readonly string[]): string {
  return [...paths.slice(0, 3).map((p) => decodePercent(p.split("/").pop() ?? p)), ...(paths.length > 3 ? ["…"] : [])].join(", ");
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
      this.notifyWaiting(collections, opts?.interactive ?? false);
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
      this.notifyWaiting([result], opts?.interactive ?? false);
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

  /** Was wartet, fehlt Werkzeugen und Kommandozeile, und in der Notiz steht noch der alte Stand. Ein Lauf von selbst sagt es nur, wenn neue Einträge dazukamen, denen eine Entscheidung fehlt: sonst käme die Meldung mit jedem Intervall. */
  private notifyWaiting(results: CollectionRunResult[], interactive: boolean): void {
    if (!interactive && !results.some((r) => r.newUndecided)) return;
    const total = results.reduce((n, r) => n + (r.counts.waiting ?? 0), 0);
    if (total > 0) this.deps.notify.waiting?.(total);
  }

  /** Vorhandene Notizen schreibt der Abgleich erst, wenn sich am Server etwas ändert. Deshalb sieht der erste Lauf sie einmal selbst durch, vor jeder Anfrage: ohne Netz gilt es genauso. Einmal und nicht jedes Mal, sonst schriebe
   *  er gegen ein Werkzeug an, das unsichtbare Zeichen entfernt. */
  private async quietOnce(state: CollectionState, profile: MappingProfile, dryRun: boolean): Promise<CollectionState> {
    if (dryRun || state.quietAs === QUIET_AS || !this.deps.quietNotes) return state;
    return (await this.deps.quietNotes(profile)) ? { ...state, quietAs: QUIET_AS } : state;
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
    const stored = await this.quietOnce(await this.deps.stateStore.load(source), profile, dryRun);
    // Der Filter gilt nur für Termine; ein Neuaufbau beginnt ohne die alte Merkliste.
    const filter = profile.kind === "event" ? col : { ...col, skipRecurring: false, skipTitles: [] };
    const mode = col.pseudonymize ?? "off";
    const protectPort = mode === "off" ? undefined : this.deps.protectPort?.(mode);
    const marked = markReread(stored, profile, mode);
    const reread = rereadDue(marked.state).length > 0 && await answers(protectPort) ? rereadMarked(marked.state, marked.snapshot) : marked;
    // `retry`: ein Lauf, der nicht alles holte, hat den Eintrag schon in `rebuildOpen` vermerkt.
    const onlyReread = new Set(rebuild ? [] : (reread.state.rebuildOpen ?? []).filter((hp) => reread.state.objects[hp]?.retry === true || !stored.rebuildOpen?.includes(hp)));
    const refiltered = refilterSnapshot({ ...reread.state, snapshot: reread.snapshot }, filterKeyOf(filter));
    let state = refiltered.state;
    if (rebuild) { const { filtered: _f, ...rest } = state; state = rest; }
    const expandWindow = windowFor(this.deps.now(), settings.sync.pastDays, settings.sync.futureDays);
    const rewindowed = rewindowSnapshot(state, refiltered.snapshot, profile.kind === "event" ? expandWindow : undefined);
    const reexpanded = reexpandSnapshot(rewindowed.state, rewindowed.snapshot, profile.kind === "event" ? expandKeyOf(col, expandWindow) : undefined);
    state = reexpanded.state;
    if (profile.kind !== "todo") state = healDataLines(state, (line) => { const r = revealText(this.deps, col, line); return r.ok ? r.text : undefined; });
    // Ein Neuaufbau, der nicht fertig wird, darf den alten ctag nicht behalten: er gleicht dem Server, und kein Lauf holte das Liegengebliebene nach.
    const markToKeep = rebuild ? { ...state, snapshot: { etags: state.snapshot.etags } } : state;
    try {
      const transport: Transport = this.deps.transportFor(account, secret);
      const fresh = await refreshCollection(transport, baseCollectionOf(col));
      // Neu aufbauen: ohne Token und ohne bekannte ETags, damit der Server jedes Objekt liefert.
      const { ctag: _c, syncToken: _t, ...memory } = reexpanded.snapshot;
      const prevSnapshot: SyncSnapshot = rebuild ? { ...memory, etags: {} } : profile.kind === "contact" ? recallLost(reexpanded.snapshot, state.objects) : reexpanded.snapshot;

      const now = this.deps.now();
      let timeWindow: Window | undefined;
      let listed: ServerDelta;
      const known = { batchSize: settings.sync.batchSize, known: Object.keys(state.objects) };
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
          listed = await syncCollection(transport, { ...fresh, syncToken: undefined }, prevSnapshot, known);
        } else {
          const timeRange = toDavTimeRange(timeWindow);
          listed = await syncCollection(transport, { ...fresh, syncToken: undefined }, prevSnapshot, { timeRange, ...known });
        }
      } else {
        listed = await syncCollection(transport, rebuild ? { ...fresh, syncToken: undefined } : fresh, prevSnapshot, known);
      }

      const lookup = await this.deps.lookupFor(profile);
      // Eine Liste beweist keine Löschung: sie kann abgeschnitten sein, ein Objekt ohne ETag nennen, den Pfad anders schreiben oder (gefenstert) das Objekt nur nicht enthalten. Gelöscht ist nur, was der Server auf
      // Nachfrage verneint. Ein Termin, der aus dem Zeitraum gewandert ist, wird im Alltag ohne Nachfrage archiviert. Ein Neuaufbau listet ohne bekannte ETags, also fragt er nach jedem bekannten Objekt.
      const belongs = (hp: string, raw = state.objects[hp]?.raw): boolean => raw !== undefined && (profile.kind !== "event" || surelyInWindow(profile.kind, raw, timeWindow));
      const missing = rebuild ? Object.keys(state.objects).map((hp) => resolveHref(col.href, hp))
        : listed.unlisted.filter((h) => belongs(hrefPath(h)));
      const settled = await settleMissing(transport, fresh, listed, prevSnapshot, missing, belongs, settings.sync.batchSize);
      let delta = settled.delta;
      if (!rebuild) state = await healBytes(transport, fresh, state, settings.sync.batchSize);
      if (rebuild) {
        const hasNote = (os: ObjectState): boolean => Object.entries(os.notes).some(([rid, n]) => (lookup.byPath(n.path) ?? lookup.byUid(os.uid, source, rid === "" ? undefined : rid)) !== undefined);
        const gone: string[] = [];
        for (const href of settled.gone) {
          const hp = hrefPath(href);
          const os = state.objects[hp];
          if (os === undefined) continue;
          // Ohne jede Notiz gibt es nichts wegzulegen: der Eintrag entfällt still, sonst meldete jeder Neuaufbau ihn erneut.
          if (hasNote(os)) gone.push(href);
          else state = removeObject(state, hp);
        }
        // Ein Termin, den eine vollständige Liste nicht nennt und den es noch gibt, ist aus dem Zeitraum gewandert. Ohne bekannte ETags sähe das hier niemand, und danach auch kein anderer Lauf mehr.
        if (profile.kind === "event" && !listed.cut) {
          const here = new Set([...Object.keys(delta.snapshot.etags), ...Object.keys(delta.snapshot.open ?? {})].map(decodePercent));
          const answered = new Set(settled.gone);
          gone.push(...missing.filter((h) => {
            const os = state.objects[hrefPath(h)];
            return os !== undefined && !answered.has(h) && !here.has(decodePercent(hrefPath(h))) && hasNote(os);
          }));
        }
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
      const prot = await protectDelta({ kind: profile.kind, mode, port: protectPort, delta, prevEtags: rebuild ? {} : reexpanded.snapshot.etags, interactive, ...(rebuild ? {} : { known: state.objects }) });
      const held = prot.waiting.length + prot.errors.length > 0;
      // Wartet ein Eintrag, den der Stand nicht kennt, kann ein „Gelöschtes“ mit derselben Kennung dorthin umgezogen sein: es bleibt samt altem etag, und der nächste Lauf fragt wieder danach.
      const arrivals = new Set([...prot.waiting, ...prot.errors].filter((w) => state.objects[hrefPath(w.href)] === undefined).flatMap((w) => w.uids));
      const moved = (uid: string | undefined): boolean => uid !== undefined && arrivals.has(uid);
      const gone = new Set([...prot.delta.deleted, ...settled.gone].filter((h) => moved(state.objects[hrefPath(h)]?.uid)));
      if (gone.size > 0) {
        const kept = [...gone].map((h) => hrefPath(h)).filter((hp) => state.objects[hp] !== undefined).map((hp): [string, string] => [hp, state.snapshot.etags[hp] ?? "*"]);
        const without = (hrefs: string[]): string[] => hrefs.filter((h) => !gone.has(h));
        prot.delta = { ...prot.delta, deleted: without(prot.delta.deleted), outOfWindow: without(prot.delta.outOfWindow), snapshot: { ...prot.delta.snapshot, etags: { ...prot.delta.snapshot.etags, ...Object.fromEntries(kept) } } };
      }
      // Ein bekannter Eintrag, dessen Daten warten oder ausblieben, gehört dem Server weiter. Ein Neuaufbau kennt seinen alten etag nicht; ohne Marke zählte er nicht als Besitzer seiner Notiz, und die Löschung des
      // alten Pfads nähme sie mit (`ownedElsewhere`).
      const pending = [...[...prot.waiting, ...prot.errors].map((w) => hrefPath(w.href)), ...listed.undelivered, ...listed.givenUp].filter((hp) => state.objects[hp] !== undefined && prot.delta.snapshot.etags[hp] === undefined);
      if (pending.length > 0) prot.delta = { ...prot.delta, snapshot: { ...prot.delta.snapshot, etags: { ...prot.delta.snapshot.etags, ...Object.fromEntries(pending.map((hp) => [hp, "*"])) } } };
      const applyResult = applyDelta({
        profile, source, delta: prot.delta, state, lookup, now,
        ...(rebuild ? { rebuild: true } : {}),
        ...(timeWindow ? { timeWindow } : {}),
        ...(state.expandKey !== undefined ? { expand: { range: expandWindow, noCreate, windowOnly: new Set(Object.entries(prevSnapshot.etags).filter(([, e]) => e === "").map(([hp]) => hp)) } } : {}),
        ...(onlyReread.size > 0 ? { reread: onlyReread } : {}),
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
          // Nur zum Schützen neu gelesen, und inzwischen hat der Server etwas geändert: dann gilt die Regel des Alltags. Sonst bliebe die Notiz auf dem alten Wert, wenn ein anderes Gerät sie schon ersetzt hat.
          // Was ein Neuaufbau liegen ließ, bleibt verschont (`stored`: vor dem Vermerk dieses Laufs).
          if (!rebuild && hp !== undefined && state.objects[hp]?.retry === true && !stored.rebuildOpen?.includes(hp) && state.objects[hp]?.etag !== applyResult.state.objects[hp]?.etag) return;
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
      const incomplete = settled.hold || listed.undelivered.length > 0;
      const unreadable = [...applyResult.errors, ...prot.errors];
      if (held || retry || incomplete) applyResult.state = keepCollectionMark(applyResult.state, markToKeep);
      for (const [paths, rest] of [[listed.undelivered, "the next sync asks again"], [listed.givenUp, "every sync asks for them again, the rest of the collection goes on"]] as const) {
        if (paths.length === 0) continue;
        applyResult.errors.push({ href: col.href, message: `entries the server lists but did not deliver: ${String(paths.length)} (${namesOf(paths)}). Their notes stay as they are; ${rest}` });
        applyResult.counts.errors += paths.length;
      }
      if (settled.open > 0) {
        applyResult.errors.push({ href: col.href, message: `entries missing from the server's list, with no clear answer whether they were deleted: ${String(settled.open)}. Their notes stay as they are` });
        applyResult.counts.errors += settled.open;
      }
      applyResult.errors.push(...prot.errors);
      applyResult.counts.errors += prot.errors.length;
      if (state.filtered?.length) applyResult.counts.filtered = state.filtered.length;

      /** Was auf den Pseudonymizer wartet: Einträge dieses Laufs und Vorgemerktes (`markReread`, `protectStored`), das bis dahin ausgelassen ist. Was in „Wenn verfügbar“ ganz Klartext war, wartet nicht: vielleicht nutzt hier niemand den
       *  Pseudonymizer. */
      const countWaiting = (s: CollectionState): { all: Set<string>; undecided: Set<string> } => {
        const which = (waits: (w: { reason: string }) => boolean, stands: (o: ObjectState) => boolean): Set<string> => (mode === "off" ? new Set()
          : new Set([...prot.waiting.filter(waits).map((w) => hrefPath(w.href)), ...Object.entries(s.objects).filter(([, o]) => o.unprotected === true && stands(o)).map(([hp]) => hp)]));
        const all = which(() => true, () => true);
        const unseen = [...all].filter((hp) => s.objects[hp] === undefined).length;
        if (all.size > 0) applyResult.counts.waiting = all.size;
        if (unseen > 0) applyResult.counts.unseen = unseen;
        return { all, undecided: which((w) => w.reason === "deferred" || w.reason === "cancelled", (o) => !o.retry) };
      };

      const asked = new Set([...prot.waiting, ...prot.errors].map((w) => hrefPath(w.href)));
      const reopen = (raw: string): string | undefined => { const r = revealRaw(this.deps, col, raw); return r.ok ? r.text : undefined; };
      if (dryRun) {
        // Gezählt wird, was nach dem Lauf noch wartete: Vorgemerktes, das er selbst schützt, wartet nicht.
        countWaiting(await protectStored(applyResult.state, { kind: profile.kind, mode, port: protectPort, asked, reopen }, prot.protectRaw, rebuild));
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
          await this.deps.executor.execute(plan, profile);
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
      applyResult.state = keepOpen(applyResult.state, prevSnapshot, [...failedObjects, ...[...prot.waiting, ...unreadable].map((w) => hrefPath(w.href))]);
      // Wer aus dem Zeitraum fiel und keine Notiz mehr hat, bekommt keinen Plan und ist trotzdem erledigt. Bliebe er offen, hielte ihn „*“ für immer in der Liste, und `protectStored` käme nie an seinen Rohtext.
      const delivered = new Set([...applyResult.origin.values(), ...prot.delta.outOfWindow.map((h) => hrefPath(h))]);
      // Beim Neuaufbau zählt auch, was auf den Pseudonymizer wartet, an ihm scheitert oder vom Server nicht kam: sonst schriebe der nächste Lauf es ohne Schonregel.
      const unwritten = rebuild ? [...[...prot.waiting, ...prot.errors].map((w) => hrefPath(w.href)), ...settled.stay, ...listed.undelivered, ...listed.givenUp].filter((h) => applyResult.state.objects[h] !== undefined) : [];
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
      const shielded = await protectStored(kept, { kind: profile.kind, mode, port: protectPort, interactive, asked, reopen }, prot.protectRaw, rebuild);
      const { all, undecided } = countWaiting(shielded);
      // Bescheid gesagt ist, solange der Eintrag wartet, gleich warum: ist der Pseudonymizer zwischendurch gesperrt, ist die fehlende Entscheidung danach nicht neu.
      const told = new Set((state.announced ?? []).filter((hp) => all.has(hp)));
      const newUndecided = [...undecided].some((hp) => !told.has(hp));
      const { announced: _a, ...quiet } = shielded;
      const announced = [...told, ...[...undecided].filter((hp) => !told.has(hp))];
      const newState: CollectionState = withRun(stampRead(announced.length > 0 ? { ...quiet, announced } : quiet, stored, mode), runInfo);
      await this.deps.stateStore.save(newState);

      // Auf den Stand JETZT aufsetzen: während des Laufs können die Einstellungen neu gekommen sein (Sync, Einstellungs-Tab).
      const live = this.deps.settings();
      const newSettings: PluginSettings = {
        ...live,
        collections: live.collections.map((c) =>
          c.id === col.id && !held && !retry && !incomplete && failed.length === 0 ? { ...c, ...(delta.snapshot.ctag ? { ctag: delta.snapshot.ctag } : {}), ...(delta.snapshot.syncToken ? { syncToken: delta.snapshot.syncToken } : {}) } : c,
        ),
      };
      await this.deps.saveSettings(newSettings);

      if (errorStr && errorStr !== state.lastRun?.error) this.deps.notify.warn(`${col.displayName}: ${errorStr}`);

      this.deps.events?.emit("synced", { collectionId: col.id, counts: applyResult.counts });
      return { collectionId: col.id, ok: runOk, dryRun: false, plans: applyResult.plans, counts: applyResult.counts, ...(composition ? { composition } : {}), handEdited, strategy: delta.strategy, ...(newUndecided ? { newUndecided: true as const } : {}), ...(prot.waiting.length > 0 ? { waiting: prot.waiting.map((w) => ({ href: w.href, reason: w.reason })) } : {}), ...(prot.plain > 0 ? { plainCount: prot.plain } : {}), ...(errorStr ? { error: errorStr } : {}) };
    } catch (e) {
      const message = errorMessage(e);
      const isNew = message !== state.lastRun?.error;
      if (!dryRun) {
        const runInfo: RunInfo = { at: this.deps.now().toISOString(), ok: false, error: message, counts: { ...zeroCounts(), ...(stored.lastRun?.counts.unseen ? { unseen: stored.lastRun.counts.unseen } : {}) } };
        // `stored`, nicht `state`: die neuen Marken (Filter, Serien-Zeitraum) gelten erst, wenn ein Lauf die Objekte dazu geholt hat.
        await this.deps.stateStore.save(withRun(stored, runInfo));
      }
      if (isNew) this.deps.notify.warn(`${col.displayName}: ${message}`);
      this.deps.events?.emit("synced", { collectionId: col.id, counts: zeroCounts() });
      return { collectionId: col.id, ok: false, dryRun, plans: [], counts: zeroCounts(), handEdited: [], error: message };
    }
  }
}
