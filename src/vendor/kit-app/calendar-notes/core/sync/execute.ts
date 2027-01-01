// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/sync/execute.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { CommandPlan } from "../commands/types";
import { deleteObject, getObject, headEtag, putObject } from "../dav/client";
import { DavError } from "../dav/types";
import { hrefPath } from "../dav/url";
import { REWRITE } from "../ical";
import { applyDelta } from "../mirror/apply";
import { protectDelta } from "../transform/protect-delta";
import type { NotePlan } from "../mirror/plan";
import { stampRead } from "./filter";
import type { HandValueMode } from "../mirror/hand-value";
import { askedCount, loudPlaces, notifyHandValues, undecidedIn } from "./hand-report";
import { keepFailed } from "./keep-failed";
import { windowFor } from "../mirror/window";
import { effectiveProfile, sourceOf, type PluginSettings } from "../settings";
import type { RestorePort, SyncDeps } from "./types";
import { errorMessage } from "../../../../code-kit/error-message";
import type { CollectionState } from "../state/collection-state";
import { findPlaceholders } from "../../../../code-kit/placeholder";
import type { CollectionConfig } from "../settings";
import { bytesDamaged, foldLines, mapRawValues, openBreaks, PLACEHOLDER_ANYWHERE, PLACEHOLDER_FIELD_WORD, PLACEHOLDER_ID, rewrittenRaw, strandedAdr, unfoldLines, unshapeAdr } from "../../../../kit/vcard-raw-shape";

/** Neutrale Fehlercodes statt deutschsprachiger Strings (`src/core/**` bleibt i18n-frei) —
 *  die Obsidian-Schicht uebersetzt ueber `execute.error.<code>` (s. `obsidian/execute-i18n.ts`). */
export type ExecuteErrorCode = "collection-not-found" | "account-not-found" | "profile-not-found" | "no-secret" | "busy" | "transport-error" | "placeholder-unresolved" | "pseudonymizer-waiting";

export type ExecuteResult =
  | { ok: true; uid: string; etag: string | null; resynced: boolean; resyncError?: string }
  | { ok: false; conflict: true; freshEtag?: string }
  | { ok: false; conflict: false; error: ExecuteErrorCode };

interface Resolved {
  collectionId: string;
  transport: ReturnType<SyncDeps["transportFor"]>;
}

function accountNow(deps: SyncDeps, account: PluginSettings["accounts"][number]): PluginSettings["accounts"][number] {
  return deps.settings().accounts.find((a) => a.id === account.id) ?? account;
}

function resolve(deps: SyncDeps, settings: PluginSettings, plan: CommandPlan): Resolved | { error: ExecuteErrorCode } {
  const col = settings.collections.find((c) => sourceOf(c) === plan.target.source);
  if (!col) return { error: "collection-not-found" };
  const account = settings.accounts.find((a) => a.id === col.accountId);
  if (!account) return { error: "account-not-found" };
  if (!effectiveProfile(settings, col)) return { error: "profile-not-found" };
  // Passwort und Server immer aus demselben, jetzigen Stand: `settings` ist der Stand vom Beginn des Stapels, inzwischen kann ein Passwort für einen anderen Server eingegeben sein.
  const current = accountNow(deps, account);
  const secret = deps.secrets.get(current.secretId);
  if (secret === null || secret === "") return { error: "no-secret" };
  const transport = deps.transportFor(current, secret);
  return { collectionId: col.id, transport };
}

/**
 * Was beim Senden übersprungen wurde, überschreibt der Nachzug nicht: die Schlüssel fallen aus den Plänen, und ihr Stand
 * (`written`) bleibt der alte, damit sie weiter als Handänderung gelten.
 */
