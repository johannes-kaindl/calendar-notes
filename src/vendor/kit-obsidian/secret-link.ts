// vendored from obsidian-kit@0.173.0, src/obsidian/secret-link.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// obsidian-kit/src/obsidian/secret-link.ts
//
// Feste Schlüsselbund-Kennungen je Konto oder Host und der Umstieg von Obsidians `SecretComponent` auf die Geheimnis-Zeile (`secret-setting`, Welle 47; Entscheidung Johannes 2026-12-13).
// Liegt in der Obsidian-Schicht, weil beides an Obsidians Schlüsselbund hängt: an seiner Kennungs-Regel und am Verweis, den `SecretComponent` in `data.json` hinterlässt.
//
// **Kennungen.** Obsidian nimmt nur `[a-z0-9-]` und höchstens 64 Zeichen (`validateId`, gelesen im Programm von 1.15.1); code-kits `secretIdFor` kürzt nicht und lässt `a.b` und `a-b` zusammenfallen.
// - `secretIdWithin(prefix, id, salt)` für Konto-Kennungen (UUIDs, Slugs).
// - `secretIdForHost(prefix, host, salt)` für Hostnamen. Ohne Prüfsumme bekäme `git-example.de` die Kennung von `git.example.de` und damit dessen Token.
// Beide enden auf eine Prüfsumme über Salz, Präfix und Eingabe; der lesbare Teil davor wird nötigenfalls gekürzt.
//
// **Vault-Salz.** Am Desktop ist der Schlüsselbund je Vault. Am Telefon war er in 1.15.1 für alle Vaults gemeinsam (am Code gelesen: `SecureStorage.set("secrets-encrypted")` ohne appId), auf iOS 27.3 mit Obsidian 1.16.2 ist er je Vault getrennt
// (am Gerät gemessen am 2026-12-25: zwei Vaults auf einem iPhone, ein Eintrag aus dem einen war im anderen nicht da). Android ist nicht gemessen. Das Salz deckt beides ab und bleibt deshalb: Ohne es teilten sich bei gemeinsamem Schlüsselbund
// zwei Vaults mit gleichem Plugin und Host ein Token, und „Entfernen“ in einem löschte es im anderen. Das Salz ist kein Geheimnis und liegt in `data.json` (`ensureVaultSalt`): es wandert mit dem Vault, zwei Geräte desselben Vaults leiten dieselbe Kennung ab. Die appId taugt dafür nicht, sie ist je Gerät.
// Kommt eine `data.json` ohne Salz an (ältere Fassung auf einem anderen Gerät), entsteht hier eines, das keiner kennt. Welcher Eintrag dann gilt, weiß `device-secrets` (Verzeichnis je Gerät); Apps mit einem Geheimnis je Konto oder Server nehmen dieses Modul
// darüber, nicht direkt.
// Grenze: ein kopierter Vault-Ordner trägt das Salz mit und teilt, wo der Schlüsselbund gemeinsam ist, die Einträge mit dem Original.
//
// **Umstieg.** `SecretComponent` speichert in `data.json` die Kennung eines Eintrags, den der Nutzer gewählt hat. Die Geheimnis-Zeile schreibt unter eine feste Kennung.
// `adoptLinkedSecret` legt den Wert des verknüpften Eintrags dort ab. Zusagen: der alte Eintrag bleibt; nichts wird gelöscht; ein anderer Wert unter der festen Kennung wird nie überschrieben (`conflict`); der Wert steht in keinem Ergebnis (und kann so nicht in
// `data.json` geraten); ist der Schlüsselbund nicht lesbar oder behält er den Wert nicht, bleibt die Verknüpfung, wie sie war.
//
// Salz und die Kennung `previous` sind keine Geheimnisse und gehören in `data.json`, weil der Schlüsselbund je Gerät ist, `data.json` aber wandert. Das Speichern nach `ensureVaultSalt` wird abgewartet: entsteht eine Kennung aus einem nicht gespeicherten Salz,
// entsteht beim nächsten Start eine andere, und der Eintrag ist verwaist. Verdrahtung im Plugin: Kopf von `device-secrets`.
import { errorMessage } from "../code-kit/error-message";
import { persistSecretValue } from "../code-kit/secret-value";
import { secretIdFor, type SecretStore } from "../code-kit/secrets";
import { sha256HexUtf8 } from "../code-kit/sha256";

/** Obsidians Obergrenze für eine Schlüsselbund-Kennung. */
export const SECRET_ID_MAX = 64;
const HASH_CHARS = 12;
const SALT_BYTES = 16;
const VAULT_SALT = /^[0-9a-f]{32}$/;

/** Ob `value` ein Salz aus `ensureVaultSalt` ist. */
export function isVaultSalt(value: string): boolean {
  return VAULT_SALT.test(value);
}

