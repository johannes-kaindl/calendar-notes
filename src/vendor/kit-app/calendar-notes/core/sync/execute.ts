// vendored from obsidian-kit@0.164.4, src/apps/calendar-notes/core/sync/execute.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { CommandPlan } from "../commands/types";
import { deleteObject, getObject, headEtag, putObject } from "../dav/client";
import { DavError } from "../dav/types";
import { hrefPath } from "../dav/url";
import { applyDelta } from "../mirror/apply";
import { protectDelta } from "../transform/protect-delta";
import type { NotePlan } from "../mirror/plan";
import { keepFailed } from "./keep-failed";
import { windowFor } from "../mirror/window";
import { effectiveProfile, sourceOf, type PluginSettings } from "../settings";
import type { SyncDeps } from "./types";
import { errorMessage } from "../../../../code-kit/error-message";
import { findPlaceholders } from "../../../../code-kit/placeholder";
import type { CollectionConfig } from "../settings";
import { unshapeAdr } from "../../../../kit/vcard-raw-shape";

/** Neutrale Fehlercodes statt deutschsprachiger Strings (`src/core/**` bleibt i18n-frei) —
 *  die Obsidian-Schicht uebersetzt ueber `execute.error.<code>` (s. `obsidian/execute-i18n.ts`). */
export type ExecuteErrorCode = "collection-not-found" | "account-not-found" | "profile-not-found" | "no-secret" | "busy" | "transport-error" | "placeholder-unresolved";

export type ExecuteResult =
  | { ok: true; uid: string; etag: string | null; resynced: boolean; resyncError?: string }
  | { ok: false; conflict: true; freshEtag?: string }
  | { ok: false; conflict: false; error: ExecuteErrorCode };

interface Resolved {
  collectionId: string;
  transport: ReturnType<SyncDeps["transportFor"]>;
}

function resolve(deps: SyncDeps, settings: PluginSettings, plan: CommandPlan): Resolved | { error: ExecuteErrorCode } {
  const col = settings.collections.find((c) => sourceOf(c) === plan.target.source);
  if (!col) return { error: "collection-not-found" };
  const account = settings.accounts.find((a) => a.id === col.accountId);
  if (!account) return { error: "account-not-found" };
  if (!effectiveProfile(settings, col)) return { error: "profile-not-found" };
  const secret = deps.secrets.get(account.secretId);
  if (secret === null || secret === "") return { error: "no-secret" };
  const transport = deps.transportFor(account, secret);
  return { collectionId: col.id, transport };
}

/**
 * Fragt genau EIN Objekt frisch vom Server ab und speist es als gezielten
 * (Ein-Objekt-)Delta durch `applyDelta` — statt eines vollen Collection-Sync-Laufs
 * nach jedem Kommando. Fehlt das Objekt (404 → geloescht), wird es als `deleted`
 * behandelt; sonst als `changed`. Pläne werden ausgefuehrt, Zustand gespeichert.
 *
 * Robust gegen Fehler NACH dem bereits erfolgreichen Server-Schreiben (PUT/DELETE laufen
 * VOR `resyncObject`): ein nicht-404-GET-Fehler liefert `{ plans: [], error }` ohne zu werfen
 * und OHNE `state.snapshot.etags` anzufassen (Ruling Review-Runde 3, I1b — der frueher hier
 * aufgerufene `persistKnownEtag` schrieb den vom PUT/DELETE bestaetigten etag direkt in den
 * Snapshot, OHNE `state.objects`/die Notiz zu aktualisieren; der naechste echte Sync-Lauf haette
 * dann `etags[hp]` == Server-Etag gesehen und das Objekt faelschlich als "bereits synchron"
 * uebersprungen — ein staler lokaler Mirror waere dauerhaft versteckt geblieben, nie repariert.
 * Der alte Snapshot-Wert bleibt also stehen: der naechste Sync erkennt die Differenz und holt
 * das Objekt gezielt nach); ein Executor-Fehler bei einzelnen Notiz-Plaenen wird gesammelt,
 * und das betroffene Objekt bleibt aus demselben Grund auf dem alten Stand (`keepFailed`).
 */
