// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/core/adopt/service.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { DavCollection, Transport } from "../dav/types";
import { refreshCollection } from "../dav/refresh";
import { syncCollection } from "../dav/sync";
import { resolveHref } from "../dav/url";
import { parseContact } from "../ical";
import { parseEvents, primaryEvent } from "../ical";
import type { MappingProfile } from "../mirror/profile";
import { effectiveProfile, sourceOf, type Account, type CollectionConfig, type PluginSettings } from "../settings";
import type { SecretStore, StateStore } from "../sync/types";
import type { ServerItem } from "./match";
import { CoreError } from "../errors";
import { errorMessage } from "../../../../code-kit/error-message";

/** Strukturelle Teilmenge von `SyncDeps` (core/sync/types.ts) — jede `SyncDeps`-Instanz
 *  erfuellt dieses Interface automatisch, main.ts kann `this.deps` also direkt uebergeben,
 *  ohne einen zweiten Deps-Bau. */
export interface AdoptDeps {
  transportFor(account: Account, password: string): Transport;
  secrets: SecretStore;
  stateStore: StateStore;
  now(): Date;
}

function baseCollectionOf(col: CollectionConfig): DavCollection {
  return {
    href: col.href,
    kind: col.kind,
    displayName: col.displayName,
    readOnly: col.readOnly,
    ...(col.ctag ? { ctag: col.ctag } : {}),
    ...(col.syncToken ? { syncToken: col.syncToken } : {}),
  };
}

export interface SkippedItem {
  href: string;
  reason: string;
}

/** Baut aus dem rohen DAV-Objekt ein `ServerItem` — Kontakte 1:1, Termine nur der Master
 *  (`primaryEvent`, kein `recurrenceId`): Adoption verknuepft nur mit der Serien-Notiz,
 *  s. Kommentar in `plan.ts`. Ein Objekt, das nicht parst oder (bei Terminen) keinen
 *  Master enthaelt, wird uebersprungen statt den ganzen Ladevorgang abzubrechen — dieselbe
 *  Toleranz wie bei `applyDelta` (dort landet es als Fehler im Ergebnis) — der Grund wird
 *  aber NICHT mehr verschluckt: der Aufrufer bekommt ihn ueber `skipped` zurueck und zeigt
 *  ihn im Modal, statt dass ein kaputtes Objekt spurlos verschwindet. */
function itemFrom(col: CollectionConfig, href: string, etag: string, raw: string): { item: ServerItem } | { error: string } {
  try {
    if (col.kind === "addressbook") {
      const data = parseContact(raw);
      return { item: { uid: data.uid, href, kind: "contact", data, raw, etag } };
    }
    const data = primaryEvent(parseEvents(raw));
    return data ? { item: { uid: data.uid, href, kind: "event", data, raw, etag } } : { error: "kein Master-Termin in der Serie (nur Overrides)" };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/**
 * Laedt ALLE Objekte einer Sammlung fuer die Adoption — bewusst OHNE Zeitfenster (Adoption
 * soll auch weit zurueckliegende/zukuenftige Termine sehen) und mit `prev: undefined`
 * (erzwingt einen Vollabgleich ueber `syncCollection`, unabhaengig vom gespeicherten
 * Sync-Zustand — der laufende Mirror-Sync bleibt unberuehrt).
 */
export async function loadServerItems(
  deps: AdoptDeps,
  settings: PluginSettings,
  collectionId: string,
): Promise<{ items: ServerItem[]; profile: MappingProfile; source: string; col: DavCollection; skipped: SkippedItem[] }> {
  const colConfig = settings.collections.find((c) => c.id === collectionId);
  if (!colConfig) throw new CoreError("collectionNotFound", `Collection not found: ${collectionId}`, [collectionId]);
  const account = settings.accounts.find((a) => a.id === colConfig.accountId);
  if (!account) throw new CoreError("accountNotFound", `Account not found: ${colConfig.accountId}`, [colConfig.accountId]);
  const profile = effectiveProfile(settings, colConfig);
  if (!profile) throw new CoreError("profileNotFound", `Profile not found for collection: ${collectionId}`, [collectionId]);
  const secret = deps.secrets.get(account.secretId);
  if (secret === null || secret === "") throw new CoreError("noSecret", `No password stored for account: ${account.name}`, [account.name]);

  const transport = deps.transportFor(account, secret);
  const fresh = await refreshCollection(transport, baseCollectionOf(colConfig));
  const source = sourceOf(colConfig);
  const delta = await syncCollection(transport, fresh, undefined, { batchSize: settings.sync.batchSize });

  const items: ServerItem[] = [];
  const skipped: SkippedItem[] = [];
  for (const obj of delta.changed) {
    const result = itemFrom(colConfig, obj.href, obj.etag, obj.data);
    if ("item" in result) items.push(result.item);
    else skipped.push({ href: obj.href, reason: result.error });
  }
  for (const path of delta.undelivered) skipped.push({ href: resolveHref(fresh.href, path), reason: "the server lists this entry but did not deliver it" });
  return { items, profile, source, col: fresh, skipped };
}
