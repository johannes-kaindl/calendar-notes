// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/obsidian/account-secrets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { accountSecretId as kitSecretId, adoptAccountSecrets as kitAdopt } from "../../../kit-obsidian/account-secrets";
import type { Account, PluginSettings } from "../core/settings";
import type { SecretStore } from "../../../code-kit/secrets";

/** Die Schluesselbund-Kennung eines Kontos: fest je Konto UND Vault (Salz), Kit `account-secrets`. */
export function accountSecretId(settings: Pick<PluginSettings, "vaultSalt">, accountId: string): string {
  return kitSecretId("calendar-notes", settings.vaultSalt, accountId);
}

/** Uebernimmt die Eintraege aller Konten unter ihre feste Kennung (Kit `account-secrets`) und gibt neue Einstellungen zurueck. */
export function adoptAccountSecrets(settings: PluginSettings, secrets: SecretStore, restored = false): { settings: PluginSettings; changed: boolean; conflicts: Account[] } {
  const r = kitAdopt("calendar-notes", settings.vaultSalt, settings.accounts, secrets, restored);
  return { settings: r.changed ? { ...settings, accounts: r.accounts } : settings, changed: r.changed, conflicts: r.conflicts };
}
