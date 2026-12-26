// vendored from obsidian-kit@0.171.2, src/obsidian/account-secrets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// obsidian-kit/src/obsidian/account-secrets.ts
//
// Schlüsselbund-Kennung je Konto und der Umstieg aller Konten darauf, über `secret-link`. Herkunft: calendar-notes und mailstone `obsidian/account-secrets.ts` (bis auf die Plugin-Kennung gleich).
// Liegt neben `secret-link` in der Obsidian-Schicht, weil es an Obsidians Kennungs-Regel hängt.
//
// Unterschied der Herkunft: calendar-notes gab neue Einstellungen zurück, mailstone änderte die Konten an Ort und Stelle. Hier: neue Konten-Objekte, unveränderte bleiben dieselben, ohne Änderung bleibt auch das Array dasselbe.
// Wer sein Einstellungs-Objekt behalten muss (Tab und Dienste halten die Referenz), schreibt `settings.accounts = r.accounts`; beide Aufrufe laufen direkt nach dem Einlesen, wo noch niemand ein einzelnes Konto hält.
import type { SecretStore } from "../code-kit/secrets";
import { adoptLinkedSecret, secretIdWithin } from "./secret-link";

/** Was ein Konto dafür tragen muss. `previousSecretId` ist die Kennung für weitere Geräte und fehlt, wenn es keine gibt. */
export interface SecretAccount {
  id: string;
  secretId: string;
  previousSecretId?: string;
  /** Name des Kontos im Schlüsselbund, wenn er von `id` abweicht: für ein Konto, dessen Eintrag unter `id` nicht mehr gelten darf (zwei Konten teilten sich die `id`), dessen `id` aber anderswo steht. */
  secretKey?: string;
}

/** Die Schlüsselbund-Kennung eines Kontos: fest je Plugin, Konto UND Vault (Salz), weil der Schlüsselbund am Telefon allen Vaults gemeinsam sein kann (siehe `secret-link`). */
export function accountSecretId(pluginId: string, vaultSalt: string, accountId: string): string {
  return secretIdWithin(pluginId, accountId, vaultSalt);
}

/** Übernimmt bei jedem Laden den Eintrag jedes Kontos unter seine feste Kennung (`adoptLinkedSecret`: löscht und überschreibt nichts).
 *  `conflicts` sind die Konten, unter deren fester Kennung ein anderer Wert liegt: es bleibt beim bisherigen, bis neu getippt wird.
 *  Bei `changed` speichert das Plugin. `vaultSalt` aus `ensureVaultSalt`, vorher gespeichert; `restored` von dort (siehe `adoptLinkedSecret`). */
export function adoptAccountSecrets<A extends SecretAccount>(
  pluginId: string,
  vaultSalt: string,
  accounts: A[],
  secrets: SecretStore | null,
  restored = false,
): { accounts: A[]; changed: boolean; conflicts: A[] } {
  const conflicts: A[] = [];
  let changed = false;
  const next = accounts.map((account) => {
    const r = adoptLinkedSecret(secrets, { linked: account.secretId, fixed: accountSecretId(pluginId, vaultSalt, account.secretKey ?? account.id), previous: account.previousSecretId ?? "", restored });
    if (r.state === "conflict") conflicts.push(account);
    if (!r.changed) return account;
    changed = true;
    const moved: A = { ...account, secretId: r.id };
    if (r.previous === "") delete moved.previousSecretId;
    else moved.previousSecretId = r.previous;
    return moved;
  });
  return { accounts: changed ? next : accounts, changed, conflicts };
}
