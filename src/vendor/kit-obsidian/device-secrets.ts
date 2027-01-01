// vendored from obsidian-kit@0.178.0, src/obsidian/device-secrets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// obsidian-kit/src/obsidian/device-secrets.ts
//
// Welcher Schlüsselbund-Eintrag auf DIESEM Gerät für ein Konto gilt (Welle 50, SK-04). `data.json` wandert mit dem Vault, der Schlüsselbund nicht:
// Deshalb entscheidet das Gerät und nicht die Datei, die auch ein zweites Gerät oder eine ältere Fassung schreibt.
//
// **Verzeichnis.** Im Gerätespeicher steht je Konto und Ziel (Server und Benutzername), unter welcher Kennung das Geheimnis hier zuletzt lag. Konto und Ziel stehen dort nur als Prüfsumme, und die verlässt den Gerätespeicher nie:
// nicht in `data.json`, nicht in ein Protokoll, nicht in eine Meldung (kurze Namen lassen sich daraus erraten). Eingetragen wird nur, was hier wirklich einen Wert hatte, oder ein Entfernen durch die Person; „nichts gefunden“ nie,
// denn Obsidian meldet einen gesperrten Schlüsselbund wie einen fehlenden Eintrag.
//
// **Regeln** (`resolve`, bei jedem Einlesen der Einstellungen):
// 1. Das Gerät kennt Konto und Ziel: Der eingetragene Eintrag gilt, was immer die Datei nennt, auch wenn er leer ist (hier entfernt). Hat das Vault-Salz gewechselt, wird der Wert unter die neue feste Kennung kopiert.
// 2. Das Gerät kennt das Konto, aber nicht für dieses Ziel: Ein anderes Gerät hat Server oder Benutzername geändert. Nichts wird gelesen, die App fragt nach (`notice: "target"`, einmal).
// 3. Das Gerät kennt das Konto nicht (erster Start mit dieser Fassung, neues Gerät): `adoptLinkedSecret` wie bisher.
// Ändert die Person Server oder Benutzername HIER, zieht das Geheimnis mit (`follow`, bei jedem Speichern). Kennt das Gerät für den neuen Server schon eines, gilt dieses, außer die Person hat gerade eines getippt: Das gehört zur Änderung.
// Für den bisherigen Server gilt es weiter, falls dessen Stand von einem anderen Gerät zurückkommt. Ausgenommen sind Zwischenstände beim Tippen einer Adresse (es bleibt der Server vom Anfang) und ein eben ersetztes Passwort: Das gehört nur zum neuen.
//
// **Die Marke.** Je Eintrag merkt sich das Verzeichnis zwei Zeichen einer Prüfsumme über den Wert. Taucht für das Konto ein unbekannter Server auf und liegt unter einem eingetragenen Schlüsselbund-Eintrag inzwischen ein anderer Wert, hat ihn jemand
// ohne dieses Verzeichnis geschrieben (ältere Fassung, Schlüsselbund von Hand): Der Eintrag gilt dann für seinen bisherigen Server nicht mehr, dort wird neu gefragt. Zwei Zeichen mit Absicht: Sie liegen unverschlüsselt im Gerätespeicher und verraten
// so wenig wie möglich über das Geheimnis; dafür bleibt in einem von 256 Fällen ein Tausch unbemerkt.
//
// **Ein gezeichnetes Feld gehört zu dem Server, der beim Zeichnen dastand** (`store.field`). Kommt danach von außen ein anderer, gilt die Eingabe für den bisherigen.
//
// **`data.json` nennt immer die feste Kennung.** Liegt der geltende Wert woanders (unter der festen liegt ein anderer) oder ist er gesperrt, weiß das nur `store`: ein Zugang, der die feste Kennung umleitet oder leer meldet. Alle Lesestellen
// der App bekommen `store` statt des rohen Schlüsselbunds. Schreiben und Löschen darüber trägt sich selbst ein, kein Aufrufer kann es vergessen. Eine frühere feste Kennung (anderes Salz) führt in `store` weiter zum selben Konto: Ein Dialog,
// der sie noch in der Hand hat, schreibt und liest damit richtig.
//
// **Entfernt heißt entfernt.** Löschen nimmt auch die Kopien mit, die dieses Modul bei einem Salzwechsel unter früheren Kennungen angelegt hat, aber nie einen Eintrag, den die Person ausgewählt hat. Das ganze Konto löscht `store.deleteAll`,
// mit den Geheimnissen für andere Server; danach kommt es auch mit einer älteren Datei ohne Passwort zurück.
//
// Verdrahtung:
//   const secrets = createDeviceSecrets(app, pluginId, secretStorageAvailable(app) ? obsidianSecretStore(app) : null);   // einmal je App
//   Einlesen:  const v = secrets.vaultSalt(neu.vaultSalt, settingsFile(plugin), bisher?.vaultSalt); neu.vaultSalt = v.salt; if (v.changed) speichern;
//              const r = secrets.resolve({ account, target: secretTarget(url, user), fixed: secretIdWithin(…), linked: a.secretId, previous: a.previousSecretId });
//              a.secretId = r.id; a.previousSecretId = r.previous;   // immer übernehmen
//              if (r.changed) speichern; r.notice als Hinweis zeigen
//   Speichern: secrets.follow([{ account, target, fixed }, …]) vor saveData; hält die App den Wert im Speicher, liest sie die gemeldeten Konten neu
//   Zeile:     store: secrets.store, id: fixed   (`secret-setting` ruft `store.field` selbst)
//   Konto gelöscht: secrets.store.deleteAll(fixed)
//
// Grenzen: Der erste Start mit dieser Fassung hat noch kein Verzeichnis und verhält sich wie vorher. Kennt das Gerät zwei verschiedene Werte, gilt der zuletzt hier benutzte; die Meldung kommt je fremdem Eintrag einmal. Kann der Gerätespeicher nichts
// behalten, gilt das Verzeichnis bis zum Beenden, danach wieder die Datei. Zwei Konten mit demselben Namen im Schlüsselbund teilen sich hier wie dort einen Eintrag. Eine ältere Plugin-Fassung kennt das Verzeichnis nicht: Wer zu ihr
// zurückgeht, liest wieder, was `data.json` nennt.
import { endpointOrigin } from "../kit/endpoint-origin";
import { persistSecretValue } from "../code-kit/secret-value";
import type { SecretStore } from "../code-kit/secrets";
import { sha256HexUtf8 } from "../code-kit/sha256";
import { createDeviceStore, deviceJson, type DeviceStorageApp } from "./device-store";
import type { SettingsFile } from "./external-settings";
import { adoptLinkedSecret, ensureVaultSalt, isVaultSalt, type AdoptedSecret } from "./secret-link";

