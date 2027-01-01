// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/settings.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { isPseudonymizeMode, type PseudonymizeMode } from "../../../kit/pseudonymize-mode";
import { defaultContactProfile, defaultEventProfile, defaultTodoProfile, validateProfile, type MappingProfile, type ProfileKind } from "./mirror/profile";
import { HAND_VALUE_MODES, type HandValueMode } from "./mirror/hand-value";
import type { SchedulingInfo } from "./dav/scheduling";
import type { SecretStore } from "./sync/types";
import { clampFloatField, isPlainObject, oneOf, validateSettings } from "../../../code-kit/settings_schema";

export interface Account {
  id: string;
  name: string;
  baseUrl: string;
  username: string;
  /** Passwort auch über unverschlüsseltes http an fremde Rechner schicken (Heimnetz); fehlt = aus. */
  allowInsecureHttp?: boolean;
  secretId: string;
  /** Die frueher verknuepfte Kennung, aus der der Eintrag uebernommen wurde (`adoptLinkedSecret`); gilt fuer weitere Geraete. */
  previousSecretId?: string;
  principal?: string;
  calendarHome?: string;
  addressbookHome?: string;
  scheduling?: SchedulingInfo;
  /** Server (`URL.host`) neben dem der `baseUrl`, an die das Passwort gehen darf: beim Einrichten gelernt, bei Bestandskonten
   *  einmalig aus den gespeicherten Adressen gefüllt. `[]` = keine; fehlt = noch nicht bestimmt. */
  hosts?: string[];
}

export interface CollectionConfig {
  id: string;
  accountId: string;
  href: string;
  kind: "calendar" | "addressbook";
  displayName: string;
  enabled: boolean;
  profileId: string;
  folderOverride?: string;
  /** Import-Filter, nur Termine: Serientermine auslassen. Fehlt = nein. */
  skipRecurring?: boolean;
  /** Import-Filter, nur Termine: Titelmuster (Teiltext, mit `*` ganzer Titel). Fehlt = keine. */
  skipTitles?: string[];
  /** Nur Termine: jede Serie als eine Notiz je Vorkommen im Abgleich-Zeitraum. Fehlt = aus (eine Notiz je Serie). */
  expandSeries?: boolean;
  /** Pseudonymisieren beim Eintreffen (Welle 48): fehlt der Schlüssel, gilt „off“. Nur Termine und Kontakte, nicht Aufgaben. */
  pseudonymize?: PseudonymizeMode;
  readOnly: boolean;
  /** `supported-calendar-component-set` des Servers (z. B. `["VEVENT"]`, `["VTODO"]`).
   *  Fehlt, wenn der Server nichts sagt — dann wird nichts angenommen. */
  components?: string[];
  ctag?: string;
  syncToken?: string;
}

/**
 * Passt diese Sammlung zu einem Profil dieser Sorte? Nur `supported-calendar-component-set`
 * beantwortet das fuer Kalender — die Ressourcentyp-Angabe (`<c:calendar/>`) tut es NICHT:
 * mailbox.org fuehrt VEVENT und VTODO in getrennten Collections, die beide `calendar` sind
 * (Befund Vault-Cockpit `_Intern/dav-befund-mailbox-org.md`, Punkt 3).
 *
 * Sagt der Server nichts (Feld fehlt — Radicale etwa liefert es nicht zwingend), wird nichts
 * angenommen und die Paarung gilt als moeglich.
 *
 * Gefragt wird nach der PAARUNG, nicht nach der Sammlung allein: eine Aufgaben-Sammlung ist
 * nicht "unbrauchbar", sie passt nur nicht zu einem Termin-Profil. Liegt hier und nicht im Sync,
 * weil die Einstellungen dieselbe Frage beantworten muessen — ein Nutzer, dem die Zeile nichts
 * sagt, aktiviert sie und wartet auf einen Lauf, der wortlos uebersprungen wird.
 */
export function collectionSupports(col: CollectionConfig, kind: ProfileKind): boolean {
  if (kind === "contact") return col.kind === "addressbook";
  if (col.kind !== "calendar") return false;
  if (!col.components?.length) return true;
  const want = kind === "event" ? "VEVENT" : "VTODO";
  return col.components.some((c) => c.toUpperCase() === want);
}

