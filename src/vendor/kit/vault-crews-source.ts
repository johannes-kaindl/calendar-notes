// vendored from obsidian-kit@0.171.1, src/pure/vault-crews-source.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/* VERTRAG v1, EINGEFROREN von Anfang an (Spec vault-crews „Plugin-API für vault-crews“, 2026-11-14, von Johannes freigegeben; Bau in Welle 40): `CrewsApiError`, `CrewInfo`, `CrewRunTicket`,
 * `CrewRunSummary`, `CrewRunProgress` und `VaultCrewsApi` gelten wie gebaut als Vertrag der Plugin-API v1; geändert werden sie nur ADDITIV oder als v2 mit Übergang (`apiVersion: 2`,
 * `isVaultCrewsApi` nimmt beide, das Kit bedient beide, bis das Plugin v1 abkündigt). Additiv heißt je Typ (dieselbe Tabelle wie bei `pseudonymizer-source.ts`, `filename-sanitizer-source.ts` und
 * `describe-provider.ts`): `CrewInfo`, `CrewRunSummary` und `CrewRunProgress` — ein neues OPTIONALES Feld ja, ein neues Pflichtfeld nein; `CrewRunStatus` und `CrewsApiErrorCode` — ein neuer Wert
 * ja, weil jeder Konsument einen unbekannten Wert behandeln muss (`handOverToCrew` meldet ihn als `failed`); `VaultCrewsApi` — eine neue OPTIONALE Methode ja (`isVaultCrewsApi` prüft nur die sechs
 * heutigen), eine neue Pflichtmethode, eine andere Rückgabe oder `apiVersion` ungleich 1 nein; `CrewsApiError` — ein neues optionales Feld ja. Ein neues PFLICHTfeld, ein entferntes, umbenanntes oder
 * umgetyptes Feld ist v2. Gehalten wird die Form von `tests/vault-crews-source.types.test.ts`: `npm run typecheck` bricht bei einer nicht additiven Änderung. */

