// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/core/mirror/filename.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { buildFilename } from "../../../../code-kit/filename-template";
import { slugify } from "../../../../code-kit/slug";
import { plainValue, unfoldLines } from "../../../../kit/vcard-raw-shape";
import type { ContactData } from "../ical";
import type { EventData } from "../ical";
import type { TodoData } from "../ical";
import { assertNever } from "./kind";
import type { MappingProfile, ProfileKind } from "./profile";

// Betreff/Name als Slug (ASCII, `-` als Trenner, kein `_`): so steht er zwischen den Unterstrichen der
// Namenskonvention `YYYY-MM-DD_kategorie_kuerzel_betreff`. 60 Zeichen wie mailstones Betreff-Slug.
const SLUG_MAX = 60;
const NAME_MAX = 120;
const slug = (s: string | undefined): string => slugify(s ?? "", { maxLength: SLUG_MAX });

export function filenameSubs(kind: ProfileKind, data: ContactData | EventData | TodoData): Record<string, string> {
  if (kind === "contact") {
    const c = data as ContactData;
    return { fn: c.fn ?? "", fn_slug: slug(c.fn), family: c.n?.family ?? "", given: c.n?.given ?? "", org: c.org?.[0] ?? "", uid: c.uid };
  }
  if (kind === "event") {
    const e = data as EventData;
    const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/.exec(e.start);
    return { title: e.summary ?? "", title_slug: slug(e.summary), start_date: m?.[1] ?? "", start_time: m?.[2] ? `${m[2]}-${m[3]}` : "", uid: e.uid };
  }
  if (kind === "todo") {
    const td = data as TodoData;
    // start UND due sind bei VTODO optional — beide Platzhalter muessen leer sein duerfen,
    // statt zu werfen: ein Nutzer darf "{due_date} {title}" in ein Aufgaben-Profil schreiben.
    const sub = (iso: string | undefined): string => /^(\d{4}-\d{2}-\d{2})/.exec(iso ?? "")?.[1] ?? "";
    return { title: td.summary ?? "", title_slug: slug(td.summary), start_date: sub(td.start), due_date: sub(td.due), uid: td.uid };
  }
  return assertNever(kind, "Dateiname");
}

/** `{fm:schluessel}` im Dateinamen-Schema: Literale aus `profile.onCreate` (Strings und Zahlen), die die Notiz
 *  beim Anlegen bekommt. Der Wert eines VERWALTETEN Feldes steht nicht zur Verfuegung — er aendert sich mit dem
 *  Server, der Dateiname einer bestehenden Notiz tut es nie. Fehlt der Schluessel, ist der Platzhalter leer. */
function withFrontmatterSubs(profile: MappingProfile, template: string, subs: Record<string, string>): { template: string; subs: Record<string, string> } {
  const out = { ...subs };
  const tpl = template.replace(/\{fm:(\w+)\}/g, (_w, key: string) => {
    const name = `fm_${key}`;
    const v = Object.hasOwn(profile.onCreate, key) ? profile.onCreate[key] : undefined;
    out[name] = typeof v === "string" || typeof v === "number" ? String(v) : "";
    return `{${name}}`;
  });
  return { template: tpl, subs: out };
}

export function noteBasename(profile: MappingProfile, data: ContactData | EventData | TodoData): string {
  const { template, subs } = withFrontmatterSubs(profile, profile.filename, filenameSubs(profile.kind, data));
  const name = buildFilename(template, subs, { fallbacks: ["{uid}"], lastResort: "dav-object", maxLength: NAME_MAX });
  // Ohne führenden Punkt (".NET Meetup"): versteckte Pfade indiziert Obsidian nicht, `createExclusive` wirft bei ihnen.
  return name.replace(/^[.\s]+/, "") || "dav-object";
}

export function notePath(profile: MappingProfile, basename: string, suffix?: number): string {
  const file = `${basename}${suffix ? ` (${suffix})` : ""}.md`;
  return profile.folder ? `${profile.folder}/${file}` : file;
}

const wordsIn = (text: string): string[] => text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Die Felder, aus denen `filenameSubs` einen Dateinamen bildet (Datum und Uhrzeit sind kurze Zahlen). Kein anderes: in den Bytes eines Fotos, in `VTIMEZONE` oder in `ROLE` steht fast jeder kurze Vorname. */
const NAMING = /^(?:[\w-]+\.)?(?:FN|N|ORG|SUMMARY|UID)(?=[;:])(?:"[^"]*"|[^":])*:/i;
const namingValues = (raw: string): string => unfoldLines(raw).split(/\r?\n/).flatMap((line) => { const head = NAMING.exec(line)?.[0]; return head === undefined ? [] : [plainValue(line.slice(head.length))]; }).join(" ");

/** Ob der Pfad ein Wort nennt, das weder in Titel, Name, Firma oder Kennung des geschützten Rohtexts noch im Muster des Profils steht, oder eines öfter als sie („Mai-Ausflug mit Mai“, ersetzt „Mai-Ausflug mit Person_…“). Eine Notiz behält ihren Dateinamen: Entstand er vor dem Pseudonymisieren, trägt er den Klarnamen, auch wenn ihr Inhalt
 *  längst ersetzt ist. Der Ordner zählt nur, wenn das Profil ihn aus Daten bildet (`Contacts/{fn}`). */
export function pathNames(path: string, raw: string, profile: MappingProfile | undefined): boolean {
  const literals = [profile?.filename, profile?.folder, "dav-object", ...Object.values(profile?.onCreate ?? {}).filter((v) => typeof v === "string")];
  const text = [namingValues(raw), ...literals].join(" ").normalize("NFC").toLowerCase();
  const [known, slugs] = [wordsIn(text), slugify(text).split("-")];
  const times = (word: string, last: boolean): number => {
    const ascii = slugify(word);
    return Math.max(known.filter((w) => w === word).length, ascii === "" ? 0 : slugs.filter((s) => s === ascii || (last && s.startsWith(ascii))).length);
  };
  const part = (/\{(?!year\})/.test(profile?.folder ?? "") ? path : (path.split("/").pop() ?? "")).replace(/(?: \(\d+\))?\.md$/, "");
  // Mitten im Wort endet nur ein Name, den die Längengrenze traf. Sonst ist der Anfang eines bekannten Worts ein eigenes: „Fahrt nach Frankfurt mit Frank“.
  const names = part.split("/");
  const clipped = (names.at(-1) ?? "").length === NAME_MAX || /[a-z0-9-]*$/.exec(part)?.[0].length === SLUG_MAX;
  return names.some((name, level) => {
    const words = wordsIn(name);
    return words.some((word, n) => !/^\d{1,4}$/.test(word)
      && words.slice(0, n + 1).filter((w) => w === word).length > times(word, clipped && level === names.length - 1 && n === words.length - 1));
  });
}