function keepUnsent(result: ReturnType<typeof applyDelta>, before: CollectionState, keep: string[]): void {
  for (const plan of result.plans) {
    if (plan.op !== "update") continue;
    for (const k of keep) { delete plan.set[k]; delete plan.seen?.[k]; }
    plan.unset = plan.unset.filter((k) => !keep.includes(k));
    const hp = result.origin.get(plan);
    const rid = plan.recurrenceId ?? "";
    const old = hp === undefined ? undefined : before.objects[hp]?.notes[rid]?.written;
    const next = hp === undefined ? undefined : result.state.objects[hp]?.notes[rid];
    if (!old || !next) continue;
    for (const k of keep) if (Object.hasOwn(old, k)) next.written[k] = old[k]!;
  }
}

export interface ResyncOptions {
  /** Die Vault-Notiz, zu der die gerade angelegte UID gehört. */
  claim?: { path: string; uid: string };
  /** Nicht gesendete Felder, die der Nachzug nicht überschreibt. */
  keep?: string[];
  targetSource?: string;
  /** `server`: der Nutzer hat für diese Notiz den Serverstand gewählt, er ersetzt jeden Handwert. Sonst gilt die Einstellung. */
  handValues?: HandValueMode;
  /** Der Nachzug folgt auf ein Kommando, das dieses Objekt gerade geändert hat. */
  commanded?: boolean;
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
  opts: ResyncOptions = {},
): Promise<{ plans: NotePlan[]; error?: string }> {
  const { claim, keep = [], targetSource, handValues = settings.sync.handValues, commanded } = opts;
  const col = settings.collections.find((c) => c.id === collectionId && (targetSource === undefined || sourceOf(c) === targetSource));
  // Fix M7 (Review-Runde 3): fruehere Version gab hier `{ plans: [] }` OHNE `error` zurueck —
  // der Aufrufer (`executeCommandPlanLocked`) liest `!resync.error` als `resynced: true` und
  // haette einen fehlgeschlagenen Resync faelschlich als Erfolg gemeldet. Dieselben neutralen
  // Codes wie `ExecuteErrorCode` (`resolve()` oben) — `src/core/**` bleibt i18n-frei.
  if (!col) return { plans: [], error: "collection-not-found" };
  const account = settings.accounts.find((a) => a.id === col.accountId);
  const profile = effectiveProfile(settings, col);
  if (!account) return { plans: [], error: "account-not-found" };
  if (!profile) return { plans: [], error: "profile-not-found" };
  const current = accountNow(deps, account);
  const secret = deps.secrets.get(current.secretId);
  if (secret === null || secret === "") return { plans: [], error: "no-secret" };
  const transport = deps.transportFor(current, secret);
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
    handValues,
    ...(commanded ? { commanded } : {}),
    ...(profile.kind === "event" && col.expandSeries && !col.skipRecurring ? { expand: { range: windowFor(now, settings.sync.pastDays, settings.sync.futureDays) } } : {}),
  });

  // `emit("changed", …)` AUSSERHALB des try-Blocks — s. selber Kommentar in `service.ts`
  // (Fix-Runde 1, Punkt 1): ein werfender Listener darf nicht als Resync-Fehler dieses
  // Plans gezaehlt werden, obwohl `executor.execute(plan)` erfolgreich war.
  if (keep.length > 0) keepUnsent(applyResult, state, keep);
  const execErrors: string[] = [];
  const failed = new Set<NotePlan>();
  for (const plan of applyResult.plans) {
    try {
      await deps.executor.execute(plan, profile);
    } catch (e) {
      execErrors.push(errorMessage(e));
      failed.add(plan);
      continue;
    }
    deps.events?.emit("changed", { path: plan.path, op: plan.op, uid: plan.uid });
  }
  // Was nicht geschrieben wurde, gilt nicht als abgeglichen: das Objekt behaelt den alten etag, der naechste Sync holt es nach.
  const next = failed.size > 0 ? keepFailed(applyResult.state, state, state.snapshot.etags, applyResult, failed) : applyResult.state;
  await deps.stateStore.save(stampRead(next, state, mode));
  // Dieselbe Meldung wie nach einem Lauf; wer für diese Notiz gerade selbst „Server gewinnt“ gewählt hat, weiß es schon.
  const done = applyResult.plans.filter((p) => !failed.has(p));
  if (opts.handValues !== "server") notifyHandValues(deps.notify, loudPlaces(done), askedCount(done), undecidedIn(done));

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

