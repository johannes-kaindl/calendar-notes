// vendored from obsidian-kit@0.145.0, src/apps/calendar-notes/core/mirror/profile-from-note.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { newId } from "../settings";
import {
  CONTACT_SERVER_FIELDS,
  EVENT_SERVER_FIELDS,
  defaultContactProfile,
  defaultEventProfile,
  type FmVal,
  type MappingProfile,
  type ProfileKind,
} from "./profile";
import { assertNever, nichtUnterstuetzt } from "./kind";

// Synonyme (klein geschrieben, deutsch/englisch) → Server-Feld. "title" gehört bewusst nur zur
// fn-Gruppe (Notiz-Titel = Personenname) — der Job-Titel hat dafür eigene Schlüssel
// (rolle/job_title/position), damit derselbe literale Key nicht in zwei Gruppen kollidiert.
const CONTACT_SYNONYMS: Record<string, string> = {
  email: "email",
  "e-mail": "email",
  mail: "email",
  mobil: "tel_cell",
  mobile: "tel_cell",
  handy: "tel_cell",
  phone_mobile: "tel_cell",
  telefon: "tel_home",
  phone: "tel_home",
  tel: "tel_home",
  festnetz: "tel_home",
  phone_work: "tel_work",
  telefon_arbeit: "tel_work",
  work_phone: "tel_work",
  organisation: "org",
  organization: "org",
  org: "org",
  firma: "org",
  company: "org",
  rolle: "title",
  job_title: "title",
  position: "title",
  website: "url",
  url: "url",
  web: "url",
  homepage: "url",
  adresse: "adr",
  address: "adr",
  anschrift: "adr",
  geburtstag: "bday",
  birthday: "bday",
  bday: "bday",
  name: "fn",
  title: "fn",
  fn: "fn",
};

const EVENT_SYNONYMS: Record<string, string> = {
  termin_start: "start",
  start: "start",
  beginn: "start",
  datum: "start",
  termin_ende: "end",
  end: "end",
  ende: "end",
  ort: "location",
  location: "location",
  online: "online",
  teilnehmer: "attendees",
  teilnehmer_extern: "attendees_extern",
  attendees: "attendees",
  link: "url",
  url: "url",
  title: "title",
  titel: "title",
  status: "status",
};

// Bewusst OHNE `event_uid` (Entscheidung 2026-08-30, an 24 Pallas-Terminnotizen gemessen): dessen
// Werte sind Apple-Kalender-UUIDs, also die Identitaet eines fremden Systems. `planAdoption`
// beschreibt `uidField` mit der Server-UID (`adopt/plan.ts`) und wuerde den Fremdbezug zerstoeren;
// zwei der gemessenen Notizen teilen sich denselben Wert. Wer es doch will, setzt `uidField` im
// Profil-JSON. Festgehalten als Pin in `tests/core/mirror/profile-from-note.test.ts`.
const UID_KEYS = ["vcard_uid", "ical_uid", "uid"];

// Ein Fremd-UID-Feld gilt nur dann als DAV-UID, wenn der Wert die Form einer Server-UID hat: UUID
// (8-4-4-4-12) oder `lokal@domain`. Gemessen im Pallas-Rollout (2026-10-14): 98 von 99 `vcard_uid`
// waren 16-stellige Hex-Kennungen eines anderen Systems. Nicht beantwortbar ist hier, ob der Wert
// auf dem Server vorkommt — die Ableitung laeuft ohne Serverstand.
const SERVER_UID_SHAPE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[^@\s]+@[^@\s]+)$/i;
function looksLikeServerUid(v: unknown): boolean {
  return typeof v === "string" && SERVER_UID_SHAPE.test(v.trim());
}
const ON_CREATE_KEYS = ["type", "status", "up"];

function synonymsFor(kind: ProfileKind): Record<string, string> {
  if (kind === "contact") return CONTACT_SYNONYMS;
  if (kind === "event") return EVENT_SYNONYMS;
  if (kind === "todo") return nichtUnterstuetzt(kind, "Profil aus Notiz (Synonyme)");
  return assertNever(kind, "Profil aus Notiz (Synonyme)");
}
function serverFieldsFor(kind: ProfileKind): readonly string[] {
  if (kind === "contact") return CONTACT_SERVER_FIELDS;
  if (kind === "event") return EVENT_SERVER_FIELDS;
  if (kind === "todo") return nichtUnterstuetzt(kind, "Profil aus Notiz (Serverfelder)");
  return assertNever(kind, "Profil aus Notiz (Serverfelder)");
}
function baseProfileFor(kind: ProfileKind): MappingProfile {
  if (kind === "contact") return defaultContactProfile();
  if (kind === "event") return defaultEventProfile();
  if (kind === "todo") return nichtUnterstuetzt(kind, "Profil aus Notiz (Basis)");
  return assertNever(kind, "Profil aus Notiz (Basis)");
}