export async function resyncObject(
  deps: SyncDeps,
  settings: PluginSettings,
  collectionId: string,
  href: string,
  claim?: { path: string; uid: string },
): Promise<{ plans: NotePlan[]; error?: string }> {
  const col = settings.collections.find((c) => c.id === collectionId);
  // Fix M7 (Review-Runde 3): fruehere Version gab hier `{ plans: [] }` OHNE `error` zurueck —
  // der Aufrufer (`executeCommandPlanLocked`) liest `!resync.error` als `resynced: true` und
  // haette einen fehlgeschlagenen Resync faelschlich als Erfolg gemeldet. Dieselben neutralen
  // Codes wie `ExecuteErrorCode` (`resolve()` oben) — `src/core/**` bleibt i18n-frei.
  if (!col) return { plans: [], error: "collection-not-found" };
  const account = settings.accounts.find((a) => a.id === col.accountId);
  const profile = effectiveProfile(settings, col);
  if (!account) return { plans: [], error: "account-not-found" };
  if (!profile) return { plans: [], error: "profile-not-found" };
  const secret = deps.secrets.get(account.secretId);
  if (secret === null || secret === "") return { plans: [], error: "no-secret" };
  const transport = deps.transportFor(account, secret);
  const source = sourceOf(col);
  const state = await deps.stateStore.load(source);
  const lookup = await deps.lookupFor(profile, claim ? [claim.path] : undefined);
  const resolveAttendee = deps.resolveAttendee?.();
  const now = deps.now();
  const hp = hrefPath(href);

  let deleted = false;
  let obj: { href: string; etag: string; data: string } | undefined;
  try {
    obj = await getObject(transport, href);
  } catch (e) {
    if (e instanceof DavError && e.status === 404) deleted = true;
    else return { plans: [], error: errorMessage(e) };
  }

  const etags = { ...state.snapshot.etags };
  if (deleted) delete etags[hp];
  else if (obj) etags[hp] = obj.etag;
  const snapshot = { ...state.snapshot, etags };

  const mode = col.pseudonymize ?? "off";
  const prot = await protectDelta({
    kind: profile.kind, mode, port: mode === "off" ? undefined : deps.protectPort?.(mode), prevEtags: state.snapshot.etags, interactive: false,
    delta: { changed: deleted || !obj ? [] : [obj], deleted: deleted ? [href] : [], outOfWindow: [], snapshot, strategy: "etag-diff", unchanged: false },
  });
  // Wartet das Objekt auf den Pseudonymizer, entsteht keine Notiz und der Zustand bleibt stehen: der nächste Abgleich holt es nach.
  if (prot.waiting.length > 0) return { plans: [], error: "pseudonymizer-waiting" };
  if (prot.errors.length > 0) return { plans: [], error: prot.errors.map((e) => e.message).join("; ") };
  const applyResult = applyDelta({
    profile,
    source,
    delta: prot.delta,
    ...(prot.protect.size > 0 ? { protect: prot.protect, protectRaw: prot.protectRaw } : {}),
    state,
    lookup,
    now,
    ...(resolveAttendee ? { resolveAttendee } : {}),
    ...(claim ? { claim } : {}),
    ...(profile.kind === "event" && col.expandSeries && !col.skipRecurring ? { expand: { range: windowFor(now, settings.sync.pastDays, settings.sync.futureDays) } } : {}),
  });

  // `emit("changed", …)` AUSSERHALB des try-Blocks — s. selber Kommentar in `service.ts`
  // (Fix-Runde 1, Punkt 1): ein werfender Listener darf nicht als Resync-Fehler dieses
  // Plans gezaehlt werden, obwohl `executor.execute(plan)` erfolgreich war.
  const execErrors: string[] = [];
  const failed = new Set<NotePlan>();
  for (const plan of applyResult.plans) {
    try {
      await deps.executor.execute(plan);
    } catch (e) {
      execErrors.push(errorMessage(e));
      failed.add(plan);
      continue;
    }
    deps.events?.emit("changed", { path: plan.path, op: plan.op, uid: plan.uid });
  }
  // Was nicht geschrieben wurde, gilt nicht als abgeglichen: das Objekt behaelt den alten etag, der naechste Sync holt es nach.
  await deps.stateStore.save(failed.size > 0 ? keepFailed(applyResult.state, state, state.snapshot.etags, applyResult, failed) : applyResult.state);

  return { plans: applyResult.plans, ...(execErrors.length > 0 ? { error: execErrors.join("; ") } : {}) };
}

