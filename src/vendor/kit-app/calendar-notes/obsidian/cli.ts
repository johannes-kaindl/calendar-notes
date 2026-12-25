// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/obsidian/cli.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// The plugin's actions at the Obsidian CLI (`calendar-notes:<name>`), under the contract of the kit (`cli-actions`).
// Each action translates parameters into the call the plugin API or the settings tab makes and the result into an answer.
// All of them read: what the last sync stored, or (the `plan-` actions) what creating an item would send. No action talks to a
// server, writes a note or changes a setting. The `plan-` actions are reading actions and not `review: true` writers because the
// contract wants a vault path for every change, and an item created on the server names none.
// Never in an answer: server addresses, account and user names, keychain ids, passwords, the error text of a sync run
// (it carries server paths). The answers are English and do not go through the plugin's i18n.
import { contactLine, eventLine, LIST_LIMIT, type Withheld, type WithheldQuery } from "../core/api/tool-provider";
import type { ApiContact, ApiError, ApiEvent, CalendarNotesApi } from "../core/api/types";
import { profileJson, type MappingProfile, type ProfileKind } from "../core/mirror/profile";
import { effectiveProfile, type PluginSettings } from "../core/settings";
import type { RunInfo } from "../core/state/collection-state";
import { CliActionError, cliDateParam, cliNumberParam, cliRequiredParam, cliStateText, cliTextParam, type CliOutcome } from "../../../code-kit/cli-contract";
import { summarizeList } from "../../../code-kit/list-summary";
import type { CliAction, CliCall } from "../../../kit-obsidian/cli-actions";

const LIMIT_MAX = 500;

export interface CliHost {
  settings(): PluginSettings;
  api(): Pick<CalendarNotesApi, "events" | "contacts" | "get" | "commands" | "plan">;
  /** Entries the answers leave out until the pseudonymizer has replaced their names. */
  withheld(q: WithheldQuery): Promise<Withheld>;
}

const WITHHELD_HELP = "Unlock the pseudonymizer in the app, sync there and answer its questions.";

export interface CliRunState {
  /** A sync run or a command is under way (they share one guard). */
  busy: boolean;
  lastRun(collectionId: string): RunInfo | undefined;
}

function collectionLine(s: PluginSettings, index: number, lastRun: RunInfo | undefined): string {
  const c = s.collections[index]!;
  const profile = effectiveProfile(s, c);
  const run = lastRun ? `last run ${lastRun.at} ${lastRun.ok ? "ok" : "with errors"}` : "no run yet";
  return cliStateText([
    c.id,
    profile?.kind ?? "no profile",
    c.enabled ? "enabled" : "disabled",
    ...(profile ? [`profile ${profile.id}`, `folder ${profile.folder || "/"}`] : []),
    run,
  ].join(" · "));
}

const profileList = (profiles: readonly MappingProfile[]): string => profiles.map((p) => `${p.id} (${p.kind})`).join(", ");

/** What `calendar-notes:status` shows: counts, the sync settings and one line per collection. No account, no server. */
export function cliState(s: PluginSettings, run: CliRunState): Record<string, unknown> {
  return {
    accounts: s.accounts.length,
    collections: s.collections.length,
    collections_enabled: s.collections.filter((c) => c.enabled).length,
    profiles: cliStateText(profileList(s.profiles)),
    busy: run.busy,
    sync_interval_minutes: s.sync.intervalMinutes,
    mobile_sync_interval_minutes: s.sync.mobileIntervalMinutes,
    sync_past_days: s.sync.pastDays,
    sync_future_days: s.sync.futureDays,
    ...Object.fromEntries(s.collections.map((c, i) => [`collection_${i + 1}`, collectionLine(s, i, run.lastRun(c.id))])),
  };
}

const optionalDate = (call: CliCall, name: string): string | undefined =>
  cliDateParam(call.values, name, { time: true, hint: "Give 2026-09-01 or 2026-09-01T10:00 (no time zone offset)." });