export interface SyncSettings {
  intervalMinutes: number;
  mobileIntervalMinutes: number;
  pastDays: number;
  futureDays: number;
  startupDelaySeconds: number;
  requestTimeoutMs: number;
  batchSize: number;
  /** Was mit von Hand geänderten Werten geschieht, wenn der Abgleich sie überschreiben würde. Bestehende Einstellungen ohne den Schlüssel bekommen „ask“. */
  handValues: HandValueMode;
}

export interface PluginSettings {
  /** Salz der Schluesselbund-Kennungen (`ensureVaultSalt`, beim Laden gefuellt); kein Geheimnis, wandert mit dem Vault. */
  vaultSalt: string;
  version: 1;
  accounts: Account[];
  collections: CollectionConfig[];
  profiles: MappingProfile[];
  sync: SyncSettings;
}

export const DEFAULT_SYNC: SyncSettings = {
  intervalMinutes: 15,
  mobileIntervalMinutes: 60,
  pastDays: 90,
  futureDays: 365,
  startupDelaySeconds: 10,
  requestTimeoutMs: 30000,
  batchSize: 50,
  handValues: "ask",
};

/** Ob beim Start ein Lauf eingeplant wird: mindestens eine Sammlung an UND der Abstand der laufenden
 *  Plattform > 0. Der Abstand ist der Schalter für jeden automatischen Lauf (0 = nur von Hand). */
export function shouldSyncOnStartup(s: PluginSettings, isMobile: boolean): boolean {
  if (!s.collections.some((c) => c.enabled)) return false;
  return (isMobile ? s.sync.mobileIntervalMinutes : s.sync.intervalMinutes) > 0;
}

export function defaultSettings(): PluginSettings {
  return {
    version: 1,
    accounts: [],
    vaultSalt: "",
    collections: [],
    profiles: [defaultContactProfile(), defaultEventProfile(), defaultTodoProfile()],
    sync: { ...DEFAULT_SYNC },
  };
}

/** Nur echte, endliche Zahlen; unter dem Minimum wird geklemmt, alles andere faellt auf den Default. */
const atLeast = (min: number) => clampFloatField(min, Number.MAX_VALUE);

function normalizeSync(raw: unknown): SyncSettings {
  return validateSettings(DEFAULT_SYNC, raw, {
    intervalMinutes: atLeast(0),
    mobileIntervalMinutes: atLeast(0),
    pastDays: atLeast(0),
    futureDays: atLeast(0),
    startupDelaySeconds: atLeast(0),
    requestTimeoutMs: atLeast(1000),
    batchSize: atLeast(1),
    handValues: oneOf(HAND_VALUE_MODES),
  });
}

function normalizeProfiles(raw: unknown): MappingProfile[] {
  const out: MappingProfile[] = [];
  if (Array.isArray(raw)) {
    for (const p of raw) {
      const v = validateProfile(p);
      if (v.ok) out.push(v.profile);
    }
  }
  for (const def of [defaultContactProfile(), defaultEventProfile(), defaultTodoProfile()]) {
    if (!out.some((p) => p.id === def.id)) out.push(def);
  }
  return out;
}

function normalizeScheduling(raw: unknown): SchedulingInfo | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o["addresses"]) || !o["addresses"].every((x) => typeof x === "string")) return undefined;
  if (o["outbox"] !== undefined && typeof o["outbox"] !== "string") return undefined;
  if (o["inbox"] !== undefined && typeof o["inbox"] !== "string") return undefined;
  const info: SchedulingInfo = { addresses: o["addresses"] };
  if (typeof o["outbox"] === "string") info.outbox = o["outbox"];
  if (typeof o["inbox"] === "string") info.inbox = o["inbox"];
  return info;
}

/** Die Server hinter den Adressen eines Kontos und seiner Sammlungen (`URL.host`, ohne Doppelte). */
export function addressHosts(
  account: Pick<Account, "principal" | "calendarHome" | "addressbookHome" | "scheduling">,
  collections: readonly { href: string }[],
  accept: (url: string) => boolean = () => true,
): string[] {
  const { principal, calendarHome, addressbookHome, scheduling } = account;
  const out = new Set<string>();
  for (const url of [principal, calendarHome, addressbookHome, scheduling?.outbox, scheduling?.inbox, ...collections.map((c) => c.href)]) {
    if (!url || !accept(url)) continue;
    try {
      const host = new URL(url).host;
      if (host) out.add(host);
    } catch {
      /* keine vollständige Adresse: nennt keinen Server */
    }
  }
  return [...out];
}

