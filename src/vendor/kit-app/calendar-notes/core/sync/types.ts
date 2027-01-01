// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/sync/types.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { NotePlan } from "../mirror/plan";
import type { NoteLookup } from "../mirror/apply";
import type { MappingProfile } from "../mirror/profile";
import type { AttendeeResolver } from "../mirror/fields";
import type { RunInfo } from "../state/collection-state";
import type { CollectionState } from "../state/collection-state";
import type { Account, PluginSettings } from "../settings";
import type { Transport } from "../dav/types";
import type { BusyGuard } from "../../../../code-kit/busy-guard";
import type { SyncEmitter } from "./events";
import type { ProtectPort } from "../transform/protect-data";
import type { PseudonymizeMode } from "../../../../kit/pseudonymize-mode";

/** Strukturelle Verträge, die der SyncService konsumiert — src/core/** bleibt damit
 *  obsidian-/node-/DOM-frei (check:pure), waehrend src/obsidian/* konkrete
 *  Implementierungen liefert, die diese Interfaces ERFUELLEN statt sie zu importieren.
 *  Die konkreten Klassen (`MemorySecretStore`, `obsidianSecretStore`, `MemoryStateStore`,
 *  `adapterStateStore`, `vaultPlanExecutor`) leben weiterhin in `src/obsidian/*` und
 *  re-exportieren die hier definierten Typen — Importe bleiben so einseitig
 *  (obsidian → core, nie core → obsidian). */

export interface Notifier {
  info(msg: string): void;
  warn(msg: string): void;
  /** Strukturierter Ruf statt eines fertig formatierten Strings: `src/core/**` darf keine
   *  deutschsprachigen Literale enthalten (kein i18n-Import, `check:pure`). Der Aufrufer
   *  (`plugin-host.ts`) formatiert. Genannt werden Notiz und Feldname, nie ein Wert. `undecided`: bei manchen davon steht nicht fest, ob der Wert
   *  von Hand kam; das Fenster der Entscheidungen führt sie auf. */
  handEdited(places: { path: string; keys: string[] }[], undecided?: boolean): void;
  /** Nach einem Neuaufbau unter Pseudonymisierung: von Hand geänderte Felder, die im Klartext stehen bleiben. */
  handPlain?(places: { path: string; keys: string[] }[]): void;
  /** Neue offene Entscheidungen (Anzahl der Felder); ein Lauf im Hintergrund meldet nur, das Fenster öffnet der Nutzer. */
  decisions?(count: number): void;
  /** Einträge, die auf den Pseudonymizer warten: nach jedem Abgleich von Hand, sonst nur, wenn neue dazukamen, denen eine Entscheidung fehlt. */
  waiting?(count: number): void;
}

export interface SecretStore {
  get(id: string): string | null;
  set(id: string, value: string): void; // wirft, wenn Ruecklesen fehlschlaegt
  has(id: string): boolean;
}

export interface StateStore {
  load(source: string): Promise<CollectionState>;
  save(state: CollectionState): Promise<void>;
  remove(source: string): Promise<void>;
}

export interface PlanExecutor {
  execute(plan: NotePlan, profile: MappingProfile): Promise<void>;
}