/** `collection=` has to name a collection the plugin API answers for: it would return an empty list for any other. */
function optionalCollection(call: CliCall, s: PluginSettings, kind: ProfileKind): string | undefined {
  const id = cliTextParam(call.values, "collection");
  if (id === undefined) return undefined;
  const collection = s.collections.find((c) => c.id === id);
  if (!collection) throw new CliActionError("not-found", `no collection with the id "${id}"`, `${call.command.split(":")[0]}:status lists the collections.`);
  if (!collection.enabled) throw new CliActionError("refused", `the collection "${id}" is disabled, so what is stored for it may be out of date`, "Enable it in the settings of the plugin and sync.");
  const mirrored = effectiveProfile(s, collection)?.kind;
  if (mirrored !== kind) throw new CliActionError("usage", `the collection "${id}" mirrors items of the kind "${mirrored ?? "none"}", not "${kind}"`);
  return id;
}

function answered<T>(result: T[] | ApiError): T[] {
  if (!Array.isArray(result)) throw new CliActionError("failed", result.error);
  return result;
}

const unseenNote = ({ unseen }: Withheld): string => (unseen > 0 ? ` ${String(unseen)} of them are new and not read yet, so they may not match this request.` : "");

/** The answer of a list: the first `limit` items, and how many were left out. */
function listOutcome<T>(o: {
  items: T[]; withheld: Withheld; limit: number; noun: string; scope: string; narrow: string;
  line: (item: T) => string; row: (item: T) => Record<string, unknown>;
}): CliOutcome {
  const { shown, rest } = summarizeList(o.items, o.limit);
  const total = o.items.length;
  const left = o.withheld.known + o.withheld.unseen;
  return {
    summary: `${total} ${o.noun}${total === 1 ? "" : "s"} in ${o.scope}, as of the last sync${rest > 0 ? `; showing ${shown.length}` : ""}.`,
    details: [...shown.map(o.line), ...(rest > 0 ? [`(+${rest} more; narrow with ${o.narrow} or raise limit=)`] : []), ...(left > 0 ? [`(${String(left)} more left out: they wait for the pseudonymizer. ${WITHHELD_HELP}${unseenNote(o.withheld)})`] : [])],
    effect: "none",
    data: { total, omitted: rest, withheld: left, [`${o.noun}s`]: shown.map(o.row) },
  };
}

const limitOf = (call: CliCall): number => cliNumberParam(call.values, "limit", { fallback: LIST_LIMIT, min: 1, max: LIMIT_MAX, whole: true });

const scopeOf = (collection: string | undefined): string => (collection ? `the collection ${collection}` : "the enabled collections");

const eventRow = (e: ApiEvent): Record<string, unknown> => ({
  uid: e.uid, source: e.source, collection_id: e.collectionId, path: e.path ?? null,
  summary: e.data.summary, start: e.data.start, end: e.data.end ?? null, all_day: e.data.allDay, location: e.data.location ?? null,
});
const contactRow = (c: ApiContact): Record<string, unknown> => ({
  uid: c.uid, source: c.source, collection_id: c.collectionId, path: c.path ?? null,
  name: c.data.fn, organization: c.data.org ?? [], emails: c.data.emails.map((e) => e.value),
});

async function getItem(host: CliHost, call: CliCall): Promise<CliOutcome> {
  const uid = cliRequiredParam(call.values, "uid");
  const source = cliTextParam(call.values, "source");
  const found = await host.api().get({ uid, ...(source ? { source } : {}) });
  if (found === null) {
    const { known, unseen } = await host.withheld({ uid, ...(source ? { source } : {}) });
    if (known > 0) throw new CliActionError("failed", `the entry with the uid "${uid}" is left out: it waits for the pseudonymizer`, WITHHELD_HELP);
    const waiting = unseen > 0 ? ` New entries that wait for the pseudonymizer are not among them: ${String(unseen)}. ${WITHHELD_HELP}` : "";
    throw new CliActionError("not-found", `no stored event or contact with the uid "${uid}"`, `${call.command.split(":")[0]}:events and :contacts list the uids.${waiting}`);
  }
  if ("error" in found) throw new CliActionError("failed", found.error);
  const event = "start" in found.data;
  return {
    summary: `The ${event ? "event" : "contact"} ${uid}, as of the last sync.`,
    details: [event ? eventLine(found as ApiEvent) : contactLine(found as ApiContact)],
    effect: "none",
    data: { kind: event ? "event" : "contact", item: event ? eventRow(found as ApiEvent) : contactRow(found as ApiContact) },
  };
}