function normalizeAccounts(raw: unknown): Account[] {
  if (!Array.isArray(raw)) return [];
  const out: Account[] = [];
  for (const a of raw) {
    if (!a || typeof a !== "object") continue;
    const o = a as Record<string, unknown>;
    if (typeof o["id"] !== "string" || typeof o["name"] !== "string" || typeof o["baseUrl"] !== "string" || typeof o["username"] !== "string" || typeof o["secretId"] !== "string") continue;
    const acc: Account = { id: o["id"], name: o["name"], baseUrl: o["baseUrl"], username: o["username"], secretId: o["secretId"] };
    if (typeof o["previousSecretId"] === "string" && o["previousSecretId"] !== "") acc.previousSecretId = o["previousSecretId"];
    if (o["allowInsecureHttp"] === true) acc.allowInsecureHttp = true;
    if (typeof o["principal"] === "string") acc.principal = o["principal"];
    if (typeof o["calendarHome"] === "string") acc.calendarHome = o["calendarHome"];
    if (typeof o["addressbookHome"] === "string") acc.addressbookHome = o["addressbookHome"];
    const scheduling = normalizeScheduling(o["scheduling"]);
    if (scheduling) acc.scheduling = scheduling;
    const hosts = o["hosts"];
    if (Array.isArray(hosts)) acc.hosts = hosts.filter((h): h is string => typeof h === "string" && h !== "");
    out.push(acc);
  }
  return out;
}

function normalizeCollections(raw: unknown, accountIds: Set<string>, profileIds: Set<string>): CollectionConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: CollectionConfig[] = [];
  for (const c of raw) {
    if (!c || typeof c !== "object") continue;
    const o = c as Record<string, unknown>;
    if (typeof o["id"] !== "string" || typeof o["accountId"] !== "string" || typeof o["href"] !== "string") continue;
    if (o["kind"] !== "calendar" && o["kind"] !== "addressbook") continue;
    if (typeof o["displayName"] !== "string" || typeof o["profileId"] !== "string") continue;
    if (!accountIds.has(o["accountId"])) continue;
    if (!profileIds.has(o["profileId"])) continue;
    const col: CollectionConfig = {
      id: o["id"],
      accountId: o["accountId"],
      href: o["href"],
      kind: o["kind"],
      displayName: o["displayName"],
      enabled: o["enabled"] === true,
      profileId: o["profileId"],
      readOnly: o["readOnly"] === true,
    };
    const comps = o["components"];
    if (Array.isArray(comps) && comps.length > 0 && comps.every((x) => typeof x === "string")) col.components = comps;
    if (typeof o["folderOverride"] === "string") col.folderOverride = o["folderOverride"];
    if (o["skipRecurring"] === true) col.skipRecurring = true;
    if (o["expandSeries"] === true) col.expandSeries = true;
    const skip = Array.isArray(o["skipTitles"]) ? o["skipTitles"].filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
    if (skip.length > 0) col.skipTitles = skip;
    if (isPseudonymizeMode(o["pseudonymize"]) && o["pseudonymize"] !== "off") col.pseudonymize = o["pseudonymize"];
    if (typeof o["ctag"] === "string") col.ctag = o["ctag"];
    if (typeof o["syncToken"] === "string") col.syncToken = o["syncToken"];
    out.push(col);
  }
  return out;
}

