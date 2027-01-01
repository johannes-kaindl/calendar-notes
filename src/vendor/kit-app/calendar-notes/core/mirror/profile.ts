// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/mirror/profile.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { normalizeVaultDir } from "../../../../kit/vault-path";
export type ProfileKind = "contact" | "event" | "todo";
export type FmScalar = string | number | boolean;
export type FmVal = FmScalar | string[];

export interface StatusMap { needsAction: string; inProcess: string; completed: string; cancelled: string }
/** Nur bei kind "event": VEVENT-STATUS -> Vokabel des Vault-Felds, das `fields.status` benennt. */
export interface EventStatusMap { confirmed: string; tentative: string; cancelled: string }
export interface PriorityMap { high: string; normal: string; low: string }

export interface MappingProfile {
  id: string; name: string; kind: ProfileKind;
  folder: string; filename: string;
  uidField: string; sourceField: string; etagField: string; stateField: string; recurrenceIdField: string;
  fields: Record<string, string | null>;
  onCreate: Record<string, FmVal>;
  body: "block" | "none";
  attendeeLinks: boolean;
  /** Nur bei kind "todo": VTODO-Zustand → TaskNotes-Statuswert. Wird abgeleitet (§5 der Spec),
   *  nie im Code geraten. */
  statusMap?: StatusMap;
  priorityMap?: PriorityMap;
  /** Nur bei kind "event" und gesetztem `fields.status`; ohne sie steht der rohe Serverwert im Feld. */
  eventStatusMap?: EventStatusMap;
  /** Die beim Ableiten gelesene TaskNotes-specVersion — macht einen API-Bruch sichtbar. */
  taskNotesSpec?: string;
  /** Nur Termine und Aufgaben: Status der Notiz -> Unterordner von `folder` für NEUE Notizen. Ein unbekannter Status bleibt in `folder`. */
  statusFolders?: Record<string, string>;
}

export const CONTACT_SERVER_FIELDS = ["fn", "given", "family", "nickname", "email", "email_home", "email_work", "tel_cell", "tel_home", "tel_work", "org", "title", "role", "url", "adr", "bday", "note", "categories", "photo"] as const;
export const EVENT_SERVER_FIELDS = ["title", "start", "end", "allday", "tzid", "location", "url", "online", "description", "status", "rrule", "attendees", "attendees_extern", "organizer", "categories", "last_modified"] as const;
export const TODO_SERVER_FIELDS = ["title", "due", "start", "allday", "tzid", "description", "status", "priority", "percent", "completed", "rrule", "categories", "last_modified"] as const;

const IDENTITY = { uidField: "dav_uid", sourceField: "dav_source", etagField: "dav_etag", stateField: "dav_state", recurrenceIdField: "dav_recurrence_id" };

export function defaultContactProfile(): MappingProfile {
  return {
    id: "default-contact", name: "Contacts (default)", kind: "contact", folder: "Contacts", filename: "{fn}", ...IDENTITY,
    fields: {
      fn: "title", given: null, family: null, nickname: null,
      email: "email", email_home: null, email_work: null,
      tel_cell: "phone_mobile", tel_home: "phone", tel_work: "phone_work",
      org: "organization", title: "job_title", role: "role", url: "website", adr: "address", bday: "birthday",
      note: null, categories: "categories", photo: null,
    },
    onCreate: { type: "contact" }, body: "block", attendeeLinks: false,
  };
}

export function defaultEventProfile(): MappingProfile {
  return {
    id: "default-event", name: "Events (default)", kind: "event", folder: "Events", filename: "{start_date} {title}", ...IDENTITY,
    fields: {
      title: "title", start: "start", end: "end", allday: "all_day", tzid: null, location: "location", url: "url", online: "online",
      description: null, status: "event_status", rrule: "rrule", attendees: "attendees", attendees_extern: "attendees_extern", organizer: "organizer", categories: "categories", last_modified: null,
    },
    onCreate: { type: "event" }, body: "block", attendeeLinks: true,
  };
}

/** Mitgelieferte Vorlagen fuer die haeufigen Faelle — ein Dropdown statt Hand-JSON. `build()` liefert ein
 *  frisches Profil; der Aufrufer vergibt Id und Namen. */
export interface ProfileTemplate { key: "event" | "allday" | "contact" | "todo"; build(): MappingProfile }