/** Wofür ein Geheimnis hier benutzt wird. */
export interface SecretUse {
  /** Name im Schlüsselbund: Konto-Kennung, Host oder Feld; derselbe, aus dem `fixed` entsteht. */
  account: string;
  /** Wohin es geht und für wen (`secretTarget`); `""`, solange nichts eingetragen ist. */
  target: string;
  /** Die feste Kennung (`secretIdWithin`, `secretIdForHost`). */
  fixed: string;
}

export interface ResolvedSecret {
  /** Gehört in die Einstellungen, auch wenn nicht gespeichert werden muss. */
  id: string;
  /** Ebenso (`""`: keine). */
  previous: string;
  /** Die Übernahme gehört gespeichert. Was nur dieses Gerät betrifft, erzwingt kein Speichern: sonst schrieben zwei Geräte im Wechsel. */
  changed: boolean;
  /** Einmal je Anlass zu zeigen. `conflict`: hier liegen zwei verschiedene Werte, der zuletzt benutzte gilt. `target`: ein anderes Gerät hat Server oder Benutzername geändert, das hier gespeicherte Geheimnis wird dafür nicht benutzt. */
  notice?: "conflict" | "target";
}

/** Der Schlüsselbund, wie die App ihn benutzen soll. */
export interface DeviceSecretStore extends SecretStore {
  /** Warum unter dieser festen Kennung nichts gilt, für den Hinweis am leeren Feld: `target` siehe `ResolvedSecret`, `missing`: die Einstellungen nennen einen Eintrag, den es hier nicht gibt. `null`: ein Wert gilt, wurde hier entfernt oder nie erwartet. */
  awaited(id: string): "target" | "missing" | null;
  /** Der Eintrag, der unter dieser festen Kennung gelesen wird; nur bei zwei verschiedenen Werten ein anderer als `id`. */
  source(id: string): string;
  /** Der Zugang für ein Feld, das jetzt gezeichnet wird. */
  field(id: string): SecretField;
  /** Das Konto ist gelöscht: sein Geheimnis für jeden Server, den dieses Gerät kennt. */
  deleteAll(id: string): void;
}

/** Ein gezeichnetes Feld. Schreiben und Löschen gelten für den Server, der beim Zeichnen dastand, und zählen immer als Eingabe der Person (`store.set` mit dem gelesenen Wert nicht: So schreibt eine App beim Speichern zurück). */
export interface SecretField extends SecretStore {
  /** Seit dem Zeichnen hat ein anderes Gerät Server oder Benutzername geändert. Was jetzt noch im Feld steht, betrifft das Konto von heute nicht: Die App übernimmt es nicht in den Speicher. */
  moved(): boolean;
}

