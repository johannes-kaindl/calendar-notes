// vendored from obsidian-kit@0.169.0, src/pure/tasknotes-provider.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Werkzeug-Anbieter für das fremde Plugin TaskNotes (W48 F11/E32, gehoben aus app `koda-agent`): macht aus dessen direkter In-App-Schnittstelle
 *  (`plugin.api.listTasks`, `createTask`, …; gemessen an 4.18.4, `isDesktopOnly: false`) einen Anbieter nach dem Kit-Vertrag `tool-provider`.
 *  Er legt NICHTS selbst an, sondern reicht durch: Feld-Mapping, Standardwerte, Ordner und Dateiname gehören TaskNotes. Jeder Schreibvorgang fragt
 *  vorher (`confirm`, Vertrag (d)); gelöscht wird nur über `api.deleteTask` (TaskNotes beachtet die Papierkorb-Einstellung des Vaults).
 *  Fehlt TaskNotes oder die Schnittstelle, ist `tools()` leer. Anbindung an das Plugin-Register: `obsidian/tasknotes-tool-provider`.
 *
 *  `tasknotes-source` ist ein anderer Zugang zum selben Plugin (`apiVersion 1`, `tasks.create`, `model.config`): nur lesen und anlegen. */
import { visibleLine } from "../code-kit/visible-line";
import { cell } from "./note-fields";
import type { ProviderCallOptions, ProviderResult, ProviderToolDef, ToolLang, ToolProviderApi } from "./tool-provider";

/** Die Teilmenge der TaskNotes-API, die der Adapter braucht. Bewusst locker getippt: es ist ein fremder Vertrag, der Adapter prüft die Form selbst. */
export interface TaskNotesDirectApi {
  listTasks(query?: unknown): Promise<TaskNotesTaskInfo[]>;
  createTask(data: Record<string, unknown>): Promise<TaskNotesTaskInfo>;
  updateTask(path: string, patch: Record<string, unknown>): Promise<TaskNotesTaskInfo>;
  completeTask(path: string): Promise<TaskNotesTaskInfo>;
  deleteTask(path: string): Promise<void>;
  getTask?(path: string): Promise<TaskNotesTaskInfo | null>;
  /** Kataloge (synchron). Gemessen an 4.18.4: `updateTask` prüft den Status NICHT, ein unbekannter Wert landet in der Datei: der Adapter prüft selbst. */
  getStatuses?(): Array<{ value: string; isCompleted?: boolean }>;
  getPriorities?(): Array<{ value: string }>;
}

export interface TaskNotesTaskInfo {
  path: string;
  title: string;
  status?: string;
  priority?: string;
  due?: string;
  scheduled?: string;
  tags?: string[];
  projects?: string[];
  contexts?: string[];
  archived?: boolean;
  completedDate?: string;
}