/** Vertrag der Plugin-API v1 des Plugins `vault-crews`, so wie ein Nachbar-Plugin ihn braucht: Crews auflisten, eine Crew starten (mit oder ohne übergebene Notizen), Stand abfragen,
 *  auf das Ende warten, abbrechen, Ereignisse abonnieren. vault-crews besitzt den wiederholbaren Ablauf (Personas, Teams, `write_scope`, `allowed_actions`); wer unbeaufsichtigte
 *  Nacharbeit braucht, holt sie dort. Wer eine Notiz übergeben will, ruft nicht selbst, sondern `handOverToCrew` (`src/obsidian/crew-handover.ts`): dort stehen Schalter, Rückfall
 *  und die Aufteilung auf Pakete. Die Datei hat keinen Import und keinen `obsidian`-Import.
 *
 *  **Regeln des Vertrags:**
 *  - **`apiVersion`, nicht `version`.** Dasselbe `api`-Objekt trägt zusätzlich `version: 1`, `tools()` und `executeTool()` nach dem Kit-Vertrag `tool-provider` (Koda startet Crews darüber);
 *    `version` heißt dort „Vertrag aus der Bibliothek“, `apiVersion` bleibt der eigene Vertrag des Plugins (Kopf von `tool-provider.ts`, Punkt g; Entscheidung Johannes 2026-10-12). Das ist der
 *    einzige Unterschied zu den Verträgen von `filename-sanitizer` und `pseudonymizer`, deren `api` kein Anbieter ist, und er hat diesen Grund.
 *  - **Fehler sind Werte, keine Methode wirft** (`CrewsApiError`; wie `ApiError` der Nachbarn, mit `error` und `message`). Jede Methode prüft zuerst, ob das Plugin entladen ist (`unloaded`);
 *    `list` und `status` liefern dann leer. Ein vom Lauf selbst verweigerter Start (Endpunkt nicht erreichbar, Modell fehlt) ist kein Fehlerwert von `run`, sondern eine Zusammenfassung mit
 *    `status: "refused"` und `errorKind`.
 *  - **`run` kehrt zurück, sobald der Eintrag angenommen ist**, nicht erst am Ende des Laufs. Wer das Ende braucht, ruft `wait(ticket)` oder hört auf `finished`. Das Ticket vergibt die API; die
 *    Lauf-Id des Orchestrators entsteht erst beim Start und steht danach in der Zusammenfassung. `position: 0` heißt: läuft sofort. Es läuft genau ein Lauf; weitere Einträge warten in einer
 *    Schlange (höchstens `CREWS_QUEUE_LIMIT`, darüber `queue-full`), ein identischer wartender Eintrag (gleiche Crew, gleiche Pfade) bekommt das vorhandene Ticket.
 *  - **Jeder Lauf bekommt ein Ticket, gleich wie er gestartet wurde.** Seitenleiste, Befehl und Intervall-Takt tragen als `caller` ihre Herkunft (`vault-crews:panel`, `vault-crews:command`,
 *    `vault-crews:interval`); `status()`, `finished` und `progress` sprechen damit über alle Läufe.
 *  - **`run` nimmt genau drei Dinge:** Crew-Id, Notizpfade, Aufrufer. `write_scope`, erlaubte Aktionen, Schreiblimit, Sperrliste und Endpunkte kommen allein aus der Crew-Datei und den Einstellungen
 *    von vault-crews; kein Aufrufer erweitert den Schreibbereich. Eine übergebene Notiz außerhalb des `write_scope` wird gelesen, aber nicht beschrieben. Höchstens `CREWS_MAX_NOTES` Pfade je Aufruf.
 *    Der Name des Aufrufers geht nie in einen Prompt.
 *  - **`pending` ist für ein Ticket ein Endzustand:** eine Crew mit Vorschau legt ihre Aktionen dem Nutzer in der Seitenleiste von vault-crews vor; `wait` und `finished` melden `status: "pending"`,
 *    `writes: 0` und `planned`. Ob und wann der Nutzer anwendet, meldet die API in Version 1 nicht.
 *  - **Geprüft wird an der Datei, nicht am Zwischenstand:** `run` liest die eine Crew-Datei bei der Annahme frisch (`unknown-crew`, `crew-invalid`, `notes-not-accepted`, `notes-required`). Bis
 *    das Layout geladen ist, liefern `list()` und `tools()` leer; `run` wartet auf den ersten Aufbau der Liste, statt mit `unknown-crew` zu antworten.
 *  - Die Callbacks von `on` laufen in `try`; ein werfender Abonnent stört weder den Lauf noch andere. `errorKind` ist ein Code als Text, die Liste der Klassen ist nicht Teil des Vertrags.
 *  - Erweiterungen sind additiv und per Methoden-Prüfung erkennbar (Muster `modelList` im Endpunkt-Manager). Eine feste Zusage gibt es erst nach dem zweiten direkten Konsumenten.
 *
 *  @example
 *  isVaultCrewsApi({ apiVersion: 1, list() {}, status() {}, run() {}, wait() {}, abort() {}, on() {} }); // true */
export const VAULT_CREWS_PLUGIN_ID = "vault-crews";
export const VAULT_CREWS_API_VERSION = 1;
/** Höchstzahl der Notizpfade je `run`-Aufruf; mehr ist `invalid-input`. `handOverToCrew` teilt eine längere Liste in Pakete dieser Größe. */
export const CREWS_MAX_NOTES = 20;
/** Obergrenze der wartenden Einträge; darüber antwortet `run` mit `queue-full`. */
export const CREWS_QUEUE_LIMIT = 20;

export type CrewsApiErrorCode =
  | "invalid-input"        // caller fehlt oder ist leer, crewId kein Text, notes kein Feld aus Pfaden, mehr als CREWS_MAX_NOTES Pfade, ein Pfad verlässt den Vault
  | "unknown-crew"         // keine Crew mit dieser Id
  | "crew-invalid"         // die Crew-Datei hat einen Fehler
  | "notes-not-accepted"   // Notizen übergeben, die Crew nimmt keine an
  | "notes-required"       // die Crew erwartet Notizen, übergeben wurde keine
  | "queue-full"
  | "unknown-ticket"
  | "unloaded"             // das Plugin wurde entladen
  | "callback-failed";     // der Lauf oder Eintrag endete, seine Zusammenfassung ließ sich nicht bilden