export interface DeviceSecrets {
  readonly store: DeviceSecretStore;
  /** Das Vault-Salz: aus der Datei, sonst `running` (beim Neueinlesen das laufende), sonst das auf diesem Gerät gemerkte, sonst neu. Vor `resolve` aufrufen; bei `changed` speichern, bevor eine Kennung entsteht (das laufende allein verlangt es nicht).
   *  `file` ist `settingsFile(plugin)`. Ohne `data.json` ist es ein neuer Anfang, das Gemerkte zählt dann nicht. */
  vaultSalt(current: string | undefined, file: SettingsFile, running?: string): { salt: string; changed: boolean };
  /** `linked` und `previous` nennt die Datei. Nennt sie keine und hatte die App früher eine feste Kennung ohne Salz, gibt die App diese als `linked` mit; ohne `data.json` (`settingsFile` ist `missing`) stattdessen `fixed`, sonst erbte ein neuer Vault
   *  den Eintrag eines anderen. */
  resolve(use: SecretUse & { linked: string; previous?: string }): ResolvedSecret;
  /** Vor jedem Speichern mit allen Konten: Eine hier vorgenommene Änderung an Server oder Benutzername nimmt das Geheimnis mit. Liefert die Konten (`account`), für die jetzt ein anderer Wert gilt als eben. Hält die App ihn im Speicher,
   *  liest sie ihn neu, BEVOR sie ihn schreibt: So gehört er zum jetzigen Server. */
  follow(uses: readonly SecretUse[]): string[];
  /** Der Schreibweg für einen Wert, den `data.json` mitbringt (kein Tippen der Person): Liegt unter der festen Kennung schon das Geheimnis für ein anderes Ziel, bleibt es dort, und der Wert bekommt eine eigene. Lesen wie `store`. */
  fromFile(use: SecretUse): SecretStore;
  /** Lag auf diesem Gerät schon ein Geheimnis für dieses Konto und Ziel? Obsidian meldet einen gesperrten Schlüsselbund wie einen fehlenden Eintrag: Wer selbst einen Wert erzeugt, tut das nur, wenn hier noch keiner lag. */
  held(use: Pick<SecretUse, "account" | "target">): boolean;
  /** Vergisst das Verzeichnis dieses Geräts (nicht die Einträge im Schlüsselbund). Für ein Geheimnis ohne Ziel, wenn `data.json` fehlt. */
  forget(): void;
}

/** Das Ziel eines Geheimnisses aus Server und Benutzername. Von einer Adresse zählen Schema, Host und Port (`localhost`, `127.0.0.1` und `[::1]` sind derselbe Rechner); Groß- und Kleinschreibung zählt nicht. */
export function secretTarget(...parts: string[]): string {
  const known = parts.map((part) => {
    const text = part.trim().toLowerCase();
    return text.includes("://") ? endpointOrigin(text) ?? text : text;
  });
  return known.every((p) => p === "") ? "" : known.join("\n");
}

/** Ein Eintrag im Verzeichnis. `told`: fremde Kennungen, deren abweichender Wert schon gemeldet oder durch eine Eingabe überholt ist. `target`: der Fingerabdruck des Ziels ohne Konto, zum Vergleich zwischen Konten. */
interface Entry { id: string; told: string[]; target?: string; mark?: string; stale?: true }
/** `stale`: unter `id` liegt nicht mehr, was für dieses Ziel dort lag. Der Eintrag bleibt stehen, damit das Konto dem Gerät bekannt bleibt. */
interface AccountEntries {
  uses: Record<string, Entry>;
  /** Kennungen, die dieses Modul selbst belegt hat. Nur die darf es löschen; `Entry.id` kann auch ein Eintrag sein, den die Person ausgewählt hat. */
  own: string[];
  /** Seit hier zuletzt ein Geheimnis galt, wurde schon gefragt. Ein getippter Name kommt vom anderen Gerät Zeichen für Zeichen an. */
  asked?: true;
}
type Directory = Record<string, AccountEntries>;

const TOLD_MAX = 8;
const ID_MAX = 64;
const TARGET_CHARS = 8;
const MARK_CHARS = 2;
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Was nicht passt, fällt einzeln weg: ein beschädigter Eintrag nimmt die der anderen Konten nicht mit. */
function parseDirectory(json: unknown): Directory | undefined {
  if (!isRecord(json)) return undefined;
  const out: Directory = {};
  for (const [account, value] of Object.entries(json)) {
    if (!isRecord(value) || !isRecord(value.uses)) continue;
    const uses: Record<string, Entry> = {};
    for (const [target, entry] of Object.entries(value.uses)) {
      if (!isRecord(entry) || typeof entry.id !== "string" || entry.id === "") continue;
      uses[target] = {
        id: entry.id, told: texts(entry.told),
        ...(typeof entry.target === "string" ? { target: entry.target } : {}),
        ...(typeof entry.mark === "string" ? { mark: entry.mark } : {}),
        ...(entry.stale === true ? { stale: true as const } : {}),
      };
    }
    if (Object.keys(uses).length > 0) out[account] = { uses, own: texts(value.own), ...(value.asked === true ? { asked: true as const } : {}) };
  }
  return out;
}