/**
 * Leitet aus einer Beispiel-Notiz (Frontmatter) einen Mapping-Vorschlag ab: erkennt gängige
 * de/en-Feldnamen, übernimmt `type`/`status`/`up` verbatim ins onCreate und erkennt ein
 * abweichendes Uid-Feld (`vcard_uid`/`ical_uid`/`uid`), sofern sein Wert wie eine Server-UID
 * aussieht (sonst `dav_uid`, das Feld landet in `unmapped`). Das Ergebnis besteht `validateProfile`.
 */
export function suggestProfileFromNote(
  kind: ProfileKind,
  frontmatter: Record<string, unknown>,
  opts: { folder: string; name: string; rand: () => number },
): { profile: MappingProfile; mapped: Record<string, string>; unmapped: string[] } {
  const base = baseProfileFor(kind);
  const synonyms = synonymsFor(kind);
  const fields: Record<string, string | null> = {};
  for (const f of serverFieldsFor(kind)) fields[f] = null;

  // type/status/up sind fürs onCreate reserviert und stehen deshalb nie als Feld-Kandidaten zur
  // Verfügung — sonst würde z. B. ein Event mit "status: confirmed" gleichzeitig fields.status UND
  // onCreate.status befüllen. Der Server-Feld "status" bleibt in der Vorschlags-Suggestion also
  // immer unbelegt (null), auch wenn die Notiz eine literale "status"-Spalte trägt.
  const mapped: Record<string, string> = {};
  const keys = Object.keys(frontmatter);

  // `uhrzeit` hat kein Server-Gegenstück — VEVENT kennt nur volle Zeitstempel. Trägt eine Notiz
  // datum+uhrzeit, ist `datum → start` in der SCHREIB-Richtung zerstörerisch: der erste Sync
  // ersetzt das reine Datum durch "2026-09-01T10:00:00", und `uhrzeit` widerspricht ihm ab da.
  // Fürs FINDEN ist das Mapping entbehrlich — noteEventMoment() (adopt/match.ts) setzt datum und
  // uhrzeit selbst zusammen. Unterdrückt wird deshalb nur das Synonym, nicht der Schlüssel: gibt
  // es daneben ein `termin_start`, gewinnt das; sonst bleibt `start` leer und `datum` landet in
  // `unmapped`, damit die Notice es zeigt statt es stillschweigend fallen zu lassen.
  const lowerKeys = new Set(keys.map((k) => k.toLowerCase()));
  const suppressed = kind === "event" && lowerKeys.has("uhrzeit") ? "datum" : null;

  for (const key of keys) {
    if (ON_CREATE_KEYS.includes(key)) continue;
    if (suppressed !== null && key.toLowerCase() === suppressed) continue;
    const serverField = synonyms[key.toLowerCase()];
    if (serverField && Object.hasOwn(fields, serverField) && fields[serverField] === null) {
      fields[serverField] = key;
      mapped[serverField] = key;
    }
  }

  let uidField = base.uidField;
  for (const k of UID_KEYS) {
    if (Object.hasOwn(frontmatter, k) && looksLikeServerUid(frontmatter[k])) {
      uidField = k;
      break;
    }
  }

  const onCreate: Record<string, FmVal> = {};
  const onCreateHandled = new Set<string>();
  for (const k of ON_CREATE_KEYS) {
    if (!Object.hasOwn(frontmatter, k)) continue;
    const v = frontmatter[k];
    if (typeof v === "string" && v.length > 0) {
      onCreate[k] = v;
      onCreateHandled.add(k);
    } else if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string")) {
      onCreate[k] = v;
      onCreateHandled.add(k);
    }
    // sonst: unzulässiger Typ (z. B. Zahl/Objekt) → fällt unten in unmapped statt stillschweigend zu verschwinden
  }

  const unmapped = keys.filter((key) => {
    if (Object.values(mapped).includes(key)) return false;
    if (key === uidField) return false;
    if (ON_CREATE_KEYS.includes(key)) return !onCreateHandled.has(key);
    return true;
  });

  const profile: MappingProfile = {
    ...base,
    id: newId(kind === "contact" ? "profile-c" : "profile-e", opts.rand),
    name: opts.name,
    folder: opts.folder,
    uidField,
    fields,
    onCreate,
  };

  return { profile, mapped, unmapped };
}