/**
 * Fuehrt einen `CommandPlan` gegen den Server aus (PUT/DELETE mit If-Match /
 * If-None-Match) und synct das betroffene Objekt danach gezielt zurueck
 * (`resyncObject`) — statt eines vollen Sync-Laufs. Haelt `deps.busy` (vendor/code-kit/busy-guard.ts)
 * fuer die GESAMTE Dauer (PUT/DELETE + Resync) belegt — bidirektional mit `SyncService`
 * geteilt, ein laufender Sync-Lauf laesst ein Kommando also ebenfalls mit busy abbrechen.
 */
export async function executeCommandPlan(deps: SyncDeps, settings: PluginSettings, plan: CommandPlan): Promise<ExecuteResult> {
  if (!deps.busy.tryAcquire()) return { ok: false, conflict: false, error: "busy" };
  try {
    return await executeCommandPlanLocked(deps, settings, plan);
  } finally {
    deps.busy.release();
  }
}

export interface PlanOutcome { plan: CommandPlan; result: ExecuteResult }

/**
 * Fuehrt mehrere Plaene unter EINEM Busy-Guard aus.
 *
 * ⚠️ Warum das nicht einfach eine Schleife ueber `executeCommandPlan` ist: `busy.ts` haelt
 * bewusst KEINEN Reentrancy-Zaehler („ein einfacher gemeinsamer Zustand reicht"). Eine
 * Schleife ueber die oeffentliche Variante bekaeme ab dem zweiten Plan `busy` zurueck — bei
 * intakter API und ohne dass irgendjemand kollidiert. Der Fehler saehe aus wie ein
 * Nebenlaeufigkeitsproblem und waere in Wahrheit ein Eigentor.
 *
 * Umgekehrt darf der Guard auch nicht entfallen: sonst faehrt der Intervall-Sync zwischen
 * zwei Plaene und schreibt gegen dieselbe Collection.
 *
 * **Teilerfolg ist ein gueltiger Ausgang** — jeder Plan bekommt sein eigenes Ergebnis. Ein
 * KONFLIKT stoppt die uebrigen nicht (er betrifft genau ein Objekt), ein TRANSPORTFEHLER
 * schon: ist die Verbindung weg, kosten weitere Versuche nur Zeit, und der Aufrufer soll
 * sehen, wo der Lauf endete, statt eine Liste identischer Fehler zu bekommen.
 */
export async function executeCommandPlans(deps: SyncDeps, settings: PluginSettings, plans: CommandPlan[]): Promise<PlanOutcome[]> {
  if (plans.length === 0) return [];
  if (!deps.busy.tryAcquire()) {
    return plans.map((plan) => ({ plan, result: { ok: false, conflict: false, error: "busy" } }));
  }
  try {
    const out: PlanOutcome[] = [];
    for (const plan of plans) {
      const result = await executeCommandPlanLocked(deps, settings, plan);
      out.push({ plan, result });
      if (!result.ok && !result.conflict && result.error === "transport-error") break;
    }
    return out;
  } finally {
    deps.busy.release();
  }
}

/** Text, der zum Server geht: Platzhalter aus dem Pseudonymisieren werden vorher zurückgesetzt. Bleibt einer unauflösbar, wird nichts gesendet (ein Platzhalter im Adressbuch wäre ein Datenverlust beim Anbieter).
 *  Gilt in jeder Stellung, auch in „Aus“: eine Notiz kann aus einer früheren Stellung Platzhalter tragen (Neuaufbau übersprungen, Stellung gewechselt). Die Rücknahme läuft dann wie in „Verlangt“. */