// Oberste Ebene bewusst ohne `validateSettings`: Sammlungen haengen an den geprueften Konten und Profilen (Fremdschluessel),
// ein flaches Feld-Schema mit Defaults kann das nicht ausdruecken. Die Zahlenfelder unter `sync` laufen darueber.
export function normalizeSettings(raw: unknown): PluginSettings {
  const r = isPlainObject(raw) ? raw : {};
  const profiles = normalizeProfiles(r["profiles"]);
  const accounts = normalizeAccounts(r["accounts"]);
  const accountIds = new Set(accounts.map((a) => a.id));
  const profileIds = new Set(profiles.map((p) => p.id));
  const collections = normalizeCollections(r["collections"], accountIds, profileIds);
  const sync = normalizeSync(r["sync"]);
  // Bestandskonten: an diese Server ging das Passwort schon bisher; ein vorhandenes `hosts` (auch leer) bleibt.
  for (const account of accounts) {
    if (account.hosts) continue;
    const hosts = addressHosts(account, collections.filter((c) => c.accountId === account.id));
    if (hosts.length > 0) account.hosts = hosts;
  }
  // Die Sprache folgt Obsidian (D1, Einstellungs-Angleichung Runde 2): ein gespeicherter `language`-Wert wird hier nicht übernommen und beim nächsten Speichern nicht mehr geschrieben.
  const vaultSalt = typeof r["vaultSalt"] === "string" ? r["vaultSalt"] : "";
  return { version: 1, accounts, collections, profiles, sync, vaultSalt };
}

/** Raeumt den Schaden auf, den die Versionen bis 0.1.4 angerichtet haben: der Passwort-Verweis
 *  im Settings-Tab speicherte die vom Schluesselbund-Dialog zurueckgegebene Secret-ID als
 *  Passwort-WERT unter der plugin-eigenen ID (`SecretComponent.onChange` liefert die ID, nicht
 *  den Wert). Betroffene Konten meldeten sich mit dem NAMEN ihres Eintrags an und bekamen von
 *  jedem Server 401 — im Settings-Tab sah die Zeile dabei befuellt aus.
 *
 *  Erkennbar ist das daran, dass unter `account.secretId` ein Wert liegt, der SELBST ein
 *  vorhandener Schluesselbund-Eintrag ist. Ein echtes Passwort ist das nie: bis 0.1.4 war
 *  `secretId` immer die generierte ID (`secretIdFor`), nie eine vom Nutzer gewaehlte, und der
 *  Wert darunter kam ausschliesslich aus diesem Rueckruf.
 *
 *  Der Fall ist verlustfrei reparierbar — der Muellwert IST die ID mit dem echten Passwort, das
 *  Konto wird darauf umgehaengt. Zeigt der Wert auf die eigene ID (Picker mit unveraenderter
 *  Vorauswahl bestaetigt), gibt es nichts, worauf umzuhaengen waere: das Konto gilt wieder als
 *  unverknuepft, damit die Zeile ehrlich „verknuepfen" anbietet statt Punkte zu zeigen. Der
 *  unbrauchbare Eintrag wird best effort geleert (`SecretStore` kennt kein Loeschen). */
export function repairSecretLinks(settings: PluginSettings, secrets: SecretStore): PluginSettings {
  const repaired = new Map<string, string>();
  for (const account of settings.accounts) {
    if (account.secretId === "") continue;
    const stored = secrets.get(account.secretId);
    if (stored === null || stored === "") continue;
    // Der Wert zeigt auf die eigene ID → kein Ziel zum Umhaengen. Sonst muss er ein
    // vorhandener Eintrag sein, sonst ist es kein Schaden dieser Sorte.
    if (stored !== account.secretId && !secrets.has(stored)) continue;
    repaired.set(account.id, stored === account.secretId ? "" : stored);
    try {
      secrets.set(account.secretId, "");
    } catch {
      /* best effort — ein nicht leerbarer Eintrag darf den Start nicht verhindern */
    }
  }
  if (repaired.size === 0) return settings;
  return { ...settings, accounts: settings.accounts.map((a) => (repaired.has(a.id) ? { ...a, secretId: repaired.get(a.id)! } : a)) };
}

export function newId(prefix: string, rand: () => number): string {
  let out = "";
  for (let i = 0; i < 8; i++) out += Math.floor(rand() * 36).toString(36);
  return `${prefix}-${out}`;
}

export function sourceOf(c: CollectionConfig): string {
  return `${c.accountId}/${c.id}`;
}

export function effectiveProfile(s: PluginSettings, c: CollectionConfig): MappingProfile | undefined {
  const p = s.profiles.find((p) => p.id === c.profileId);
  if (!p) return undefined;
  return c.folderOverride ? { ...p, folder: c.folderOverride } : p;
}
