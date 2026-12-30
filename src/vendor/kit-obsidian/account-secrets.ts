// vendored from obsidian-kit@0.172.0, src/obsidian/account-secrets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// obsidian-kit/src/obsidian/account-secrets.ts
//
// Schlüsselbund-Kennung je Konto und der Umstieg aller Konten darauf, über `device-secrets`. Herkunft: calendar-notes und mailstone `obsidian/account-secrets.ts` (bis auf die Plugin-Kennung gleich).
// Liegt neben `device-secrets` in der Obsidian-Schicht, weil es an Obsidians Kennungs-Regel hängt.
//
// Unterschied der Herkunft: calendar-notes gab neue Einstellungen zurück, mailstone änderte die Konten an Ort und Stelle. Hier: neue Konten-Objekte, unveränderte bleiben dieselben, ohne Änderung bleibt auch das Array dasselbe.
// Wer sein Einstellungs-Objekt behalten muss (Tab und Dienste halten die Referenz), schreibt `settings.accounts = r.accounts`; beide Aufrufe laufen direkt nach dem Einlesen, wo noch niemand ein einzelnes Konto hält.
import type { DeviceSecrets, SecretUse } from "./device-secrets";
import { isVaultSalt, secretIdWithin } from "./secret-link";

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

function secretUseOf<A extends SecretAccount>(pluginId: string, vaultSalt: string, account: A, targetOf: (account: A) => string): SecretUse {
  const name = account.secretKey ?? account.id;
  return { account: name, target: targetOf(account), fixed: accountSecretId(pluginId, vaultSalt, name) };
}

/** Wofür jedes Konto sein Geheimnis benutzt, für `DeviceSecrets.follow`. `targetOf` nennt Server und Benutzername (`secretTarget`). Ohne gültiges Salz gibt es noch keine Kennung und nichts zu nennen. */
export function accountSecretUses<A extends SecretAccount>(pluginId: string, vaultSalt: string, accounts: readonly A[], targetOf: (account: A) => string): SecretUse[] {
  return isVaultSalt(vaultSalt) ? accounts.map((account) => secretUseOf(pluginId, vaultSalt, account, targetOf)) : [];
}

/** Stellt bei jedem Einlesen fest, welcher Eintrag je Konto auf diesem Gerät gilt (`DeviceSecrets.resolve`: löscht und überschreibt nichts). `accounts` immer übernehmen, bei `changed` speichern.
 *  `conflicts` sind Konten mit zwei verschiedenen Werten (der zuletzt hier benutzte gilt), `moved` solche, deren Server oder Benutzername ein anderes Gerät geändert hat (nichts wird gelesen, bis neu getippt ist); beide nennt jedes Gerät je Anlass einmal.
 *  `vaultSalt` aus `DeviceSecrets.vaultSalt`, vorher gespeichert. */
export function adoptAccountSecrets<A extends SecretAccount>(
  pluginId: string,
  vaultSalt: string,
  accounts: A[],
  secrets: DeviceSecrets,
  targetOf: (account: A) => string,
): { accounts: A[]; changed: boolean; conflicts: A[]; moved: A[] } {
  const conflicts: A[] = [];
  const moved: A[] = [];
  let changed = false;
  const next = accounts.map((account) => {
    const before = account.previousSecretId ?? "";
    const r = secrets.resolve({ ...secretUseOf(pluginId, vaultSalt, account, targetOf), linked: account.secretId, previous: before });
    if (r.notice === "conflict") conflicts.push(account);
    if (r.notice === "target") moved.push(account);
    if (r.changed) changed = true;
    if (r.id === account.secretId && r.previous === before) return account;
    const own: A = { ...account, secretId: r.id };
    if (r.previous === "") delete own.previousSecretId;
    else own.previousSecretId = r.previous;
    return own;
  });
  return { accounts: next.some((a, i) => a !== accounts[i]) ? next : accounts, changed, conflicts, moved };
}
