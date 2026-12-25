// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/obsidian/command-context.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { TFile, type App } from "obsidian";
import type { CommandContext, CommandTarget } from "../core/commands/types";
import type { MappingProfile } from "../core/mirror/profile";
import type { Account, CollectionConfig, PluginSettings } from "../core/settings";
import { revealText } from "../core/sync/execute";
import type { SyncDeps } from "../core/sync/types";
import { restoreDataLines } from "../../../kit/vcard-raw-shape";
import { buildAttendeeIndex } from "./plugin-host";
import { noteFields } from "./vault-notes";

export interface CommandContextInput {
  app: App;
  deps: SyncDeps;
  settings: PluginSettings;
  now: Date;
  profile: MappingProfile;
  collection: CollectionConfig;
  account: Account;
  target: CommandTarget;
  raw?: string;
  etag?: string;
  history?: CommandContext["history"];
}

/**
 * Baut den `CommandContext` aus bereits aufgeloestem Profil/Sammlung/Konto/Ziel — der
 * letzte, geteilte Schritt zwischen `CommandFlow` (Ziel aus Notiz-Frontmatter) und der
 * Plugin-API (Ziel aus `uid`+`source`, `src/obsidian/api.ts`): beide loesen ihr Ziel
 * UNTERSCHIEDLICH auf, bauen den Kontext danach aber IDENTISCH — inklusive des
 * `resolveContact`-Attendee-Index. Fix-Runde 1, Punkt 6: reine Extraktion (keine
 * Verhaltensaenderung); `history` wird hier miterfasst, weil `undo.last` (Punkt 0) ihn
 * braucht und beide Aufrufer ohnehin schon das volle `ObjectState` in der Hand haben.
 */
export function buildCommandContext(input: CommandContextInput): CommandContext {
  const { app, deps, settings, now, profile, collection, account, target, raw, etag, history } = input;
  const reveal = (text: string): string | undefined => { const r = revealText(deps, collection, text); return r.ok ? r.text : undefined; };
  return {
    now,
    rand: Math.random,
    profile,
    collection,
    account,
    target,
    // Ein Befehl vor dem ersten Abgleich nach dem Update träfe sonst auf einen Platzhalter im Serienende, und die Kalenderbibliothek machte daraus ein kaputtes Datum, das kein Rückweg mehr erkennt.
    ...(raw !== undefined ? { raw: restoreDataLines(raw, reveal) } : {}),
    ...(etag !== undefined ? { etag } : {}),
    ...(history !== undefined ? { history } : {}),
    ...(account.scheduling ? { scheduling: account.scheduling } : {}),
    resolveContact: buildAttendeeIndex(app, settings),
    reveal,
    noteInfo: (path: string) => {
      // `getAbstractFileByPath`: „exists“ meint jeden Eintrag, auch einen Ordner an diesem Pfad.
      const file = app.vault.getAbstractFileByPath(path);
      if (!file) return { exists: false };
      const uid: unknown = file instanceof TFile ? noteFields(app, file)?.[profile.uidField] : undefined;
      return { exists: true, ...(typeof uid === "string" && uid !== "" ? { uid } : {}) };
    },
  };
}
