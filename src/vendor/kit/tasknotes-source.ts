// vendored from obsidian-kit@0.169.0, src/pure/tasknotes-source.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Das fremde Plugin TaskNotes als Quelle (W47 F10): Form prüfen, Einstellungen und Statuskatalog lesen, Aufgabe anlegen. Gelesen mit `readTaskNotesApi`
 *  (`obsidian/capability-apis`), bei JEDEM Gebrauch frisch.
 *
 *  **Gemessen 2026-12-13** an den installierten `main.js` 5.2.0 und 5.1.1: `plugin.api` hat `apiVersion 1`; `api.tasks.create(data)` und `api.createTask(data)` sind derselbe
 *  Schreibweg (beide vorhanden); `api.model` hat `info/config/validateTask/validatePatch` und legt NICHTS an; `model.config()` liefert `statuses` als Kopie der
 *  Einstellung `customStatuses` (`value`, `label`, `color`, `isCompleted`, `order`, …); `api.catalog.statuses()` liefert dieselben. Ältere Stände: mailstone maß 4.12.5
 *  (`tasks.create`, `model.config`); 4.18.1 ist hier nicht installiert und ungemessen.
 *
 *  Bestes Exemplar mailstone `obsidian/tasknotes-bridge.ts` (Weg `tasks.create`) und calendar-notes `obsidian/tasknotes.ts` (Katalog: eine fremde Zeile verwirft alles).
 *  `hasCapability` wird nicht gefragt (mailstone 4.12.5: `"tasks.create"` war `false`, obwohl der Aufruf ging). Benannter Unterschied: `tasknotes-provider` ruft die direkten
 *  Methoden (`listTasks`, `updateTask`, …) mit eigener Formprüfung, dieser Vertrag deckt nur Lesen der Einstellungen und Anlegen. */
import { errorMessage } from "../code-kit/error-message";
import { isRecord } from "../code-kit/is-record";

export const TASKNOTES_PLUGIN_ID = "tasknotes";
export const TASKNOTES_API_VERSION = 1;

/** Eingabe von `tasks.create`: nur die Felder, die die Träger setzen (`due`, nicht `dueDate`; ein Link geht in `details`). */
export interface TaskNotesTaskInput {
  title: string;
  status?: string;
  priority?: string;
  due?: string;
  scheduled?: string;
  details?: string;
  tags?: string[];
  projects?: string[];
  contexts?: string[];
}

export interface TaskNotesApi {
  apiVersion: number;
  tasks: { create(data: TaskNotesTaskInput): Promise<unknown> };
  model: { config(): unknown };
}

export interface TaskNotesStatus {
  value: string;
  label: string;
  isCompleted: boolean;
  color: string | null;
  order: number;
}

export function isTaskNotesApi(x: unknown): x is TaskNotesApi {
  if (!isRecord(x) || x.apiVersion !== TASKNOTES_API_VERSION) return false;
  return isRecord(x.tasks) && typeof x.tasks.create === "function" && isRecord(x.model) && typeof x.model.config === "function";
}

/** Die wirksamen Einstellungen (`model.config()`), `null` bei Wurf oder fremder Form. */
export function readTaskNotesConfig(api: TaskNotesApi): Record<string, unknown> | null {
  try {
    const config = api.model.config();
    return isRecord(config) ? config : null;
  } catch {
    return null;
  }
}

/** Der Statuskatalog in der gelieferten Reihenfolge; `null`, wenn er fehlt oder eine Zeile fremd ist (nie ein halber Katalog). */
export function readTaskNotesStatuses(api: TaskNotesApi): TaskNotesStatus[] | null {
  const raw = readTaskNotesConfig(api)?.statuses;
  if (!Array.isArray(raw)) return null;
  const out: TaskNotesStatus[] = [];
  for (const e of raw as unknown[]) {
    if (!isRecord(e) || typeof e.value !== "string" || typeof e.isCompleted !== "boolean" || typeof e.order !== "number") return null;
    out.push({ value: e.value, label: typeof e.label === "string" ? e.label : e.value, isCompleted: e.isCompleted, color: typeof e.color === "string" ? e.color : null, order: e.order });
  }
  return out;
}

/** Legt eine Aufgabe an (ein Schreibvorgang im Vault; die Bestätigung des Nutzers gehört dem Aufrufer). Wirft nie. `path` ist die brauchbare Identität, leer, wenn die Antwort keinen nennt. */
export async function createTaskNotesTask(api: TaskNotesApi, input: TaskNotesTaskInput): Promise<{ ok: true; path: string } | { ok: false; message: string }> {
  try {
    const result = await api.tasks.create(input);
    return { ok: true, path: isRecord(result) && typeof result.path === "string" ? result.path : "" };
  } catch (e) {
    return { ok: false, message: errorMessage(e) };
  }
}