/** Das Salz dieses Vaults: ein gültiges aus `data.json` bleibt, sonst entsteht ein neues. Bei `changed` speichert das Plugin, bevor es eine Kennung bildet. */
export function ensureVaultSalt(current: string | undefined): { salt: string; changed: boolean } {
  if (current !== undefined && VAULT_SALT.test(current)) return { salt: current, changed: false };
  return { salt: Array.from(crypto.getRandomValues(new Uint8Array(SALT_BYTES)), (b) => b.toString(16).padStart(2, "0")).join(""), changed: true };
}

function salted(prefix: string, input: string, salt: string): string {
  if (!VAULT_SALT.test(salt)) throw new Error("secret-link: Vault-Salz fehlt oder stammt nicht aus ensureVaultSalt");
  const head = secretIdFor(prefix, input).slice(0, SECRET_ID_MAX - HASH_CHARS - 1).replace(/-+$/, "");
  return `${head}-${sha256HexUtf8(`${salt}\n${prefix}\n${input}`).slice(0, HASH_CHARS)}`;
}

/** Feste Kennung je Konto und Vault. `salt` aus `ensureVaultSalt`; wirft bei jeder anderen Form. */
export function secretIdWithin(prefix: string, id: string, salt: string): string {
  return salted(prefix, id, salt);
}

/** Feste Kennung je Host und Vault (Groß-/Kleinschreibung und Ränder zählen nicht; der Port zählt). Wirft bei leerem Host oder einem Salz, das nicht aus `ensureVaultSalt` stammt. */
export function secretIdForHost(prefix: string, host: string, salt: string): string {
  const name = host.trim().toLowerCase();
  if (name === "") throw new Error("secretIdForHost: leerer Host");
  return salted(prefix, name, salt);
}

export type AdoptedSecretState =
  /** Nichts verknüpft. */
  | "unlinked"
  /** Schon die feste Kennung, nichts zu übernehmen. */
  | "fixed"
  /** Der Wert liegt jetzt unter der festen Kennung. */
  | "adopted"
  /** Der alte Eintrag hat auf diesem Gerät keinen Wert. */
  | "missing"
  /** Unter der festen Kennung liegt ein anderer Wert als im verknüpften Eintrag: nichts geschrieben. Es gilt weiter der verknüpfte, bis in der Zeile neu getippt wird. */
  | "conflict"
  /** Nicht übernommen: kein Schlüsselbund, nicht lesbar oder der Wert blieb nicht liegen. */
  | "kept";

export interface AdoptedSecret {
  /** Die Kennung, die das Plugin ab jetzt führt und liest. */
  id: string;
  /** Die alte Kennung für weitere Geräte (`""`, wenn es keine gibt). */
  previous: string;
  state: AdoptedSecretState;
  /** `true`, wenn `id` oder `previous` vom Übergebenen abweicht: das Plugin speichert. */
  changed: boolean;
  /** Bei `"kept"`: warum. */
  error?: string;
}

/** Übernimmt einen per Auswahl verknüpften Eintrag unter die feste Kennung. Bei jedem Laden aufrufbar; löscht nie. Eine leere Verknüpfung heißt „entfernt“. */
export function adoptLinkedSecret(store: SecretStore | null, o: { linked: string; fixed: string; previous?: string }): AdoptedSecret {
  const before = o.previous ?? "";
  const done = (state: AdoptedSecretState, id: string, previous: string, error?: string): AdoptedSecret =>
    ({ id, previous, state, changed: id !== o.linked || previous !== before, ...(error !== undefined ? { error } : {}) });
  if (o.linked === "") return done("unlinked", "", "");
  if (store === null) return done("kept", o.linked, before);
  const moved = o.linked === o.fixed;
  const source = moved ? before : o.linked;
  let value: string;
  let occupant = "";
  try {
    // Führt `data.json` schon die feste Kennung (ein anderes Gerät hat umgestellt), gilt ein hier vorhandener Wert.
    if (moved && ((store.get(o.fixed) ?? "") !== "" || source === "" || source === o.fixed)) return done("fixed", o.fixed, before);
    value = store.get(source) ?? "";
    if (!moved) occupant = store.get(o.fixed) ?? "";
  } catch (e) {
    return done("kept", o.linked, before, errorMessage(e));
  }
  if (value === "") return done("missing", o.linked, before);
  // Welcher der beiden Werte neuer ist, sagt der Schlüsselbund nicht: eine gerade getippte Eingabe, deren Speichern in data.json ausblieb, oder ein Rest einer älteren Fassung. Keinen überschreiben.
  if (occupant !== "" && occupant !== value) return done("conflict", o.linked, before);
  const written = persistSecretValue(value, store, o.fixed);
  if (written.state !== "keychain") return done("kept", o.linked, before, written.error ?? "the keychain did not keep the value");
  return done("adopted", o.fixed, source);
}
