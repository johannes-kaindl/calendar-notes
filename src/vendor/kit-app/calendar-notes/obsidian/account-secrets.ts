// vendored from obsidian-kit@0.155.0, src/apps/calendar-notes/obsidian/account-secrets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { adoptLinkedSecret, secretIdWithin } from "../../../kit-obsidian/secret-link";
import type { Account, PluginSettings } from "../core/settings";
import type { SecretStore } from "../../../code-kit/secrets";

/** Die Schluesselbund-Kennung eines Kontos: fest je Konto UND Vault (Salz), weil der Schluesselbund am Telefon allen Vaults gemeinsam ist. */
export function accountSecretId(settings: Pick<PluginSettings, "vaultSalt">, accountId: string): string {
  return secretIdWithin("calendar-notes", accountId, settings.vaultSalt);
}

/** Uebernimmt bei jedem Laden den Eintrag jedes Kontos unter seine feste Kennung (`adoptLinkedSecret`: loescht und ueberschreibt nichts).
 *  `conflicts` sind die Konten, unter deren fester Kennung ein anderer Wert liegt: die Verknuepfung bleibt, bis neu getippt wird. */
export function adoptAccountSecrets(settings: PluginSettings, secrets: SecretStore): { settings: PluginSettings; changed: boolean; conflicts: Account[] } {
  const conflicts: Account[] = [];
  let changed = false;
  const accounts = settings.accounts.map((account) => {
    const r = adoptLinkedSecret(secrets, { linked: account.secretId, fixed: accountSecretId(settings, account.id), previous: account.previousSecretId ?? "" });
    if (r.state === "conflict") conflicts.push(account);
    if (!r.changed) return account;
    changed = true;
    const { previousSecretId: _dropped, ...rest } = account;
    return { ...rest, secretId: r.id, ...(r.previous !== "" ? { previousSecretId: r.previous } : {}) };
  });
  return { settings: changed ? { ...settings, accounts } : settings, changed, conflicts };
}