type Released = { ok: true; text: string } | { ok: false };
/** Maskiert einen eingesetzten Wert. `at`: wo sein Platzhalter im übergebenen Text beginnt. */
type InsertMask = (value: string, holder: string, at: number) => string;
const EDGE = /[`#$%<>[\]!_~|]/;

const ANY_PLACEHOLDER = new RegExp(PLACEHOLDER_ANYWHERE, "gi");

/** Setzt Platzhalter zurück, an denen links oder rechts ein Wort klebt („Person_…s Geburtstag“, „Musterweg 12½“, „müller@example.org“): die Erkennung setzt sie selbst an solche Stellen, `findPlaceholders`
 *  liest sie dort nicht. Ersetzt wird nur, was der Pseudonymizer kennt; eine Kennung hat immer zehn Zeichen, ist also nie der Anfang einer längeren. */
function revealGlued(text: string, restore: (raw: string) => string | undefined, mask: InsertMask): { text: string; moved: { from: number; by: number }[] } {
  let clean: Set<number> | undefined;
  let out = "";
  let done = 0;
  /** Ab wo im neuen Text eine Stelle um wie viel verschoben ist. */
  const moved: { from: number; by: number }[] = [];
  ANY_PLACEHOLDER.lastIndex = 0;
  for (let m = ANY_PLACEHOLDER.exec(text); m !== null; m = ANY_PLACEHOLDER.exec(text)) {
    clean ??= new Set(findPlaceholders(text).map((p) => p.start));
    if (clean.has(m.index)) continue;
    // „_20“ vor weiteren Ziffern („_2026“) ist keine Nummer des Platzhalters; „_15“ vor „Uhr“ ist nur dann eine, wenn der Pseudonymizer sie kennt.
    const short = m[1] === undefined ? m[0] : m[0].slice(0, -m[1].length);
    let raw = m[1] !== undefined && /\d/.test(text.charAt(m.index + m[0].length)) ? short : m[0];
    let value = restore(raw);
    if ((value === undefined || value === raw) && raw !== short) value = restore(raw = short);
    if (value === undefined || value === raw) { ANY_PLACEHOLDER.lastIndex = m.index + 1; continue; }
    out += text.slice(done, m.index) + mask(value, raw, m.index);
    done = m.index + raw.length;
    moved.push({ from: out.length, by: done - out.length });
    ANY_PLACEHOLDER.lastIndex = done;
  }
  return { text: out + text.slice(done), moved };
}

/** Fragt den Rückweg; „Aus“ läuft dabei wie „Verlangt“. */
function askBack(deps: SyncDeps, col: CollectionConfig | undefined, text: string): ReturnType<RestorePort> | undefined {
  const mode = col?.pseudonymize ?? "off";
  return deps.restorePort?.(mode === "off" ? "required" : mode)(text);
}

/** Setzt die Platzhalter EINES Textes zurück (ein Feldwert, eine Adresse; nicht der Rohtext, dafür `revealRaw`). Bleibt einer unauflösbar, ist das Ergebnis `ok: false`.
 *  Gilt in jeder Stellung, auch in „Aus“: eine Notiz kann aus einer früheren Stellung Platzhalter tragen (Neuaufbau übersprungen, Stellung gewechselt). Die Rücknahme läuft dann wie in „Verlangt“.
 *  Ohne Sammlung (Einladung eines verwaisten Ziels) gilt „Aus“. `mask` maskiert jeden eingesetzten Wert, wenn der Text ein Stück Rohtext ist. */
export function revealText(deps: SyncDeps, col: CollectionConfig | undefined, text: string, mask?: InsertMask): Released {
  const restore = (t: string): string | undefined => { const r = askBack(deps, col, t); return r?.kind === "release" ? r.text : undefined; };
  const insert: InsertMask = mask ?? ((v) => v);
  const { text: free, moved } = revealGlued(text, restore, insert);
  const found = findPlaceholders(free);
  if (found.length === 0) return { ok: true, text: free };
  const whole = restore(free);
  if (whole === undefined) return { ok: false };
  const separators = (t: string): string => t.replace(/[^\\,;]/g, "");
  // Kommt kein Trennzeichen dazu und steht an keinem Platzhalter ein Zeichen, das ein Wert selbst mitbringen kann (`#Muster`), gibt es nichts zu maskieren.
  if (separators(whole) === separators(free) && (mask === undefined || !found.some((p) => EDGE.test(free.charAt(p.start - 1)) || EDGE.test(free.charAt(p.end))))) return { ok: true, text: whole };
  let out = "";
  let done = 0;
  let shift = 0;
  let next = 0;
  for (const p of found) {
    const value = restore(p.raw);
    if (value === undefined) return { ok: false };
    for (let m = moved[next]; m !== undefined && m.from <= p.start; m = moved[++next]) shift = m.by;
    out += free.slice(done, p.start) + insert(value, p.raw, p.start + shift);
    done = p.start + p.raw.length;
  }
  return { ok: true, text: out + free.slice(done) };
}