/** `true`, wenn `x` die Methoden hat, die der Adapter ruft. Form prüfen, nicht Vorhandensein (LESSONS 2026-09-25). */
export function isTaskNotesDirectApi(x: unknown): x is TaskNotesDirectApi {
  if (x === null || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  return ["listTasks", "createTask", "updateTask", "completeTask", "deleteTask"].every((m) => typeof o[m] === "function");
}

const LIST_CAP = 50;

type Text = Record<ToolLang, string>;
const T = (de: string, en: string): Text => ({ de, en });
const pick = (t: Text, lang: ToolLang): string => t[lang];

const SCHEMA_FIELDS = {
  title: { type: "string", description: "Task title." },
  status: { type: "string", description: "Status value as TaskNotes defines it (e.g. the one shown in its status list). Optional." },
  priority: { type: "string", description: "Priority value as TaskNotes defines it. Optional." },
  due: { type: "string", description: "Due date as YYYY-MM-DD (optionally with time, YYYY-MM-DDTHH:mm). Optional." },
  scheduled: { type: "string", description: "Scheduled date, same format as due. Optional." },
  tags: { type: "array", items: { type: "string" }, description: "Tags without the leading #. Optional." },
  details: { type: "string", description: "Free text for the task body. Optional." },
} as const;

/** Die Werte der Kataloge als Liste; leer, wenn TaskNotes sie nicht nennt oder der Aufruf wirft. */
function catalog(read: (() => Array<{ value: string }>) | undefined): string[] {
  try {
    return read ? read().map((x) => x.value).filter((v) => typeof v === "string" && v !== "") : [];
  } catch {
    return [];
  }
}

function defs(lang: ToolLang, api: TaskNotesDirectApi | null, readTool: string | undefined): ProviderToolDef[] {
  const d = (de: string, en: string): string => pick(T(de, en), lang);
  const statuses = catalog(api?.getStatuses?.bind(api));
  const priorities = catalog(api?.getPriorities?.bind(api));
  const fields = {
    ...SCHEMA_FIELDS,
    status: { type: "string", description: statuses.length > 0 ? d(`Status. Erlaubt: ${statuses.join(", ")}. Optional.`, `Status. Allowed: ${statuses.join(", ")}. Optional.`) : SCHEMA_FIELDS.status.description },
    priority: { type: "string", description: priorities.length > 0 ? d(`Priorität. Erlaubt: ${priorities.join(", ")}. Optional.`, `Priority. Allowed: ${priorities.join(", ")}. Optional.`) : SCHEMA_FIELDS.priority.description },
  };
  const readHint = readTool === undefined ? "" : d(` Den Inhalt einer Aufgabe liest du danach mit ${readTool}.`, ` Read a task's content afterwards with ${readTool}.`);
  return [
    {
      name: "tasknotes_list",
      description: d(
        `Listet Aufgaben aus TaskNotes (Pfad, Titel, Status, Priorität, Fälligkeit). Höchstens ${LIST_CAP} Zeilen; die Kopfzeile nennt die Gesamtzahl.${readHint}`,
        `Lists tasks from TaskNotes (path, title, status, priority, due). At most ${LIST_CAP} lines; the first line gives the total.${readHint}`,
      ),
      parameters: {
        type: "object",
        properties: {
          status: { type: "string", description: d("Nur Aufgaben mit diesem Status. Optional.", "Only tasks with this status. Optional.") },
          text: { type: "string", description: d("Nur Aufgaben, deren Titel diesen Text enthält (ohne Groß/Klein). Optional.", "Only tasks whose title contains this text (case-insensitive). Optional.") },
          include_done: { type: "boolean", description: d("Auch erledigte und archivierte Aufgaben. Standard: nein.", "Include completed and archived tasks. Default: no.") },
        },
        required: [],
      },
      writes: false,
    },
    {
      name: "tasknotes_create",
      description: d(
        "Legt eine Aufgabe über TaskNotes an (Ordner, Dateiname und Feld-Mapping bestimmt TaskNotes). Der Nutzer wird vorher gefragt.",
        "Creates a task through TaskNotes (folder, file name and field mapping are TaskNotes' own). The user is asked first.",
      ),
      parameters: { type: "object", properties: { ...fields }, required: ["title"] },
      writes: true,
    },
    {
      name: "tasknotes_update",
      description: d(
        "Ändert Felder einer bestehenden Aufgabe (Pfad aus tasknotes_list). Nur die genannten Felder ändern sich. Der Nutzer wird vorher gefragt.",
        "Changes fields of an existing task (path from tasknotes_list). Only the named fields change. The user is asked first.",
      ),
      parameters: { type: "object", properties: { path: { type: "string", description: d("Pfad der Aufgabe.", "Path of the task.") }, ...fields }, required: ["path"] },
      writes: true,
    },
    {
      name: "tasknotes_complete",
      description: d(
        "Hakt eine Aufgabe ab (setzt den ersten Erledigt-Status von TaskNotes). Der Nutzer wird vorher gefragt.",
        "Marks a task as done (sets TaskNotes' first completed status). The user is asked first.",
      ),
      parameters: { type: "object", properties: { path: { type: "string", description: d("Pfad der Aufgabe.", "Path of the task.") } }, required: ["path"] },
      writes: true,
    },
    {
      name: "tasknotes_delete",
      description: d(
        "Löscht eine Aufgabe über TaskNotes (je nach Einstellung des Vaults in den Papierkorb). Der Nutzer wird immer vorher gefragt.",
        "Deletes a task through TaskNotes (to the trash, depending on the vault setting). The user is always asked first.",
      ),
      parameters: { type: "object", properties: { path: { type: "string", description: d("Pfad der Aufgabe.", "Path of the task.") } }, required: ["path"] },
      writes: true,
    },
  ];
}

const FIELDS = ["title", "status", "priority", "due", "scheduled", "details"] as const;

function str(x: unknown): string | undefined {
  return typeof x === "string" && x.trim() !== "" ? x.trim() : undefined;
}

/** Die vom Modell genannten Felder, geprüft: unbekannte Felder fallen weg (der Vertrag erlaubt dem Wirt, sie zu ignorieren), Typfehler sind `bad-args`. */
function pickFields(args: Record<string, unknown>): { ok: true; fields: Record<string, unknown> } | { ok: false; field: string } {
  const fields: Record<string, unknown> = {};
  for (const k of FIELDS) {
    if (args[k] === undefined || args[k] === null) continue;
    const v = str(args[k]);
    if (v === undefined) return { ok: false, field: k };
    fields[k] = v;
  }
  if (args.tags !== undefined && args.tags !== null) {
    if (!Array.isArray(args.tags) || args.tags.some((t) => typeof t !== "string")) return { ok: false, field: "tags" };
    const tags = (args.tags as string[]).map((t) => t.replace(/^#/, "").trim()).filter((t) => t !== "");
    if (tags.length > 0) fields.tags = tags;
  }
  return { ok: true, fields };
}

/** Status und Priorität gegen die Kataloge von TaskNotes: kanonischer Wert (Schreibweise des Katalogs) oder ein Fehler mit den erlaubten Werten. */
function checkCatalogs(fields: Record<string, unknown>, api: TaskNotesDirectApi, lang: ToolLang): { ok: true } | { ok: false; field: string; message: string } {
  for (const [field, read] of [["status", api.getStatuses?.bind(api)], ["priority", api.getPriorities?.bind(api)]] as const) {
    const given = fields[field];
    if (typeof given !== "string") continue;
    const allowed = catalog(read);
    if (allowed.length === 0) continue; // ohne Katalog nicht raten
    const hit = allowed.find((v) => v.toLowerCase() === given.toLowerCase());
    if (hit === undefined) {
      return { ok: false, field, message: pick(T(`${field} "${given}" gibt es in TaskNotes nicht. Erlaubt: ${allowed.join(", ")}.`, `${field} "${given}" does not exist in TaskNotes. Allowed: ${allowed.join(", ")}.`), lang) };
    }
    fields[field] = hit;
  }
  return { ok: true };
}

function errorText(e: unknown): { code?: string; message: string } {
  const o = (e !== null && typeof e === "object" ? e : {}) as { code?: unknown; message?: unknown };
  return { ...(typeof o.code === "string" ? { code: o.code } : {}), message: typeof o.message === "string" && o.message !== "" ? o.message : String(e) };
}

/** So viele Zeichen eines Werts, des Titels und eines Pfads zeigt die Bestätigung. */
const SHOWN_VALUE = 80;
const SHOWN_NAME = 200;

/** Ein Text vom Modell für die Bestätigung: einzeilig, ohne unsichtbare Zeichen (sie könnten einen Wert als einen anderen ausgeben), in Anführungszeichen, wenn er den Trenner der Zeile
 *  enthält. Was gekürzt ist, endet in „…“ und nennt die ganze Länge: ein stiller Schnitt sähe aus wie der ganze Text. */
function shown(text: string, max: number, lang: ToolLang): string {
  const flat = visibleLine(text, Math.max(1, text.length));
  if (flat === "") return pick(T("(nur unsichtbare Zeichen)", "(only invisible characters)"), lang);
  const cut = visibleLine(flat, max, { ellipsis: true });
  const length = Array.from(flat).length;
  return cut === flat ? cell(cut) : `${cell(cut)} ${pick(T(`(${length} Zeichen)`, `(${length} characters)`), lang)}`;
}

/** Die Werte, die geschrieben werden, je Feld eine Angabe. Ohne sie sagt der Nutzer Ja zu Feldnamen. Gerufen nach `checkCatalogs`: gezeigt wird der Wert, der in die Datei geht. */
function shownValues(fields: Record<string, unknown>, lang: ToolLang): string {
  return Object.entries(fields).map(([field, value]) => `${field}: ${shown(Array.isArray(value) ? value.join(", ") : String(value), SHOWN_VALUE, lang)}`).join(" · ");
}

const line = (t: TaskNotesTaskInfo): string =>
  [t.path, t.title, t.status ?? "-", t.priority ?? "-", t.due ?? "-"].map((s) => String(s).replace(/\s+/g, " ")).join(" | ");

const isDone = (t: TaskNotesTaskInfo, completed: ReadonlySet<string>): boolean =>
  (t.completedDate !== undefined && t.completedDate !== "") || t.archived === true || (t.status !== undefined && completed.has(t.status));

export interface TaskNotesProviderOptions {
  /** Name des Lese-Werkzeugs des Wirts; die Beschreibung von `tasknotes_list` verweist darauf. Ohne ihn entfällt der Satz. */
  readTool?: string;
  /** Pfade (oder Muster), die `tasknotes_create` anfasst; Vertrag (e) verlangt eine vollständige Liste, und TaskNotes wählt den Dateinamen selbst. Ohne Angabe `**`. Ein Wirt, dessen Bestätigung ein Mensch liest und der die Zeile nicht zeigen will, gibt `[]`. */
  createPaths?: () => string[];
}

/** Der Anbieter. `getApi` liest bei JEDEM Aufruf frisch (das Plugin kann zur Laufzeit an- oder abgeschaltet werden); `isCompleted(status)`
 *  fragt, ob ein Status als erledigt gilt (TaskNotes kennt sie in `statusManager`, der Adapter nicht). */
export function createTaskNotesProvider(getApi: () => TaskNotesDirectApi | null, options: TaskNotesProviderOptions = {}): ToolProviderApi {
  return {
    version: 1,
    tools(opts) {
      const api = getApi();
      return api === null ? [] : defs(opts?.lang ?? "en", api, options.readTool);
    },
    async executeTool(name: string, args: Record<string, unknown>, opts?: ProviderCallOptions): Promise<ProviderResult> {
      const lang: ToolLang = opts?.lang ?? "en";
      const api = getApi();
      if (api === null) return { ok: false, reason: "unavailable", detail: "tasknotes-missing", message: pick(T("TaskNotes ist nicht geladen.", "TaskNotes is not loaded."), lang) };
      const known = defs(lang, api, options.readTool).find((d) => d.name === name);
      if (known === undefined) return { ok: false, reason: "unknown-tool", message: `${name}` };
      const confirm = async (summary: string, paths: string[]): Promise<ProviderResult | null> => {
        const yes = opts?.confirm ? await opts.confirm({ summary, paths }).catch(() => false) : false;
        return yes ? null : { ok: false, reason: "needs-confirm", message: pick(T("Der Nutzer hat nicht bestätigt.", "The user did not confirm."), lang) };
      };
      const fail = (e: unknown): ProviderResult => {
        const { code, message } = errorText(e);
        return { ok: false, reason: "failed", message: code ? `${message} (${code})` : message };
      };
      try {
        switch (name) {
          case "tasknotes_list": {
            const all = await api.listTasks();
            const status = str(args.status)?.toLowerCase();
            const text = str(args.text)?.toLowerCase();
            const completed = new Set((() => { try { return api.getStatuses?.() ?? []; } catch { return []; } })().filter((x) => x.isCompleted === true).map((x) => x.value));
            const rows = all.filter((t) => (args.include_done === true || !isDone(t, completed))
              && (status === undefined || (t.status ?? "").toLowerCase() === status)
              && (text === undefined || t.title.toLowerCase().includes(text)));
            const shown = rows.slice(0, LIST_CAP);
            const head = rows.length > shown.length
              ? pick(T(`${rows.length} Aufgaben, die ersten ${shown.length}:`, `${rows.length} tasks, the first ${shown.length}:`), lang)
              : pick(T(`${rows.length} Aufgaben:`, `${rows.length} tasks:`), lang);
            return { ok: true, content: [head, ...shown.map(line)].join("\n"), data: shown };
          }
          case "tasknotes_create": {
            const title = str(args.title);
            if (title === undefined) return { ok: false, reason: "bad-args", field: "title", message: pick(T("title fehlt.", "title is missing."), lang) };
            const f = pickFields(args);
            if (!f.ok) return { ok: false, reason: "bad-args", field: f.field, message: `${f.field}` };
            const c = checkCatalogs(f.fields, api, lang);
            if (!c.ok) return { ok: false, reason: "bad-args", field: c.field, message: c.message };
            const others = Object.fromEntries(Object.entries(f.fields).filter(([field]) => field !== "title"));
            const what = [shown(title, SHOWN_NAME, lang), ...(Object.keys(others).length === 0 ? [] : [shownValues(others, lang)])].join(" · ");
            const no = await confirm(pick(T(`Aufgabe anlegen: ${what}`, `Create task: ${what}`), lang), options.createPaths?.() ?? ["**"]);
            if (no) return no;
            const t = await api.createTask({ ...f.fields, title });
            return { ok: true, content: pick(T(`Aufgabe angelegt: ${line(t)}`, `Task created: ${line(t)}`), lang), data: t };
          }
          case "tasknotes_update": {
            const path = str(args.path);
            if (path === undefined) return { ok: false, reason: "bad-args", field: "path", message: pick(T("path fehlt.", "path is missing."), lang) };
            const f = pickFields(args);
            if (!f.ok) return { ok: false, reason: "bad-args", field: f.field, message: `${f.field}` };
            if (Object.keys(f.fields).length === 0) return { ok: false, reason: "bad-args", field: "title", message: pick(T("Kein Feld zum Ändern genannt.", "No field to change was named."), lang) };
            const c = checkCatalogs(f.fields, api, lang);
            if (!c.ok) return { ok: false, reason: "bad-args", field: c.field, message: c.message };
            const what = `${shown(path, SHOWN_NAME, lang)} · ${shownValues(f.fields, lang)}`;
            const no = await confirm(pick(T(`Aufgabe ändern: ${what}`, `Change task: ${what}`), lang), [path]);
            if (no) return no;
            const t = await api.updateTask(path, f.fields);
            return { ok: true, content: pick(T(`Aufgabe geändert: ${line(t)}`, `Task changed: ${line(t)}`), lang), data: t };
          }
          case "tasknotes_complete": {
            const path = str(args.path);
            if (path === undefined) return { ok: false, reason: "bad-args", field: "path", message: pick(T("path fehlt.", "path is missing."), lang) };
            const no = await confirm(pick(T(`Aufgabe abhaken: ${shown(path, SHOWN_NAME, lang)}`, `Mark task as done: ${shown(path, SHOWN_NAME, lang)}`), lang), [path]);
            if (no) return no;
            const t = await api.completeTask(path);
            return { ok: true, content: pick(T(`Aufgabe erledigt: ${line(t)}`, `Task done: ${line(t)}`), lang), data: t };
          }
          case "tasknotes_delete": {
            const path = str(args.path);
            if (path === undefined) return { ok: false, reason: "bad-args", field: "path", message: pick(T("path fehlt.", "path is missing."), lang) };
            const no = await confirm(pick(T(`Aufgabe löschen: ${shown(path, SHOWN_NAME, lang)}`, `Delete task: ${shown(path, SHOWN_NAME, lang)}`), lang), [path]);
            if (no) return no;
            await api.deleteTask(path);
            return { ok: true, content: pick(T(`Aufgabe gelöscht: ${path}`, `Task deleted: ${path}`), lang) };
          }
          default:
            return { ok: false, reason: "unknown-tool", message: name };
        }
      } catch (e) {
        return fail(e);
      }
    },
  };
}
