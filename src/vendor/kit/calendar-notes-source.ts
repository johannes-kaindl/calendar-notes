// vendored from obsidian-kit@0.160.0, src/pure/calendar-notes-source.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Vertrag zwischen `calendar-notes` (Anbieter der API) und `mailstone` (Mail-Transport): EINE Quelle statt zweier Kopien, Muster
 *  `pure/endpoint-source`. Träger: calendar-notes `core/commands/imip.ts` (`ImipMessage`), `core/api/types.ts` (`MailTransport`) und
 *  `obsidian/plugin-host.ts` (`isMailTransport`); mailstone `core/api/calendar-notes-transport.ts` (Kopie) und
 *  `obsidian/calendar-notes-bridge.ts` (Guard). Die Kopie stammt aus der Zeit getrennter Repos, der Grund ist entfallen. Dass der Guard
 *  `apiVersion` UND `version` liest, hat einen Grund und bleibt: ältere calendar-notes-Stände tragen nur `version` (Kit-Vertrag).
 *  Lesen mit `readPluginApi(app, CALENDAR_NOTES_PLUGIN_ID, isCalendarNotesMailApi)`, bei jedem Gebrauch frisch. */

export const CALENDAR_NOTES_PLUGIN_ID = "calendar-notes";
export const CALENDAR_NOTES_API_VERSION = 1;

/** RFC 6047 iMIP. `from` ist eine Absender-Konto-ID aus `MailTransport.accounts()`, kein Adress-String. */
export interface ImipMessage {
  method: "REQUEST" | "CANCEL" | "REPLY";
  from: string;
  to: string[];
  subject: string;
  text: string;
  ics: string;
}

/** Was ein Versand-Plugin an `registerMailTransport` übergibt. */
export interface MailTransport {
  id: string;
  label: string;
  accounts(): Promise<{ id: string; address: string; label: string }[]>;
  send(msg: ImipMessage): Promise<{ ok: true; messageId?: string } | { ok: false; error: string }>;
}

/** Der Ausschnitt der calendar-notes-API, den ein Transport-Plugin braucht. */
export interface CalendarNotesMailApi {
  /** Kit-Vertrag; ältere calendar-notes-Stände tragen nur dieses Feld. */
  version?: number;
  /** Plugin-eigene Zählung, dieselbe Zahl wie `version`. */
  apiVersion?: number;
  registerMailTransport(t: MailTransport): { ok: true } | { error: string };
  unregisterMailTransport(id: string): unknown;
}

/** Prüfung beim Anbieter: der Transport ist fremder Code. */
export function isMailTransport(v: unknown): v is MailTransport {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === "string" && o.id !== "" && typeof o.label === "string" && o.label !== ""
    && typeof o.accounts === "function" && typeof o.send === "function";
}

/** Prüfung beim Abnehmer. `apiVersion` gewinnt, wo es da ist. */
export function isCalendarNotesMailApi(v: unknown): v is CalendarNotesMailApi {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (o.apiVersion ?? o.version) === CALENDAR_NOTES_API_VERSION
    && typeof o.registerMailTransport === "function" && typeof o.unregisterMailTransport === "function";
}