export interface SyncDeps {
  settings(): PluginSettings;
  saveSettings(s: PluginSettings): Promise<void>; // ctag/syncToken je Collection zurueckschreiben
  secrets: SecretStore;
  stateStore: StateStore;
  transportFor(account: Account, password: string): Transport;
  /**
   * `NoteLookup` fuer dieses Profil, bereits geprimt (Index-Pfade + State-Pfade).
   *
   * `extraPaths` primt zusaetzliche Notizen, die in beiden Quellen NICHT vorkommen — der Fall
   * ist eine im Vault entstandene Aufgabe, die gerade erst auf den Server geschrieben wurde:
   * sie traegt noch keine `dav_uid`, steht also in keinem Index und in keinem State. Ohne sie
   * hier zu nennen, liefert `byPath` fuer sie `undefined` (bewusst — s. `VaultNoteLookup`),
   * und `CommandPlan.claimsNote` liefe ins Leere.
   */
  lookupFor(profile: MappingProfile, extraPaths?: string[]): Promise<NoteLookup>;
  executor: PlanExecutor;
  /** Stellt fremden Text in den vorhandenen Notizen ruhig (`quietZone`), gleich aus welcher Sammlung: auch vergangene Termine und Notizen, deren Eintrag oder Sammlung es nicht mehr gibt. Braucht keinen Server und
   *  fasst kein Feld an. `false`: eine Notiz ließ sich nicht schreiben, der nächste Lauf versucht es noch einmal. */
  quietNotes?(profile: MappingProfile): Promise<boolean>;
  notify: Notifier;
  now(): Date;
  resolveAttendee?(): AttendeeResolver | undefined; // aus Kontakt-Index (E-Mail -> Pfad)
  /** Bidirektionaler Busy-Guard (vendor/code-kit/busy-guard.ts), geteilt zwischen `SyncService` und
   *  `executeCommandPlan` — egal wer zuerst `tryAcquire()`, die andere Seite sieht `isBusy()`
   *  und bricht busy ab, statt gleichzeitig gegen dasselbe Objekt zu schreiben. */
  busy: BusyGuard;
  /** Optional (Task 7, Spec §5b): `synced`/`changed`-Events fuer die Plugin-API. Optional,
   *  damit bestehende Tests/Fakes ohne Emitter weiterlaufen — `?.emit(...)` ist dann ein No-op. */
  events?: SyncEmitter;
  /** Der Weg zum Pseudonymizer für den Schalter einer Sammlung (die obsidian-Schicht bindet ihn an `pseudonymizeFor(app, mode, req)`). Fehlt er bei gesetztem Schalter, wartet jedes Objekt: nie Klartext. */
  protectPort?(mode: PseudonymizeMode): ProtectPort;
  /** Der Rückweg: setzt Platzhalter in Text, der zum Server geht, auf den Klartext zurück (die obsidian-Schicht bindet `restoreFor`). `hold`: nichts senden. Fehlt der Port bei gesetztem Schalter, gilt jeder Platzhalter im Text als unauflösbar. */
  restorePort?(mode: PseudonymizeMode): RestorePort;
}

/** `reason: "unknown"`: der Pseudonymizer ist bereit und kennt den Platzhalter nicht. Ohne `reason` gilt der Rückweg als nicht bereit. */
export type RestorePort = (text: string) => { kind: "release"; text: string } | { kind: "hold"; reason?: string; unknown: string[]; message: string };

export interface CollectionRunResult {
  collectionId: string;
  ok: boolean;
  dryRun: boolean;
  plans: NotePlan[];
  counts: RunInfo["counts"];
  composition?: RunInfo["composition"];
  error?: string;
  /** Objekte, die auf den Pseudonymizer warten (nichts geschrieben, der nächste Abgleich holt sie nach), und Objekte, die im Klartext weiterliefen („Wenn verfügbar“ ohne Plugin). */
  waiting?: { href: string; reason: string }[];
  /** Seit dem letzten Lauf kamen Einträge dazu, denen eine Entscheidung fehlt; von selbst fragt kein Lauf danach. */
  newUndecided?: true;
  plainCount?: number;
  handEdited: { path: string; keys: string[] }[];
  /** Aus `handEdited`: nur Felder, die überschrieben, am Server entfernt oder ohne Vergleichswert behalten wurden. Nur sie werden gemeldet; fehlt es, alle. */
  handEditedLoud?: { path: string; keys: string[] }[];
  /** Neue offene Entscheidungen dieses Laufs (Anzahl der Felder); bei einer Vorschau die, die entstünden. */
  asked?: number;
  /** Neuaufbau unter Pseudonymisierung: Handwerte, die im Klartext stehen bleiben. */
  handPlain?: { path: string; keys: string[] }[];
  /** Unter den gemeldeten Handwerten sind solche ungewisser Herkunft. */
  undecided?: boolean;
  strategy?: string;
  skippedReason?: "disabled" | "no-secret" | "no-profile" | "busy" | "unsupported-components";
}

export interface RunResult {
  startedAt: string;
  finishedAt: string;
  collections: CollectionRunResult[];
}
