// vendored from obsidian-kit@0.169.0, src/apps/calendar-notes/core/mirror/todo-values.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { TodoData } from "../ical";
import { isOpen } from "../ical";
import type { MappingProfile } from "./profile";
import type { ManagedValues } from "./fields";

/** RFC 5545 3.8.1.9: 1–4 hoch, 5 normal, 6–9 niedrig, 0 = undefiniert. */
export function priorityValue(p: MappingProfile, prio: number | undefined): string | undefined {
  if (prio === undefined || prio === 0) return undefined;
  const map = p.priorityMap;
  if (!map) return undefined;
  if (prio <= 4) return map.high;
  if (prio === 5) return map.normal;
  return map.low;
}

export function statusValue(p: MappingProfile, status: string | undefined): string | undefined {
  const map = p.statusMap;
  if (!map) return undefined; // lieber nichts schreiben als eine geratene Vokabel
  switch (status?.toUpperCase()) {
    case "COMPLETED": return map.completed;
    case "CANCELLED": return map.cancelled;
    case "IN-PROCESS": return map.inProcess;
    default: return map.needsAction; // fehlendes STATUS gilt als offen (RFC kennt keinen Default)
  }
}

export function todoValues(t: TodoData, profile: MappingProfile): ManagedValues {
  const v: ManagedValues = {};
  // Ein fehlender Wert ist `null`: hat der Spiegel ihn früher geschrieben, leert er ihn wie bei Kontakten und Terminen.
  const put = (serverField: string, value: string | number | boolean | string[] | undefined): void => {
    v[serverField] = value === undefined || value === "" ? null : value;
  };
  put("title", t.summary);
  put("due", t.due);
  put("start", t.start);
  put("allday", t.allDay);
  put("tzid", t.tzid);
  put("description", t.description);
  // Ohne Abbildung im Profil schreibt der Spiegel diese Felder nie, also leert er sie auch nicht.
  if (profile.statusMap) put("status", statusValue(profile, t.status));
  if (profile.priorityMap) put("priority", priorityValue(profile, t.priority));
  put("percent", t.percentComplete);
  put("completed", t.completed);
  put("rrule", t.rrule);
  put("last_modified", t.lastModified);
  v["categories"] = t.categories.length ? t.categories : null;
  return v;
}

export function renderTodoBlock(t: TodoData): string {
  const zeilen: string[] = [];
  if (t.due) zeilen.push(`- Fällig: ${t.due}`);
  if (t.percentComplete !== undefined) zeilen.push(`- Fortschritt: ${t.percentComplete} %`);
  if (t.description) zeilen.push("", t.description);
  return zeilen.join("\n");
}

/**
 * Offene Aufgaben liegen IMMER im Fenster — eine Aufgabe ohne Datum liegt sonst in keinem, und
 * das Zeitfenster der Termine traegt hier nicht (Spec § 7). Erledigte und abgebrochene nur,
 * solange ihr Abschluss im Fenster liegt; fehlt COMPLETED, entscheidet LAST-MODIFIED, und fehlt
 * auch das, wird gespiegelt statt archiviert (nichts annehmen).
 */
export function todoInWindow(t: TodoData, w: { start: Date; end: Date }): boolean {
  if (isOpen(t)) return true;
  const stamp = t.completed ?? t.lastModified;
  if (!stamp) return true;
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return true;
  return d >= w.start && d <= w.end;
}