/** Wie `revealText` für den Rohtext eines Objekts. Gelesen wird entfaltet, je Parameter und Wert, mit echten Umbrüchen: eine Faltung mitten im Platzhalter und das `n` von `\n` davor verdeckten ihn sonst, und ein
 *  Name mit Komma oder Doppelpunkt stünde ohne Anführungszeichen im Parameter. Ohne Platzhalter kommt der Text zurück, wie er war. `stored`: der gespeicherte Rohtext, aus dem `raw` entstand; eine Zeile,
 *  die dort schon so steht, bekommt ihren Wert wörtlich zurück, eine von einem Befehl geschriebene maskiert. Ohne Angabe ist `raw` selbst der gespeicherte. */
export function revealRaw(deps: SyncDeps, col: CollectionConfig | undefined, raw: string, stored = raw): Released {
  const flat = unfoldLines(raw);
  const lines = mapRawValues(flat, (value, mask) => { const r = revealText(deps, col, value, mask); return r.ok ? r.text : undefined; }, unfoldLines(stored));
  if (lines === undefined) return { ok: false };
  const text = unshapeAdr(lines);
  if (strandedAdr(text)) return { ok: false };
  return { ok: true, text: text === flat ? raw : foldLines(text) };
}

const LOOKALIKE = `(?:person|organisation|${PLACEHOLDER_FIELD_WORD})_(${PLACEHOLDER_ID})`;
const GLUED = new RegExp(`([\\p{L}\\p{N}_])(?=${LOOKALIKE})`, "giu");
/** Jede Stelle, auch überlappend: `address` besteht selbst aus Zeichen einer Kennung. */
const ANYWHERE = new RegExp(`(?=(${LOOKALIKE}))`, "giu");

/** Ob in `text` nach `revealText` noch etwas steht, das ein Platzhalter ist oder wie einer aussieht, auch wenn davor oder dahinter etwas klebt. Geklebte Wörter wie „Email_abgesendet“ oder
 *  „Rechnungsnummer_2026041234“ sind keine: eine Kennung hat Ziffern und Buchstaben. Klebt nur dahinter etwas, hält der Text dort an, wo pseudonymisiert wird, und überall bei `Person_` und
 *  `Organisation_` in der Schreibweise des Pseudonymizers. Ausgenommen ist eine längere Kennung, deren Rest noch eine Ziffer trägt (ein Link mit „mail_5f3a9c2b1d8e…“, „Auftragsnummer_A2026123456.pdf“), wenn
 *  der Pseudonymizer bereit ist und sie nicht kennt. Grenze: Fehlt auf diesem Gerät noch die Tabelle eines anderen, geht so auch ein echter Platzhalter mit angeklebter Ziffer hinaus („Telefon_…2“). */