/** Was in dieser Sitzung für ein Konto gilt. `read`: die gelesene Kennung, `null` gesperrt. `named`: die Datei nennt einen Eintrag. `seen`: andere Kennungen als die feste, die sie nannte. `typed`: seit dem letzten Einlesen getippt, `again` anstelle eines vorhandenen Werts.
 *  `carried`: Das Ziel kam durch eine Änderung hier in dieser Sitzung zustande, das Geheimnis ist nur mitgezogen.
 *  `place`: das Ziel, wie ein Feld es sieht; eine Änderung hier schreibt es fort, eine von außen beginnt ein neues. */
interface Route { account: string; target: string; fixed: string; read: string | null; named: boolean; seen: string[]; typed: Typed; carried: boolean; place: { target: string } }
type Typed = false | "first" | "again";

export function createDeviceSecrets(app: DeviceStorageApp, pluginId: string, keychain: SecretStore | null): DeviceSecrets {
  const device = createDeviceStore(app, pluginId);
  const directoryValue = device.value<Directory>("secrets", deviceJson<Directory>({}, parseDirectory));
  const saltValue = device.value<string>("vault-salt", { fallback: "", parse: (raw) => (typeof raw === "string" && isVaultSalt(raw) ? raw : undefined) });
  /** Nimmt der Gerätespeicher nichts an, gilt das Verzeichnis bis zum Beenden aus dem Speicher. */
  let unsaved: Directory | null = null;
  const byAccount = new Map<string, Route>();
  /** Feste Kennung → Konto, auch frühere. */
  const accountOf = new Map<string, string>();
  const routeOf = (id: string): Route | undefined => { const account = accountOf.get(id); return account === undefined ? undefined : byAccount.get(account); };
  /** In dieser Sitzung beschriebene Kennungen, die noch zu keinem Konto gehören: das Passwort eines Kontos, das gerade angelegt wird. */
  const typedAhead = new Set<string>();
  let resolved = false;
  /** Seit dem Start wurde schon neu eingelesen (`vaultSalt` mit laufendem Salz). Beim allerersten Start nach dem Update übernimmt jedes Konto, was die Datei nennt. */
  let reloaded = false;
  const established = Object.keys(directoryValue.get()).length > 0;
  /** Das Salz kam nicht aus der Datei: was unter der festen Kennung liegt, belegt ohne Eintrag im Verzeichnis nichts. */
  let saltRestored = false;

  const hash = (text: string): string => sha256HexUtf8(`${pluginId}\n${text}`).slice(0, 32);
  const accountKey = (use: Pick<SecretUse, "account">): string => hash(use.account);
  const targetKey = (use: Pick<SecretUse, "account" | "target">): string => hash(`${use.account}\n${use.target}`);

  const load = (): Directory => unsaved ?? directoryValue.get();
  const save = (directory: Directory): void => {
    if (directoryValue.set(directory).ok) { unsaved = null; return; }
    unsaved = directory;
    // Ein stehen gebliebener alter Stand spräche beim nächsten Start für das vorige Passwort; keiner überlässt es wieder der Datei.
    directoryValue.clear();
  };
  /** Der Wert, `""` ohne, `undefined` bei einem Wurf. */
  const peek = (id: string): string | undefined => { try { return keychain?.get(id) ?? ""; } catch { return undefined; } };
  const route = (r: SecretUse & Pick<Route, "read" | "named" | "seen">, here?: Pick<Route, "typed" | "carried">): void => {
    const old = byAccount.get(r.account);
    if (old !== undefined && here !== undefined) old.place.target = r.target;
    const place = old !== undefined && old.place.target === r.target ? old.place : { target: r.target };
    byAccount.set(r.account, { ...r, typed: here?.typed ?? false, carried: here?.carried ?? false, place });
    accountOf.set(r.fixed, r.account);
  };
  const markOf = (use: Pick<SecretUse, "account">, value: string): string => hash(`${use.account}\n${value}`).slice(0, MARK_CHARS);
  /** Der gültige Eintrag für dieses Ziel. */
  const entryOf = (directory: Directory, use: Pick<SecretUse, "account" | "target">): Entry | undefined => {
    const entry = directory[accountKey(use)]?.uses[targetKey(use)];
    return entry?.stale === true ? undefined : entry;
  };
  const ownOf = (directory: Directory, use: Pick<SecretUse, "account">): string[] => directory[accountKey(use)]?.own ?? [];
  /** Führt dieses Gerät unter `id` das Geheimnis desselben Kontos für ein anderes Ziel? */
  const usedElsewhere = (directory: Directory, use: Pick<SecretUse, "account" | "target">, id: string): boolean =>
    Object.entries(directory[accountKey(use)]?.uses ?? {}).some(([target, entry]) => target !== targetKey(use) && entry.stale !== true && entry.id === id);
  /** Eine eigene Kennung für dieses Ziel, wenn unter der festen schon das für ein anderes liegt. */
  const apart = (use: Pick<SecretUse, "fixed" | "target">): string =>
    `${use.fixed.slice(0, ID_MAX - TARGET_CHARS - 1).replace(/-+$/, "")}-${hash(`${use.fixed}\n${use.target}`).slice(0, TARGET_CHARS)}`;
  /** Wo das Geheimnis dieses Ziels liegt oder hingehört, ohne das eines anderen Ziels zu treffen. */
  const homeOf = (directory: Directory, use: SecretUse): string => {
    if (!usedElsewhere(directory, use, use.fixed)) return use.fixed;
    const id = entryOf(directory, use)?.id;
    return id !== undefined && ownOf(directory, use).includes(id) ? id : apart(use);
  };
  /** Der Wert unter `id` ist ein anderer oder weg: Was dasselbe Konto dort für ein anderes Ziel führte, gilt nicht mehr. */
  const displace = (directory: Directory, use: Pick<SecretUse, "account">, id: string): void => {
    const uses = directory[accountKey(use)]?.uses ?? {};
    for (const [target, entry] of Object.entries(uses)) if (entry.id === id) delete uses[target];
  };
  /** Trägt ein, dass das Geheimnis für dieses Ziel unter `id` liegt. `mine`: Den Eintrag hat dieses Modul belegt. */
  const register = (directory: Directory, use: Pick<SecretUse, "account" | "target">, id: string, told: readonly string[], mine: boolean): void => {
    const account = directory[accountKey(use)];
    const uses = { ...account?.uses };
    const value = peek(id);
    uses[targetKey(use)] = {
      id, told: [...new Set(told)].filter((x) => x !== "" && x !== id).slice(-TOLD_MAX), target: hash(use.target),
      ...(value === undefined ? {} : { mark: markOf(use, value) }),
    };
    const own = ownOf(directory, use);
    directory[accountKey(use)] = { ...account, uses, own: mine && !own.includes(id) ? [...own, id] : own };
    save(directory);
  };
  /** Die Person hat hier getippt oder entfernt: Ab jetzt gilt `id`, und alles, was die Datei bis dahin nannte, ist überholt. */
  const settle = (r: Route, id: string, typed: Typed): void => {
    const directory = load();
    const told = entryOf(directory, r)?.told ?? [];
    displace(directory, r, id);
    register(directory, r, id, [...told, ...r.seen, r.read ?? ""], true);
    r.read = id;
    r.typed = typed;
    r.carried = false;
  };
  /** Löscht eigene Kopien, die für kein Ziel mehr eingetragen sind. Lässt sich eine nicht löschen, bleibt sie vermerkt. */
  const sweep = (use: Pick<SecretUse, "account">): void => {
    const directory = load();
    const account = directory[accountKey(use)];
    if (account === undefined) return;
    const kept = account.own.filter((id) => {
      if (Object.values(account.uses).some((entry) => entry.id === id)) return true;
      try { keychain?.delete(id); return false; } catch { return true; }
    });
    if (kept.length === account.own.length) return;
    account.own = kept;
    save(directory);
  };

  /** Regel 1. */
  const known = (directory: Directory, use: SecretUse, entry: Entry, file: Pick<Route, "named" | "seen">, here?: Pick<Route, "typed" | "carried">): "conflict" | undefined => {
    let read = entry.id;
    if (read !== use.fixed && keychain !== null) {
      const value = peek(read) ?? "";
      const there = peek(use.fixed);
      // Unter der festen Kennung liegt nichts oder dasselbe: dorthin. Ein anderer Wert wird nicht überschrieben, dann bleibt es bei der Umleitung.
      if (value !== "" && !usedElsewhere(directory, use, use.fixed) && (there === "" || there === value) && persistSecretValue(value, keychain, use.fixed).state === "keychain") {
        register(directory, use, use.fixed, [...entry.told, read], true);
        read = use.fixed;
      }
    }
    route({ ...use, ...file, read }, here);
    const mine = peek(read) ?? "";
    if (mine === "") return undefined;
    answered(directory, use);
    let now = entryOf(directory, use) ?? entry;
    // Was hier für diesen Server benutzt wird, ist ab jetzt sein Stand, auch wenn es von außen ausgetauscht wurde.
    if (now.mark !== markOf(use, mine)) {
      register(directory, use, read, now.told, false);
      now = entryOf(directory, use) ?? now;
    }
    for (const id of file.seen) {
      // Eine eigene Kopie von einem Salzwechsel trägt höchstens einen überholten Wert.
      if (id === read || now.told.includes(id) || ownOf(directory, use).includes(id)) continue;
      const other = peek(id) ?? "";
      if (other === "" || other === mine) continue;
      register(directory, use, read, [...now.told, ...file.seen], false);
      return "conflict";
    }
    return undefined;
  };

  const holdsAny = (directory: Directory, use: Pick<SecretUse, "account">): boolean => Object.values(directory[accountKey(use)]?.uses ?? {}).some((e) => (peek(e.id) ?? "") !== "");

  /** Es gilt wieder ein Geheimnis: Das nächste fremde Ziel ist ein neuer Anlass. */
  const answered = (directory: Directory, use: Pick<SecretUse, "account">): void => {
    const account = directory[accountKey(use)];
    if (account?.asked !== true) return;
    delete account.asked;
    save(directory);
  };

  /** Nimmt Einträgen die Gültigkeit, unter denen inzwischen ein anderer Wert liegt (siehe „Die Marke“). Ein gesperrter Schlüsselbund liest leer und zählt nicht. */
  const outdate = (directory: Directory, use: Pick<SecretUse, "account">): void => {
    const swapped = Object.values(directory[accountKey(use)]?.uses ?? {}).filter((entry) => {
      if (entry.stale === true || entry.mark === undefined) return false;
      const value = peek(entry.id) ?? "";
      return value !== "" && markOf(use, value) !== entry.mark;
    });
    if (swapped.length === 0) return;
    for (const entry of swapped) entry.stale = true;
    save(directory);
  };

  /** Regel 2. */
  const refuse = (directory: Directory, use: SecretUse, file: Pick<Route, "named" | "seen">): "target" | undefined => {
    route({ ...use, ...file, read: null });
    outdate(directory, use);
    const account = directory[accountKey(use)];
    if (account === undefined || use.target === "" || account.asked === true) return undefined;
    // War hier ohnehin nichts gespeichert, gibt es nichts zu fragen.
    if (!holdsAny(directory, use)) return undefined;
    account.asked = true;
    save(directory);
    return "target";
  };

  /** Führt dieses Gerät `id` schon für ein anderes Konto mit anderem Ziel? */
  const heldForAnother = (directory: Directory, use: Pick<SecretUse, "account" | "target">, id: string): boolean =>
    Object.entries(directory).some(([key, account]) => key !== accountKey(use)
      && Object.values(account.uses).some((entry) => entry.target !== hash(use.target) && (entry.id === id || entry.told.includes(id))));

  const resolve: DeviceSecrets["resolve"] = ({ linked, previous = "", ...use }) => {
    const seen = [...new Set([linked, previous])].filter((id) => id !== "" && id !== use.fixed);
    const file = { named: linked !== "", seen };
    const local = (notice?: "conflict" | "target"): ResolvedSecret =>
      ({ id: use.fixed, previous: linked !== "" && linked !== use.fixed ? linked : previous, changed: false, ...(notice !== undefined ? { notice } : {}) });
    const result = (r: AdoptedSecret): ResolvedSecret => ({ id: r.id, previous: r.previous, changed: r.changed });

    resolved = true;
    if (keychain === null) return result(adoptLinkedSecret(null, { linked, fixed: use.fixed, previous }));
    const directory = load();
    const entry = entryOf(directory, use);
    if (entry !== undefined) return local(known(directory, use, entry, file));
    if (directory[accountKey(use)] !== undefined) return local(refuse(directory, use, file));

    const there = peek(use.fixed) ?? "";
    if (saltRestored && there !== "" && (linked === "" || linked === use.fixed)) {
      // Das Salz hat dieses Gerät ergänzt, die Datei nennt den Wert nicht, und das Verzeichnis kennt das Konto nicht: kein Beleg, dass er zu diesem Server gehört.
      route({ ...use, ...file, read: null });
      return local();
    }
    // Ein Konto, das dieses Gerät nicht kennt, nennt den Eintrag eines anderen Kontos an einem anderen Server: Dessen Geheimnis geht nicht ungefragt dorthin.
    if ((established || reloaded) && linked !== "" && linked !== use.fixed && heldForAnother(directory, use, linked)) {
      route({ ...use, ...file, read: there === "" ? null : use.fixed });
      if (there !== "") register(directory, use, use.fixed, seen, true);
      return local();
    }
    const adopted = adoptLinkedSecret(keychain, { linked, fixed: use.fixed, previous });
    route({ ...use, ...file, read: use.fixed });
    if (adopted.state === "conflict") {
      // Zwei verschiedene Werte: Es gilt der verknüpfte, weil die App ihn bisher benutzt hat.
      register(directory, use, adopted.id, [...seen, use.fixed], false);
      route({ ...use, ...file, read: adopted.id });
      return local("conflict");
    }
    // Die Datei nennt nichts oder einen Eintrag, den es hier nicht gibt, unter der festen Kennung liegt aber einer: der gilt.
    const unnamed = adopted.state === "missing" || adopted.state === "unlinked";
    if (unnamed && there !== "") {
      register(directory, use, use.fixed, seen, true);
      return local();
    }
    if ((adopted.state === "adopted" || adopted.state === "fixed") && (peek(use.fixed) ?? "") !== "") register(directory, use, use.fixed, seen, true);
    return result(adopted);
  };

  const follow = (uses: readonly SecretUse[]): string[] => {
    if (keychain === null) return [];
    const valueOf = (account: string): string => { const read = byAccount.get(account)?.read ?? null; return read === null ? "" : peek(read) ?? ""; };
    const before = uses.map((use) => valueOf(use.account));
    move(uses);
    return uses.filter((use, i) => valueOf(use.account) !== before[i]).map((use) => use.account);
  };
  const move = (uses: readonly SecretUse[]): void => {
    for (const use of uses) {
      const before = byAccount.get(use.account);
      if (typedAhead.delete(use.fixed)) {
        // Ein hier angelegtes Konto, dessen Passwort in dieser Sitzung getippt wurde, auch unter dem Namen eines früheren.
        route({ ...use, read: use.fixed, named: false, seen: [] }, { typed: "first", carried: false });
        const directory = load();
        displace(directory, use, use.fixed);
        register(directory, use, use.fixed, [], true);
        continue;
      }
      const directory = load();
      if (before === undefined) {
        // Hier angelegt, noch ohne Passwort: Auch dessen Feld gehört zu dem Server, der beim Zeichnen dasteht. Vor dem ersten Einlesen sagt ein Speichern nichts.
        if (resolved) route({ ...use, read: directory[accountKey(use)] === undefined ? use.fixed : null, named: false, seen: [] });
        continue;
      }
      if (before.target === use.target && before.fixed === use.fixed) {
        // Beim Einlesen lag hier nichts (oder der Schlüsselbund war gesperrt), jetzt wird ein Wert benutzt.
        if (directory[accountKey(use)] === undefined && before.read !== null && use.target !== "" && (peek(before.read) ?? "") !== "") register(directory, use, before.read, before.seen, before.read === use.fixed);
        continue;
      }
      const { named, seen } = before;
      const moving = before.read === null ? undefined : entryOf(directory, before);
      const entry = entryOf(directory, use);
      const elsewhere = before.target !== use.target;
      const here = { typed: before.typed, carried: elsewhere || before.carried };
      // Für das bisherige Ziel gilt das Geheimnis weiter, wenn es dort galt oder dort zuerst eingegeben wurde.
      const stays = elsewhere && !before.carried && before.target !== "" && before.typed !== "again";
      if (moving !== undefined && (entry === undefined || before.typed || before.target === use.target)) {
        // Hier geändert: Das Geheimnis gilt auch für das neue Ziel.
        if (!stays) delete directory[accountKey(before)]?.uses[targetKey(before)];
        register(directory, use, moving.id, moving.told, false);
        route({ ...use, named, seen, read: moving.id }, here);
      } else if (entry !== undefined) {
        if (before.carried && moving !== undefined) delete directory[accountKey(before)]?.uses[targetKey(before)];
        known(directory, use, entry, { named, seen }, { ...here, carried: false });
      }
      else route({ ...use, named, seen, read: before.read === null || directory[accountKey(use)] !== undefined ? null : use.fixed }, here);
    }
  };

  const remove = (id: string): void => {
    if (keychain === null) return;
    const r = routeOf(id);
    if (r === undefined) {
      keychain.delete(id);
      typedAhead.delete(id);
      return;
    }
    const directory = load();
    const at = homeOf(directory, r);
    keychain.delete(at);
    // Auch ein ausgewählter Eintrag, der stehen bleibt, gilt danach für keinen Server mehr, zu dem ihn die Person mitgenommen hatte.
    if (r.read !== null) displace(directory, r, r.read);
    settle(r, at, false);
    sweep(r);
  };
  const removeAll = (id: string): void => {
    const r = routeOf(id);
    if (keychain === null || r === undefined) { remove(id); return; }
    keychain.delete(r.fixed);
    // Es bleibt ein Vermerk „hier entfernt“: Ohne ihn übernähme das Gerät aus einer älteren Datei wieder, was sie nennt.
    const directory = load();
    const told = Object.values(directory[accountKey(r)]?.uses ?? {}).flatMap((entry) => [entry.id, ...entry.told]);
    directory[accountKey(r)] = { uses: {}, own: ownOf(directory, r) };
    register(directory, r, r.fixed, [...told, ...r.seen, r.read ?? ""], true);
    r.read = r.fixed;
    r.typed = false;
    sweep(r);
  };
  const write = (id: string, value: string): void => {
    if (keychain === null) throw new Error("device-secrets: kein Schlüsselbund");
    if (value === "") { remove(id); return; }
    const r = routeOf(id);
    // Ein Speichern ohne Eingabe schreibt den gelesenen Wert zurück; bei einer Umleitung überschriebe das den anderen Wert unter der festen Kennung.
    if (r !== undefined && r.read !== null && peek(r.read) === value && entryOf(load(), r) !== undefined) return;
    const first = r !== undefined && (r.read === null ? "" : peek(r.read) ?? "") === "";
    keychain.set(r?.fixed ?? id, value);
    if (r !== undefined) settle(r, r.fixed, first ? "first" : "again");
    else typedAhead.add(id);
  };

  const store: DeviceSecretStore = {
    get(id) {
      const r = routeOf(id);
      return r === undefined ? keychain?.get(id) ?? null : r.read === null ? null : keychain?.get(r.read) ?? null;
    },
    has(id) {
      const r = routeOf(id);
      return keychain !== null && (r === undefined ? keychain.has(id) : r.read !== null && keychain.has(r.read));
    },
    set: write,
    delete: remove,
    deleteAll: removeAll,
    source: (id) => routeOf(id)?.read ?? id,
    field(id) {
      const drawn = routeOf(id);
      const place = drawn?.place;
      /** Das Feld war beim Zeichnen leer: Alles, was darin entsteht, ist EINE erste Eingabe, auch Zeichen für Zeichen. */
      const empty = (store.get(id) ?? "") === "";
      const moved = (): boolean => place !== undefined && routeOf(id)?.place.target !== place.target;
      /** Das eigene Geheimnis eines Felds, das nicht mehr zum heutigen Server gehört: `persistSecretValue` liest nach dem Schreiben zurück. */
      const old = (): string | null => {
        const id = drawn === undefined || place === undefined ? undefined : entryOf(load(), { account: drawn.account, target: place.target })?.id;
        return id === undefined ? null : keychain?.get(id) ?? null;
      };
      /** Schreibt für das Ziel von damals, ohne dass sich am heutigen etwas ändert. */
      const aside = (value: string): void => {
        if (drawn === undefined || place === undefined || keychain === null) return;
        const use = { account: drawn.account, target: place.target, fixed: routeOf(id)?.fixed ?? drawn.fixed };
        const directory = load();
        const at = homeOf(directory, use);
        const now = routeOf(id);
        // Was heute gelesen wird, bleibt unberührt.
        const free = now?.read === at ? apart(use) : at;
        if (value === "") keychain.delete(free); else keychain.set(free, value);
        const told = entryOf(directory, use)?.told ?? [];
        displace(directory, use, free);
        register(directory, use, free, told, true);
      };
      return {
        get: (at) => (moved() ? old() : store.get(at)),
        has: (at) => (moved() ? (old() ?? "") !== "" : store.has(at)),
        set: (at, value) => {
          if (moved()) { aside(value); return; }
          write(at, value);
          // Auch derselbe Wert ist eine Eingabe: `write` überspringt ihn, für einen Serverwechsel im selben Zug zählt er trotzdem.
          const r = routeOf(at);
          if (r !== undefined && value !== "") r.typed = empty ? "first" : "again";
        },
        delete: (at) => { if (moved()) aside(""); else remove(at); },
        moved,
      };
    },
    awaited(id) {
      const r = routeOf(id);
      if (r === undefined || keychain === null) return null;
      if (r.read === null) {
        if (r.target === "") return null;
        return holdsAny(load(), r) ? "target" : r.named ? "missing" : null;
      }
      if (!r.named || (peek(r.read) ?? "") !== "") return null;
      return entryOf(load(), r) === undefined ? "missing" : null;
    },
  };

  const fromFile = (use: SecretUse): SecretStore => ({
    get: (id) => store.get(id),
    has: (id) => store.has(id),
    delete: (id) => { store.delete(id); },
    set(id, value) {
      const directory = load();
      const at = keychain === null || value === "" ? use.fixed : homeOf(directory, use);
      if (keychain === null || at === use.fixed) { store.set(id, value); return; }
      keychain.set(at, value);
      register(directory, use, at, entryOf(directory, use)?.told ?? [], true);
      route({ ...use, named: false, seen: [], read: at });
    },
  });

  return {
    store,
    fromFile,
    resolve,
    follow,
    held: (use) => load()[accountKey(use)]?.uses[targetKey(use)] !== undefined,
    vaultSalt(current, file, running = "") {
      if (running !== "") reloaded = true;
      const inFile = current !== undefined && isVaultSalt(current);
      const remembered = inFile || file === "missing" ? "" : saltValue.get();
      // Gemerkt haben es auch Fassungen ohne Verzeichnis; dann belegt es nichts, und es entsteht wie bei ihnen ein neues.
      const usable = remembered !== "" && Object.keys(load()).length > 0 ? remembered : "";
      const known = inFile ? current : isVaultSalt(running) ? running : usable;
      const { salt } = ensureVaultSalt(known);
      saltRestored = !inFile;
      if (saltValue.get() !== salt) saltValue.set(salt);
      // Das laufende Salz zwingt nicht zum Speichern: sonst antwortete ein Gerät auf jede Datei ohne Salz sofort mit einer eigenen, und zwei drehten sich im Kreis. Es kommt mit dem nächsten Speichern oder Start in die Datei.
      return { salt, changed: !inFile && salt !== running };
    },
    forget() {
      unsaved = null;
      directoryValue.clear();
      byAccount.clear();
      accountOf.clear();
      typedAhead.clear();
      resolved = false;
    },
  };
}