/** The write commands the app offers, with the fields their forms take. Ids and field names only, no translated text. */
function listCommands(host: CliHost): CliOutcome {
  const rows = host.api().commands().map((c) => ({ id: c.id, kind: c.kind, fields: Object.keys(c.schema.properties ?? {}), required: c.schema.required ?? [] }));
  return {
    summary: `${rows.length} commands. They run in the app, after a preview; none runs here.`,
    details: rows.map((r) => cliStateText(`${r.id} (${r.kind}): ${r.fields.join(", ")}`)),
    effect: "none",
    data: { total: rows.length, commands: rows },
  };
}

async function listEvents(host: CliHost, call: CliCall): Promise<CliOutcome> {
  const from = optionalDate(call, "from");
  const to = optionalDate(call, "to");
  const collectionId = optionalCollection(call, host.settings(), "event");
  const limit = limitOf(call);
  const query = { ...(from ? { from } : {}), ...(to ? { to } : {}), ...(collectionId ? { collectionId } : {}) };
  const events = answered(await host.api().events(query));
  return listOutcome({
    items: [...events].sort((a, b) => a.data.start.localeCompare(b.data.start)),
    withheld: await host.withheld({ kind: "event", ...query }),
    limit, noun: "event", scope: scopeOf(collectionId), narrow: "from=, to= or collection=",
    line: eventLine,
    row: eventRow,
  });
}

async function listContacts(host: CliHost, call: CliCall): Promise<CliOutcome> {
  const query = cliTextParam(call.values, "query");
  const collectionId = optionalCollection(call, host.settings(), "contact");
  const limit = limitOf(call);
  const contacts = answered(await host.api().contacts({ ...(query ? { query } : {}), ...(collectionId ? { collectionId } : {}) }));
  return listOutcome({
    items: contacts,
    withheld: await host.withheld({ kind: "contact", ...(collectionId ? { collectionId } : {}) }),
    limit, noun: "contact", scope: scopeOf(collectionId), narrow: "query= or collection=",
    line: contactLine,
    row: contactRow,
  });
}

function exportedProfile(s: PluginSettings, call: CliCall): CliOutcome {
  const id = call.values.id ?? "";
  const profile = s.profiles.find((p) => p.id === id);
  if (!profile) throw new CliActionError("not-found", `no profile with the id "${id}"`, `Profiles: ${profileList(s.profiles)}.`);
  const json = profileJson(profile);
  return {
    summary: `The mapping profile ${profile.id} (${profile.kind}) as the JSON the settings export.`,
    details: json.split("\n"),
    effect: "none",
    data: { profile: JSON.parse(json) as unknown },
  };
}

/** What `plan-create-event` and `plan-create-contact` share: the same `api.plan` the app and the tool provider call, shown instead of run. */
async function plannedCreate(host: CliHost, call: CliCall, kind: "event" | "contact", input: Record<string, unknown>): Promise<CliOutcome> {
  cliRequiredParam(call.values, "collection");
  const collectionId = optionalCollection(call, host.settings(), kind)!;
  const plan = await host.api().plan(`${kind}.create`, input, { new: true, collectionId });
  if ("error" in plan) {
    if (plan.error.startsWith("validation:")) throw new CliActionError("usage", plan.error);
    if (plan.error === "command-not-applicable") throw new CliActionError("refused", `the collection "${collectionId}" does not take new items (it may be read-only)`);
    throw new CliActionError("failed", plan.error);
  }
  const fields = Object.fromEntries(plan.diff.filter((d) => d.after !== undefined).map((d) => [d.field, d.after!]));
  return {
    summary: `Preview only: this ${kind} would be created in the collection ${collectionId}. Nothing was sent or written; create it in the app.`,
    details: Object.entries(fields).map(([k, v]) => cliStateText(`${k}: ${v}`)),
    effect: "none",
    data: { collection_id: collectionId, kind, fields },
  };
}

