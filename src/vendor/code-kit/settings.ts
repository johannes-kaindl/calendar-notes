// vendored from code-kit@0.115.0, src/ts/pure/settings.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { isRecord } from "./is-record";

/** Shallow-Merge gespeicherter Plugin-Settings über Defaults — das gemeinsame
 *  `Object.assign({}, DEFAULTS, await loadData())`-Muster der Plugins, plus Referenz-Schutz:
 *  Default-*Werte* werden eine Ebene tief geklont (Arrays slice(), Plain-Objects Spread),
 *  damit das Ergebnis nie Array-/Objekt-Referenzen mit dem Defaults-Objekt teilt
 *  (sonst mutiert ein `settings.list.push(...)` die Defaults). `raw` wird nicht geklont —
 *  es kommt frisch aus `JSON.parse` (loadData). Unbekannte raw-Felder bleiben erhalten
 *  (Forward-Compat; vault-crews' `lastRuns` hängt daran). null/non-object raw → Default-Kopie. */
export function mergeSettings<T extends object>(defaults: T, raw: unknown): T {
  const base: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(defaults)) {
    base[key] = Array.isArray(value)
      ? value.slice()
      : value !== null && typeof value === "object"
        ? { ...value }
        : value;
  }
  if (raw !== null && typeof raw === "object") Object.assign(base, raw);
  return base as T;
}

/** Moves a renamed setting key in a stored settings object, once: call it on the raw `loadData()` result BEFORE merging the defaults, and save when it
 *  answers `true`. A value already under `to` wins (a newer version wrote it, or a sync brought it); `from` is removed either way, so the second run finds
 *  nothing and answers `false`. `false`, `0`, `""` and `null` are values; a stored `undefined` is not carried. Only own keys count, and anything that is no
 *  record is left alone. Changes `raw` in place. Origin: the settings alignment of obsidian-kit (2026-12-06), where one row replaces differently named keys
 *  (`openOnStartup`, `openViewOnStartup` → `openSidebarOnStartup`). */
export function adoptRenamedKey(raw: unknown, from: string, to: string): boolean {
  if (!isRecord(raw) || from === to || !Object.prototype.hasOwnProperty.call(raw, from)) return false;
  const value = raw[from];
  const taken = Object.prototype.hasOwnProperty.call(raw, to) && raw[to] !== undefined;
  if (!taken && value !== undefined) raw[to] = value;
  delete raw[from];
  return true;
}
