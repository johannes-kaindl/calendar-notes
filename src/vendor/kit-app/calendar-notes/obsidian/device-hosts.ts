// vendored from obsidian-kit@0.172.0, src/apps/calendar-notes/obsidian/device-hosts.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Welche Server das Passwort eines Kontos auf DIESEM Gerät bekommen darf. `account.hosts` wandert mit `data.json` und wird aus den Sammlungen abgeleitet, wenn eine Datei das Feld nicht trägt.
// Hier zählt deshalb nur, was dieses Gerät beim ersten Sehen des Kontos vorfand und was es selbst geprüft hat. Was später in der Datei dazukommt, nimmt erst „Verbindung prüfen“ auf.
// Der Vermerk gilt je Server der Kontoadresse: Kehrt eine frühere zurück, gilt ihrer wieder; für eine neue gilt nur ihr eigener Server. Festgehalten wird erst, wenn hier ein Passwort liegt:
// Ein Konto, das ein anderes Gerät gerade einrichtet, kommt in mehreren Schritten an. Nimmt der Gerätespeicher nichts an, gilt der Vermerk bis zum Beenden.
import { endpointOrigin } from "../../../kit/endpoint-origin";
import { createDeviceStore, deviceJson, type DeviceStorageApp } from "../../../kit-obsidian/device-store";
import { isRecord } from "../../../code-kit/is-record";
import type { Account } from "../core/settings";

/** Konto → Server der Kontoadresse → weitere Server. */
type Known = Record<string, Record<string, string[]>>;
type Noted = Pick<Account, "id" | "baseUrl" | "hosts" | "secretId">;
const BASES_MAX = 8;

export interface DeviceHosts {
  /** Die Server neben dem der Kontoadresse, an die das Passwort gehen darf. Liegt hier ein Passwort, wird ein noch fehlender Vermerk jetzt festgehalten. */
  allowed(account: Noted): string[];
  /** Beim Laden, nach jedem Einlesen und vor jedem Speichern. */
  note(accounts: readonly Noted[]): void;
  /** Die Erkennung auf diesem Gerät hat diese Server genannt. */
  learned(account: Noted, hosts: readonly string[]): void;
}

function parseKnown(json: unknown): Known | undefined {
  if (!isRecord(json)) return undefined;
  const out: Known = {};
  for (const [id, bases] of Object.entries(json)) {
    if (!isRecord(bases)) continue;
    const entries = Object.entries(bases).filter((e): e is [string, unknown[]] => Array.isArray(e[1]));
    out[id] = Object.fromEntries(entries.map(([base, hosts]) => [base, hosts.filter((h): h is string => typeof h === "string" && h !== "")]));
  }
  return out;
}

export function deviceHosts(app: DeviceStorageApp, pluginId: string, holds: (account: Noted) => boolean = () => true): DeviceHosts {
  const value = createDeviceStore(app, pluginId).value<Known>("account-hosts", deviceJson<Known>({}, parseKnown));
  let unsaved: Known | null = null;
  const load = (): Known => unsaved ?? value.get();
  const baseOf = (account: Noted): string => endpointOrigin(account.baseUrl) ?? "";
  const put = (id: string, base: string, hosts: string[]): void => {
    const others = Object.entries(load()[id] ?? {}).filter(([b]) => b !== base).slice(1 - BASES_MAX);
    const next = { ...load(), [id]: Object.fromEntries([...others, [base, hosts]]) };
    unsaved = value.set(next).ok ? null : next;
  };
  const allowed = (account: Noted): string[] => {
    const base = baseOf(account), seen = load()[account.id];
    const known = seen?.[base];
    if (known) return known;
    const hosts = seen ? [] : [...(account.hosts ?? [])];
    if (holds(account)) put(account.id, base, hosts);
    return hosts;
  };
  return {
    allowed,
    note: (accounts) => { for (const account of accounts) allowed(account); },
    learned(account, hosts) { put(account.id, baseOf(account), [...new Set(hosts)]); },
  };
}