export function releaseForServer(deps: SyncDeps, col: CollectionConfig | undefined, text: string): { ok: true; text: string } | { ok: false } {
  // Ohne Sammlung (Einladung eines verwaisten Ziels) gilt „Aus“: ein Text mit Platzhaltern geht nur zurückgesetzt hinaus.
  const mode = col?.pseudonymize ?? "off";
  if (mode === "off" && findPlaceholders(text).length === 0) return { ok: true, text };
  const port = deps.restorePort?.(mode === "off" ? "required" : mode);
  if (port === undefined) return findPlaceholders(text).length === 0 ? { ok: true, text } : { ok: false };
  const r = port(text);
  return r.kind === "release" ? { ok: true, text: unshapeAdr(r.text) } : { ok: false };
}

/** Der Plan, wie die Einladung ihn hinausschickt: Text UND Empfänger zurückgesetzt. `undefined`: etwas bleibt Platzhalter, dann geht nichts hinaus. */
export function releaseInvite(deps: SyncDeps, col: CollectionConfig | undefined, plan: CommandPlan): CommandPlan | undefined {
  if (!plan.invite) return undefined;
  const raw = releaseForServer(deps, col, plan.newRaw);
  if (!raw.ok) return undefined;
  const attendees: string[] = [];
  for (const address of plan.invite.attendees) {
    const released = releaseForServer(deps, col, address);
    if (!released.ok) return undefined;
    attendees.push(released.text);
  }
  return { ...plan, newRaw: raw.text, invite: { ...plan.invite, attendees } };
}

async function executeCommandPlanLocked(deps: SyncDeps, settings: PluginSettings, plan: CommandPlan): Promise<ExecuteResult> {
  const resolved = resolve(deps, settings, plan);
  if ("error" in resolved) return { ok: false, conflict: false, error: resolved.error };
  const { collectionId, transport } = resolved;
  const targetUid = "uid" in plan.target ? plan.target.uid : "";

  if (plan.delete) {
    let res;
    try {
      res = await deleteObject(transport, plan.hrefForPut, plan.etag ?? "");
    } catch {
      return { ok: false, conflict: false, error: "transport-error" };
    }
    if (!res.ok) {
      if (res.conflict) {
        const freshEtag = await headEtag(transport, plan.hrefForPut);
        return { ok: false, conflict: true, ...(freshEtag !== undefined ? { freshEtag } : {}) };
      }
      return { ok: false, conflict: false, error: "transport-error" };
    }
    const resync = await resyncObject(deps, settings, collectionId, plan.hrefForPut);
    return { ok: true, uid: targetUid, etag: res.etag, resynced: !resync.error, ...(resync.error ? { resyncError: resync.error } : {}) };
  }

  const putOpts = plan.createsNew ? { ifNoneMatch: true as const } : { ifMatch: plan.etag ?? "" };
  const col = settings.collections.find((c) => c.id === collectionId);
  const released = releaseForServer(deps, col, plan.newRaw);
  if (!released.ok) return { ok: false, conflict: false, error: "placeholder-unresolved" };
  let res;
  try {
    res = await putObject(transport, plan.hrefForPut, released.text, putOpts, plan.contentType);
  } catch {
    return { ok: false, conflict: false, error: "transport-error" };
  }
  if (!res.ok) {
    if (res.conflict) {
      const freshEtag = await headEtag(transport, plan.hrefForPut);
      return { ok: false, conflict: true, ...(freshEtag !== undefined ? { freshEtag } : {}) };
    }
    return { ok: false, conflict: false, error: "transport-error" };
  }

  // Bei einer Erstanlage aus einer Vault-Notiz bekommt der Resync gesagt, welche Notiz zu
  // der neuen UID gehoert — sie traegt sie ja noch nicht.
  const resync = await resyncObject(deps, settings, collectionId, plan.hrefForPut, plan.claimsNote);
  const uid = resync.plans[0]?.uid ?? targetUid;
  return { ok: true, uid, etag: res.etag, resynced: !resync.error, ...(resync.error ? { resyncError: resync.error } : {}) };
}