/** Die Fehlerform der Nachbar-Verträge (`error` und `message`); `message` ist Anzeige für Protokoll und Notice, tragend ist `error`. */
export interface CrewsApiError { error: CrewsApiErrorCode; message: string }

export interface CrewInfo {
  id: string;
  name: string;
  description: string;
  /** Die Crew hat einen Collector `input.notes`. */
  acceptsNotes: boolean;
  /** Die Globs der Crew-Datei, zum Anzeigen; ob ein Pfad passt, prüft allein vault-crews beim Lauf. */
  writeScope: string[];
  /** Die Crew legt ihre Aktionen erst zur Freigabe vor. */
  review: boolean;
  /** `false`: die Crew-Datei hat einen Fehler (dann `acceptsNotes: false` und leerer `writeScope`). */
  valid: boolean;
}
/** `position` 0: läuft sofort; sonst die Stelle in der Schlange. */
export interface CrewRunTicket { ticket: string; position: number }
export type CrewRunStatus = "ok" | "partial" | "failed" | "aborted" | "refused" | "pending";
export interface CrewRunSummary {
  ticket: string;
  /** `null`, wenn der Eintrag die Schlange nie verlassen hat. */
  runId: string | null;
  crewId: string;
  caller: string;
  status: CrewRunStatus;
  writes: number;
  /** Bei `pending`: Zahl der Aktionen, die auf Freigabe warten; sonst 0. */
  planned: number;
  errorKind: string | null;
  durationS: number;
}
export interface CrewRunProgress { ticket: string; crewId: string; taskIndex: number; taskTotal: number }
/** Art einer Crew-Datei: ein Team (`teams/`) oder eine Persona (`agents/`). */
export type CrewFileKind = "team" | "agent";
/** Ergebnis von `validate`: `errors` sind Anzeigetexte in der Sprache der Oberfläche, je Zeile ein Feld. */
export interface CrewValidation { valid: boolean; errors: string[] }

export interface VaultCrewsApi {
  apiVersion: 1;
  list(): CrewInfo[];
  status(): { running: { ticket: string; crewId: string } | null; queued: number };
  run(crewId: string, opts: { caller: string; notes?: string[] }): Promise<CrewRunTicket | CrewsApiError>;
  wait(ticket: string): Promise<CrewRunSummary | CrewsApiError>;
  abort(ticket: string): Promise<{ aborted: boolean } | CrewsApiError>;
  on(event: "finished", cb: (summary: CrewRunSummary) => void): () => void;
  on(event: "progress", cb: (progress: CrewRunProgress) => void): () => void;
  /** Additiv (optional, vor dem Aufruf prüfen): prüft den Text einer Crew-Datei wie der Lauf, ohne ihn zu schreiben. `path` ist der Zielpfad im Crew-Ordner und nennt die Fehlerstelle. */
  validate?(file: { kind: CrewFileKind; path: string; content: string }): Promise<CrewValidation | CrewsApiError>;
  /** Additiv: Vorlage für eine neue Crew-Datei (Text samt Frontmatter); die Team-Vorlage nennt die Persona der Agenten-Vorlage. */
  template?(kind: CrewFileKind, lang?: "de" | "en"): string;
  /** Additiv: welche Art Crew-Datei an diesem Vault-Pfad liegt oder läge (Crew-Ordner aus den Einstellungen, `teams/` oder `agents/` darin), `null` für jeden anderen Pfad. Die Datei muss nicht
   *  existieren, ihr Inhalt zählt nicht. Fehlt die Methode (ältere Version), heißt das „unbekannt“, nicht „keine Crew-Datei“: Der Aufrufer prüft dann nichts; ein Wurf zählt wie `null`. */
  crewFileKind?(path: string): CrewFileKind | null;
}

const METHODS = ["list", "status", "run", "wait", "abort", "on"] as const;

/** Form-Prüfung statt Vertrauen: ein Fremdplugin bekommt kein TS-Vertrauen geschenkt. Streng mit `apiVersion === 1`; die Methoden von `tool-provider` (`tools`, `executeTool`) gehören nicht dazu. */
export function isVaultCrewsApi(x: unknown): x is VaultCrewsApi {
  if (x === null || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  if (o.apiVersion !== VAULT_CREWS_API_VERSION) return false;
  return METHODS.every((m) => typeof o[m] === "function");
}