export function profileTemplates(): ProfileTemplate[] {
  return [
    { key: "event", build: () => defaultEventProfile() },
    {
      // Ganztaegige Kalender (Geburtstage, Feiertage): kein Ende (DTEND ist bei VEVENT-Ganztags der
      // Folgetag, exklusiv), keine Zeitzone, kein Ort/Online; der Titel traegt die Aussage.
      key: "allday",
      build: () => {
        const d = defaultEventProfile();
        return { ...d, id: "template-allday", name: "All-day calendar", folder: "Events/All-day", filename: "{start_date} {title}",
          fields: { ...d.fields, end: null, tzid: null, location: null, online: null, attendees: null, attendees_extern: null, organizer: null } };
      },
    },
    { key: "contact", build: () => defaultContactProfile() },
    { key: "todo", build: () => defaultTodoProfile() },
  ];
}

export function defaultTodoProfile(): MappingProfile {
  return {
    id: "default-todo", name: "Tasks (default)", kind: "todo", folder: "Tasks", filename: "{title}", ...IDENTITY,
    fields: {
      title: "title", due: "due", start: "scheduled", allday: "all_day", tzid: null,
      description: null, status: "status", priority: "priority", percent: null,
      completed: "completedDate", rrule: "recurrence", categories: "tags", last_modified: null,
    },
    onCreate: { type: "task" }, body: "block", attendeeLinks: false,
    statusMap: { needsAction: "open", inProcess: "in-progress", completed: "done", cancelled: "done" },
    priorityMap: { high: "high", normal: "normal", low: "low" },
  };
}

