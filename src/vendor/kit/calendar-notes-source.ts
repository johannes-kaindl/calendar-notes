// vendored from obsidian-kit@0.169.0, src/pure/calendar-notes-source.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Vertrag zwischen `calendar-notes` (Anbieter der API) und seinen Abnehmern `mailstone` (Mail-Transport) und `pseudonymizer` (Kontakte, unten): EINE Quelle statt zweier Kopien, Muster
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

/** Konsumenten-Ausschnitt „erkannte Person als Kontakt anlegen oder ergänzen“ (pseudonymizer). Gelesen wird mit
 *  `readPluginApi(app, CALENDAR_NOTES_PLUGIN_ID, isCalendarNotesContactsApi)`, bei jedem Gebrauch frisch. Geschrieben wird nur über `plan` und, nach Bestätigung,
 *  `execute`; calendar-notes besitzt das Anlegen. Die Sammlungen nennt `collections()` (auch leere); ältere calendar-notes-Stände haben die Methode nicht, dann kennt der Abnehmer sie nur aus den Kontakten (`contactCollections`). */
export interface CnContact {
  uid: string;
  source: string;
  collectionId: string;
  data: { fn: string; emails: { value: string }[]; tels: { value: string }[] };
}
export interface CnError { error: string }
export interface CnPlan { summary: string; diff: { field: string; before?: string; after?: string }[] }
export type CnExecuteResult = { ok: true; resynced?: boolean } | { ok: false; conflict?: boolean; error?: string };
export type CnTargetRef = { uid: string; source: string } | { new: true; collectionId: string; source?: string };
/** Eine aktive Kontakt-Sammlung. `source` (`accountId/collectionId`) ist eindeutig und gehört mit in das Ziel eines neuen Kontakts. */
export interface CnContactCollection {
  collectionId: string;
  source: string;
  displayName: string;
  pseudonymize: "off" | "if-available" | "required";
}

export interface CalendarNotesContactsApi {
  version?: number;
  apiVersion?: number;
  contacts(q?: { query?: string; collectionId?: string }): Promise<CnContact[] | CnError>;
  /** Additiv zur API 1: fehlt bei älteren Ständen, die Formprüfung verlangt sie nicht. */
  collections?(): CnContactCollection[];
  plan(commandId: string, input: Record<string, unknown>, target: CnTargetRef): Promise<CnPlan | CnError>;
  execute(plan: CnPlan): Promise<CnExecuteResult | CnError>;
}

/** Form-Prüfung statt Vertrauen. `apiVersion` gewinnt, wo es da ist. */
export function isCalendarNotesContactsApi(v: unknown): v is CalendarNotesContactsApi {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (o.apiVersion ?? o.version) === CALENDAR_NOTES_API_VERSION && ["contacts", "plan", "execute"].every((m) => typeof o[m] === "function");
}

/** Sammlungen, die aus den Kontakten bekannt sind, je `source` einmal. */
export function contactCollections(contacts: readonly CnContact[]): { source: string; collectionId: string; count: number }[] {
  const out = new Map<string, { source: string; collectionId: string; count: number }>();
  for (const c of contacts) {
    const had = out.get(c.source);
    if (had) had.count += 1;
    else out.set(c.source, { source: c.source, collectionId: c.collectionId, count: 1 });
  }
  return [...out.values()];
}
