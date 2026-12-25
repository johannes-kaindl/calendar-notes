// vendored from obsidian-kit@0.169.0, src/apps/calendar-notes/core/mirror/folder.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Ordner einer NEUEN Notiz: Vorlage des Profils mit Platzhaltern (`{fn}`, `{year}`, die des Dateinamens) und Unterordner je Status. Vorhandene Notizen ziehen nie um.
// Werte vom Server sind fremd: jedes eingesetzte Stück wird wie ein Dateiname bereinigt, `.`/`..` und führende Punkte fallen weg, ein Ausbruch aus dem Ordner ist so nicht möglich.
import { buildFilename } from "../../../../code-kit/filename-template";
import type { ContactData, EventData, TodoData } from "../ical";
import { eventStatusValue } from "./event-status";
import type { ManagedValues } from "./fields";
import { filenameSubs } from "./filename";
import { fmKeyFor, type MappingProfile } from "./profile";

const PLACEHOLDER = /\{\w+\}/;
const PLACEHOLDERS = /\{\w+\}/g;

/** Ein Ordner aus seinen Stücken: leere, `.` und `..` fallen weg. */
function joined(segments: string[]): string {
  return segments.filter((s) => s !== "" && s !== "." && s !== "..").join("/");
}

function statusFolderOf(profile: MappingProfile, values: ManagedValues): string {
  if (!profile.statusFolders) return "";
  const key = fmKeyFor(profile, "status");
  const mapped = key === null ? null : profile.eventStatusMap ? eventStatusValue(profile.eventStatusMap, typeof values["status"] === "string" ? values["status"] : null) : values["status"];
  const status = mapped ?? profile.onCreate[key ?? "status"];
  const sub = typeof status === "string" && Object.hasOwn(profile.statusFolders, status) ? profile.statusFolders[status]! : "";
  return joined(sub.split(/[\\/]+/).map((s) => s.trim().replace(/^\.+/, "")));
}

export function noteFolder(profile: MappingProfile, data: ContactData | EventData | TodoData, values: ManagedValues): string {
  let folder = profile.folder;
  if (PLACEHOLDER.test(folder)) {
    const subs: Record<string, string> = filenameSubs(profile.kind, data);
    const date = subs["start_date"] || subs["due_date"] || "";
    subs["year"] = date.slice(0, 4);
    folder = joined(folder.split("/").map((segment) => (PLACEHOLDER.test(segment)
      ? buildFilename(segment, subs, { maxLength: 80 }).replace(/^[.\s]+|[.\s]+$/g, "")
      : segment)));
  }
  const sub = statusFolderOf(profile, values);
  return sub ? joined([...folder.split("/"), sub]) : folder;
}

/** Der Teil des Zielordners vor dem ersten Platzhalter: dort liegen alle Notizen dieses Profils. */
export function staticFolder(profile: MappingProfile): string {
  const segments = profile.folder.split("/");
  const at = segments.findIndex((s) => PLACEHOLDER.test(s));
  return at < 0 ? profile.folder : segments.slice(0, at).join("/");
}

/** Ob eine Notiz im Ordnermuster des Profils liegt (ganzes Muster, nicht nur der Teil vor dem ersten Platzhalter; Unterordner zählen mit). Nennt sie einen anderen `type` als das Profil beim
 *  Anlegen, gehört sie nicht dazu; besteht das Muster nur aus Platzhaltern, muss sie genau diesen `type` tragen (sonst gälte jede Notiz des Vaults). */
export function inProfileFolder(profile: MappingProfile, path: string, type: unknown): boolean {
  const segments = profile.folder.split("/").filter((s) => s !== "");
  if (segments.length === 0) return false;
  const pattern = segments.map((s) => s.split(PLACEHOLDERS).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join("/");
  if (!new RegExp(`^${pattern}/`).test(path)) return false;
  const wanted = profile.onCreate["type"];
  if (wanted === undefined) return segments.some((s) => !PLACEHOLDER.test(s));
  if (type === undefined || type === null || type === "") return segments.some((s) => !PLACEHOLDER.test(s));
  return type === wanted;
}
