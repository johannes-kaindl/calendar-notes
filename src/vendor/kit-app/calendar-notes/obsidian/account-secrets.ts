// vendored from obsidian-kit@0.173.0, src/apps/calendar-notes/obsidian/account-secrets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { accountSecretId as kitSecretId, accountSecretUses, adoptAccountSecrets as kitAdopt } from "../../../kit-obsidian/account-secrets";
import { secretTarget, type DeviceSecrets, type SecretUse } from "../../../kit-obsidian/device-secrets";
import type { Account, PluginSettings } from "../core/settings";

/** Die Schluesselbund-Kennung eines Kontos: fest je Konto UND Vault (Salz), Kit `account-secrets`. */
export function accountSecretId(settings: Pick<PluginSettings, "vaultSalt">, accountId: string): string {
  return kitSecretId("calendar-notes", settings.vaultSalt, accountId);
}

/** Wohin das Passwort eines Kontos geht: Server und Benutzername. */
const targetOf = (a: Account): string => secretTarget(a.baseUrl, a.username);

/** Vor jedem Speichern an `DeviceSecrets.follow`: ein hier geaenderter Server nimmt das Passwort mit. */
export function secretUses(settings: Pick<PluginSettings, "vaultSalt" | "accounts">): SecretUse[] {
  return accountSecretUses("calendar-notes", settings.vaultSalt, settings.accounts, targetOf);
}

/** Stellt fest, welcher Eintrag je Konto auf diesem Geraet gilt (Kit `account-secrets`), und gibt neue Einstellungen zurueck; die immer uebernehmen, bei `changed` speichern. */
export function adoptAccountSecrets(settings: PluginSettings, secrets: DeviceSecrets): { settings: PluginSettings; changed: boolean; conflicts: Account[]; moved: Account[] } {
  const { accounts, ...found } = kitAdopt("calendar-notes", settings.vaultSalt, settings.accounts, secrets, targetOf);
  return { settings: accounts === settings.accounts ? settings : { ...settings, accounts }, ...found };
}