/** Only the parameters that were given, under the names the command schema uses. */
function inputOf(call: CliCall, names: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [param, field] of Object.entries(names)) {
    const value = cliTextParam(call.values, param);
    if (value !== undefined) out[field] = value;
  }
  return out;
}

const NEW_ITEM_COLLECTION = { name: "collection", value: "<id>", description: "Where it would go (an id the status command lists).", required: true };

const COLLECTION_PARAM = { name: "collection", value: "<id>", description: "Only this collection (an id the status command lists)." };
const LIMIT_PARAM = { name: "limit", value: "<n>", description: `At most this many items, 1 to ${LIMIT_MAX} (default ${LIST_LIMIT}).` };

/** The actions of this plugin. All of them read. */
export function calendarCliActions(host: CliHost): CliAction[] {
  return [
    {
      name: "events",
      description: "List the events the last sync stored for the enabled calendars, soonest first. Reads only; does not talk to the server.",
      writes: false,
      params: [
        { name: "from", value: "<date>", description: "Only events that start at or after this date or date-time; compared as text with the stored start." },
        { name: "to", value: "<date>", description: "Only events that start at or before it, compared as text: a bare date leaves out timed events of that day." },
        COLLECTION_PARAM,
        LIMIT_PARAM,
      ],
      run: (call) => listEvents(host, call),
    },
    {
      name: "contacts",
      description: "List or search the contacts the last sync stored for the enabled address books. Reads only; does not talk to the server.",
      writes: false,
      params: [
        { name: "query", value: "<text>", description: "Text in the name or in an email address, upper and lower case alike." },
        COLLECTION_PARAM,
        LIMIT_PARAM,
      ],
      run: (call) => listContacts(host, call),
    },
    {
      name: "get",
      description: "Show one stored event or contact by its uid. Reads only; does not talk to the server.",
      writes: false,
      params: [
        { name: "uid", value: "<uid>", description: "The uid (from the events or contacts actions).", required: true },
        { name: "source", value: "<source>", description: "Only in this source (the source field of an answer)." },
      ],
      run: (call) => getItem(host, call),
    },
    {
      name: "commands",
      description: "List the write commands of the app and the fields each takes. Reads only; none of them can be run here.",
      writes: false,
      params: [],
      run: () => Promise.resolve(listCommands(host)),
    },
    {
      name: "profile-export",
      description: "Show one mapping profile as the JSON that Export in the settings copies. Reads only; nothing goes to the clipboard.",
      writes: false,
      params: [{ name: "id", value: "<profile-id>", description: "The profile (an id the status command lists).", required: true }],
      run: (call) => exportedProfile(host.settings(), call),
    },
    {
      name: "plan-create-event",
      description: 'Show what "Create event…" would put into a calendar. A preview only: nothing is sent to the server and no note is written.',
      writes: false,
      params: [
        NEW_ITEM_COLLECTION,
        { name: "title", value: "<text>", description: "The title of the event.", required: true },
        { name: "start", value: "<date-time>", description: "When it starts, like 2026-09-01T10:00.", required: true },
        { name: "end", value: "<date-time>", description: "When it ends." },
        { name: "all-day", description: "An all-day event." },
        { name: "location", value: "<text>", description: "Where it takes place." },
        { name: "description", value: "<text>", description: "The description of the event." },
      ],
      run: (call) => plannedCreate(host, call, "event", {
        ...inputOf(call, { title: "title", start: "start", end: "end", location: "location", description: "description" }),
        ...(call.flags["all-day"] ? { allDay: true } : {}),
      }),
    },
    {
      name: "plan-create-contact",
      description: 'Show what "Create contact…" would put into an address book. A preview only: nothing is sent to the server and no note is written.',
      writes: false,
      params: [
        NEW_ITEM_COLLECTION,
        { name: "name", value: "<text>", description: "The full name.", required: true },
        { name: "email", value: "<address>", description: "An email address." },
        { name: "phone", value: "<number>", description: "A phone number." },
        { name: "org", value: "<text>", description: "The organisation." },
      ],
      run: (call) => plannedCreate(host, call, "contact", inputOf(call, { name: "fn", email: "email", phone: "tel", org: "org" })),
    },
  ];
}