function looksReplaced(deps: SyncDeps, col: CollectionConfig | undefined, text: string): boolean {
  const mixed = (id: string): boolean => /\d/.test(id) && /[a-z]/i.test(id);
  if (findPlaceholders(text).length > 0 || findPlaceholders(text.replace(GLUED, "$1 ")).some((p) => mixed(p.id))) return true;
  const on = (col?.pseudonymize ?? "off") !== "off";
  return [...text.matchAll(ANYWHERE)].some((m) => {
    const [, whole = "", id = ""] = m;
    if (!mixed(id)) return false;
    if (/^(?:Person|Organisation)_[0-9a-z]+$/.test(whole)) return true;
    if (!on) return false;
    if (!/^[\p{L}\p{N}_]*[0-9]/u.test(text.slice(m.index + whole.length))) return true;
    const r = askBack(deps, col, whole);
    return r?.kind !== "hold" || r.reason !== "unknown";
  });
}

/** Text, der zum Server geht: Platzhalter aus dem Pseudonymisieren werden vorher zurückgesetzt. Bleibt einer stehen, wird nichts gesendet (ein Platzhalter im Adressbuch wäre ein Datenverlust beim Anbieter);
 *  das gilt auch für den Platzhalter einer vergessenen Person und für alles, was nur so aussieht. */
export function releaseForServer(deps: SyncDeps, col: CollectionConfig | undefined, text: string): Released {
  const r = revealText(deps, col, text);
  return r.ok && !looksReplaced(deps, col, r.text) ? r : { ok: false };
}

/** `releaseForServer` für den Rohtext eines Objekts. `stored`: siehe `revealRaw`; ohne Angabe gilt jede Zeile als neu geschrieben. */
export function releaseRawForServer(deps: SyncDeps, col: CollectionConfig | undefined, raw: string, stored = ""): Released {
  if (bytesDamaged(raw)) return { ok: false }; // das Foto käme mit anderen Bytes an; der nächste Abgleich holt es neu (`healBytes`)
  // Auch eine Zeile, die nur `ical.js` in anderer Schreibweise zurückgab, hat niemand geschrieben: ihr Wert kommt wörtlich zurück, sonst würde aus zwei Einträgen einer Liste einer.
  const r = revealRaw(deps, col, raw, stored === "" ? "" : `${stored}\n${rewrittenRaw(stored, REWRITE)}`);
  return r.ok && !looksReplaced(deps, col, openBreaks(unfoldLines(r.text))) ? r : { ok: false };
}

/** Der Plan, wie die Einladung ihn hinausschickt: Text UND Empfänger zurückgesetzt. `undefined`: etwas bleibt Platzhalter, dann geht nichts hinaus. */
export function releaseInvite(deps: SyncDeps, col: CollectionConfig | undefined, plan: CommandPlan): CommandPlan | undefined {
  if (!plan.invite) return undefined;
  const raw = releaseRawForServer(deps, col, plan.newRaw, plan.fromRaw);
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
    const resync = await resyncObject(deps, settings, collectionId, plan.hrefForPut, { targetSource: plan.target.source });
    return { ok: true, uid: targetUid, etag: res.etag, resynced: !resync.error, ...(resync.error ? { resyncError: resync.error } : {}) };
  }

  const putOpts = plan.createsNew ? { ifNoneMatch: true as const } : { ifMatch: plan.etag ?? "" };
  const col = settings.collections.find((c) => sourceOf(c) === plan.target.source);
  const released = releaseRawForServer(deps, col, plan.newRaw, plan.fromRaw);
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
  const resync = await resyncObject(deps, settings, collectionId, plan.hrefForPut, { commanded: true, targetSource: plan.target.source, ...(plan.claimsNote ? { claim: plan.claimsNote } : {}), ...(plan.keep ? { keep: plan.keep } : {}) });
  const uid = resync.plans[0]?.uid ?? targetUid;
  return { ok: true, uid, etag: res.etag, resynced: !resync.error, ...(resync.error ? { resyncError: resync.error } : {}) };
}