export function fmKeyFor(p: MappingProfile, serverField: string): string | null {
  const v = Object.hasOwn(p.fields, serverField) ? p.fields[serverField] : null;
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function identityKeys(p: MappingProfile): string[] {
  return [p.uidField, p.sourceField, p.etagField, p.stateField, p.recurrenceIdField];
}

/** Das Profil einer aufgelösten Serie: ohne eigene Angabe steht der Link zur Serie im Feld `series` (`series: null` schaltet ihn ab). */
export function seriesProfile(p: MappingProfile): MappingProfile {
  return Object.hasOwn(p.fields, "series") || Object.values(p.fields).includes("series") ? p : { ...p, fields: { ...p.fields, series: "series" } };
}

/** Die Felder einer Notiz, deren Wert vom Server kommt. Was nur `onCreate` setzt, gehört nicht dazu: das hat die Person selbst eingetragen.
 *  `fields` sind die Felder der Notiz: Ist sie ein einzelnes Vorkommen, trägt der Link zur Serie den Titel vom Server, auch wenn das Profil dieses Feld nicht nennt. */
export function serverKeys(profile: MappingProfile, fields?: Record<string, unknown>): string[] {
  const p = profile.kind === "event" && fields?.[profile.recurrenceIdField] ? seriesProfile(profile) : profile;
  return [...identityKeys(p), ...Object.values(p.fields).filter((k): k is string => typeof k === "string" && k !== "")];
}

/** Felder, die nur zusammen stimmen: ein von Hand verlegter Beginn mit dem Ende des Servers ergäbe einen Termin, der vor seinem Beginn endet. */
const BOUND_FIELDS: Record<MappingProfile["kind"], readonly string[]> = { event: ["start", "end", "allday", "tzid"], todo: ["status", "completed", "percent"], contact: [] };

export function boundKeys(p: MappingProfile): string[] {
  return BOUND_FIELDS[p.kind].map((f) => fmKeyFor(p, f)).filter((k) => k !== null);
}

export function managedKeys(p: MappingProfile): string[] {
  const out = [...identityKeys(p)];
  for (const v of Object.values(p.fields)) if (typeof v === "string" && v.length > 0 && !out.includes(v)) out.push(v);
  return out;
}

/** Die Schlüssel, deren Wert vom Server kommt: ohne die Kennungen und ohne einen Status, den der Nutzer über seine eigene Abbildung weiterschaltet. */
export function mirroredKeys(p: MappingProfile): string[] {
  const own = new Set([...identityKeys(p), p.kind === "event" && p.eventStatusMap ? fmKeyFor(p, "status") : null]);
  return [...managedKeys(p), ...(p.kind === "event" && !Object.hasOwn(p.fields, "series") ? ["series"] : [])].filter((k) => !own.has(k));
}

/** A profile as the JSON the settings export and edit, and the CLI answers with. */
export function profileJson(p: MappingProfile): string {
  return JSON.stringify(p, null, 2);
}

export function validateProfile(p: unknown): { ok: true; profile: MappingProfile } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!p || typeof p !== "object") return { ok: false, errors: ["Profil ist kein Objekt"] };
  const o = p as Record<string, unknown>;
  const str = (k: string, required = true): string => {
    const v = o[k];
    if (typeof v !== "string" || (required && v.length === 0)) { errors.push(`${k} fehlt oder ist leer`); return ""; }
    return v;
  };
  const id = str("id"), name = str("name"), filename = str("filename"), folderRaw = str("folder", false);
  const kind = o["kind"];
  if (kind !== "contact" && kind !== "event" && kind !== "todo") errors.push("kind muss contact, event oder todo sein");
  const ids = { uidField: str("uidField"), sourceField: str("sourceField"), etagField: str("etagField"), stateField: str("stateField"), recurrenceIdField: str("recurrenceIdField") };
  const idVals = Object.values(ids);
  if (new Set(idVals).size !== idVals.length) errors.push("Identitäts-Felder müssen verschieden sein");
  const fields: Record<string, string | null> = {};
  const rawFields = o["fields"];
  const seenTargets = new Set<string>();
  if (!rawFields || typeof rawFields !== "object") errors.push("fields fehlt");
  else for (const [k, v] of Object.entries(rawFields as Record<string, unknown>)) {
    if (v === null || v === "") { fields[k] = null; continue; }
    if (typeof v !== "string") { errors.push(`fields.${k} muss String oder null sein`); continue; }
    if (idVals.includes(v)) errors.push(`fields.${k} kollidiert mit Identitäts-Feld ${v}`);
    if (seenTargets.has(v)) errors.push(`fields: Frontmatter-Key "${v}" ist mehrfach zugeordnet`);
    seenTargets.add(v);
    fields[k] = v;
  }
  const onCreate: Record<string, FmVal> = {};
  const rawOn = o["onCreate"];
  if (rawOn && typeof rawOn === "object") for (const [k, v] of Object.entries(rawOn as Record<string, unknown>)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") onCreate[k] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) onCreate[k] = v;
    else errors.push(`onCreate.${k} hat unzulässigen Typ`);
  }
  const rawBody = o["body"];
  if (rawBody !== undefined && rawBody !== "block" && rawBody !== "none") errors.push("body muss block oder none sein");
  const body: "block" | "none" = rawBody === "none" ? "none" : "block";
  const rawAttendeeLinks = o["attendeeLinks"];
  if (rawAttendeeLinks !== undefined && typeof rawAttendeeLinks !== "boolean") errors.push("attendeeLinks muss ein boolean sein");
  const attendeeLinks = rawAttendeeLinks === undefined ? true : rawAttendeeLinks === true;
  const strMap = <K extends string>(raw: unknown, keys: readonly K[], label: string): Record<K, string> | undefined => {
    if (raw === undefined) return undefined;
    if (!raw || typeof raw !== "object") { errors.push(`${label} ist kein Objekt`); return undefined; }
    const src = raw as Record<string, unknown>;
    const out = {} as Record<K, string>;
    for (const k of keys) {
      const v = src[k];
      if (typeof v !== "string" || v.length === 0) { errors.push(`${label}.${k} fehlt oder ist leer`); return undefined; }
      out[k] = v;
    }
    return out;
  };
  const statusMap = strMap(o["statusMap"], ["needsAction", "inProcess", "completed", "cancelled"] as const, "statusMap");
  const eventStatusMap = strMap(o["eventStatusMap"], ["confirmed", "tentative", "cancelled"] as const, "eventStatusMap");
  if (eventStatusMap && kind !== "event") errors.push("eventStatusMap gibt es nur bei kind event");
  const priorityMap = strMap(o["priorityMap"], ["high", "normal", "low"] as const, "priorityMap");
  const rawFolders = o["statusFolders"];
  let statusFolders: Record<string, string> | undefined;
  if (rawFolders !== undefined) {
    if (!rawFolders || typeof rawFolders !== "object" || Array.isArray(rawFolders) || Object.values(rawFolders).some((v) => typeof v !== "string")) errors.push("statusFolders muss Status auf Unterordner abbilden");
    else statusFolders = rawFolders as Record<string, string>;
    if (kind === "contact") errors.push("statusFolders gibt es nicht bei kind contact");
  }
  const specRaw = o["taskNotesSpec"];
  if (specRaw !== undefined && typeof specRaw !== "string") errors.push("taskNotesSpec muss ein String sein");
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    profile: {
      id, name, kind: kind as ProfileKind, folder: normalizeVaultDir(folderRaw), filename, ...ids, fields, onCreate, body, attendeeLinks,
      ...(statusMap ? { statusMap } : {}), ...(priorityMap ? { priorityMap } : {}), ...(eventStatusMap ? { eventStatusMap } : {}),
      ...(typeof specRaw === "string" ? { taskNotesSpec: specRaw } : {}), ...(statusFolders ? { statusFolders } : {}),
    },
  };
}
