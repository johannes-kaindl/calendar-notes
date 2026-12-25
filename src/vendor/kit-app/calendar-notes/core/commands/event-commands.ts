// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/core/commands/event-commands.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { stringOr } from "../../../../code-kit/read-value";
import { parseEvents, primaryEvent, type EventData } from "../ical";
import { applyMutation, newEventIcs, type EventMutation } from "../ical";
import { newId } from "../settings";
import type { CommandContext, CommandDescriptor, CommandPlan, CommandTarget } from "./types";
import { CoreError } from "../errors";
import { isIcalDuration } from "../../../../code-kit/ical-duration";
import { diffFields, type FieldDiffRow } from "../../../../code-kit/field-diff";

export function hrefOfEventTarget(target: CommandTarget): string {
  return "href" in target ? target.href : "";
}
const hrefOf = hrefOfEventTarget;

function appliesToExistingEvent(ctx: CommandContext): boolean {
  return ctx.target.kind === "event" && "href" in ctx.target && typeof ctx.raw === "string";
}

function appliesToNewEvent(ctx: CommandContext): boolean {
  return ctx.target.kind === "event" && "new" in ctx.target && ctx.target.new === true;
}

function fmtDT(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]}` : iso;
}

function fmtRange(start: string, end?: string): string {
  const s = fmtDT(start);
  if (!end) return s;
  const em = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(end);
  const datePart = em?.[1];
  const timePart = em?.[2];
  if (datePart !== undefined && timePart !== undefined && s.startsWith(datePart)) return `${s}–${timePart}`;
  return `${s}–${fmtDT(end)}`;
}

const EVENT_DIFF_FIELDS = ["title", "location", "url", "description", "start", "end", "allDay", "attendees"] as const;

function eventFieldValue(e: EventData, field: (typeof EVENT_DIFF_FIELDS)[number]): string | undefined {
  switch (field) {
    case "title": return e.summary || undefined;
    case "location": return e.location;
    case "url": return e.url;
    case "description": return e.description;
    case "start": return e.start;
    case "end": return e.end;
    case "allDay": return String(e.allDay);
    case "attendees":
      return e.attendees.length ? e.attendees.map((a) => `${a.email}:${a.partstat ?? ""}`).sort().join(", ") : undefined;
  }
}

export function diffEventFields(before: EventData | undefined, after: EventData): FieldDiffRow[] {
  return diffFields<EventData, (typeof EVENT_DIFF_FIELDS)[number]>(before, after, EVENT_DIFF_FIELDS, { value: eventFieldValue });
}

/** `summary`/`summaryKey`/`summaryArgs` werden vom Aufrufer NACH `planForMutation()` gesetzt
 *  (event.move braucht das gemutierte `afterEv` fuer den Zeitraum-Text, s. u.) — hier nur ein
 *  Platzhalter, der immer ueberschrieben wird. */
function planForMutation(id: string, ctx: CommandContext, mutation: EventMutation): CommandPlan {
  const before = ctx.raw;
  if (before === undefined) throw new CoreError("noRaw", `${id}: no raw data available`, [id]);
  const beforeEv = primaryEvent(parseEvents(before));
  const newRaw = applyMutation(before, mutation, { now: ctx.now });
  const afterEv = primaryEvent(parseEvents(newRaw));
  if (!afterEv) throw new CoreError("noVeventAfter", `${id}: no VEVENT after the change`, [id]);
  const diff = diffEventFields(beforeEv, afterEv);
  return {
    commandId: id, target: ctx.target, summary: "", summaryKey: "", summaryArgs: [], diff, newRaw, fromRaw: before,
    etag: ctx.etag, contentType: "text/calendar", hrefForPut: hrefOf(ctx.target), createsNew: false,
  };
}

const eventMove: CommandDescriptor = {
  id: "event.move", kind: "event",
  title: "Move event", titleKey: "cmd.event.move.title",
  description: "Change the start/end time of an event", descriptionKey: "cmd.event.move.desc",
  schema: {
    type: "object",
    properties: {
      start: { type: "string", format: "date-time", description: "new start (ISO)", descriptionKey: "cmd.event.move.field.start" },
      end: { type: "string", format: "date-time", description: "new end (ISO)", descriptionKey: "cmd.event.move.field.end" },
      allDay: { type: "boolean" },
      tzid: { type: "string" },
    },
    required: ["start"],
  },
  appliesTo: appliesToExistingEvent,
  plan(input, ctx) {
    const start = stringOr(input["start"], undefined);
    if (!start) throw new CoreError("fieldMissing", "event.move: start is missing", ["event.move", "start"]);
    const beforeEv = primaryEvent(parseEvents(ctx.raw ?? ""));
    const tzid = stringOr(input["tzid"], undefined) ?? beforeEv?.tzid;
    const allDay = typeof input["allDay"] === "boolean" ? input["allDay"] : undefined;
    const mutation: EventMutation = { kind: "times", start, end: stringOr(input["end"], undefined), allDay, tzid };
    const plan = planForMutation("event.move", ctx, mutation);
    const afterEv = primaryEvent(parseEvents(plan.newRaw));
    const range = fmtRange(afterEv?.start ?? start, afterEv?.end);
    plan.summary = `Event moved: ${range}`;
    plan.summaryKey = "plan.event.move.summary";
    plan.summaryArgs = [range];
    return plan;
  },
};

const eventSetTitle: CommandDescriptor = {
  id: "event.set-title", kind: "event",
  title: "Change title", titleKey: "cmd.event.set-title.title",
  description: "Set the summary (SUMMARY) of an event", descriptionKey: "cmd.event.set-title.desc",
  schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] },
  appliesTo: appliesToExistingEvent,
  plan(input, ctx) {
    const title = stringOr(input["title"], undefined);
    if (!title) throw new CoreError("fieldMissing", "event.set-title: title is missing", ["event.set-title", "title"]);
    const plan = planForMutation("event.set-title", ctx, { kind: "summary", summary: title });
    plan.summary = `Title changed: "${title}"`;
    plan.summaryKey = "plan.event.set-title.summary";
    plan.summaryArgs = [title];
    return plan;
  },
};

const eventSetLocation: CommandDescriptor = {
  id: "event.set-location", kind: "event",
  title: "Change location", titleKey: "cmd.event.set-location.title",
  description: "Set the location (LOCATION) of an event (to remove it: event.clear-location)", descriptionKey: "cmd.event.set-location.desc",
  schema: { type: "object", properties: { location: { type: "string" } }, required: ["location"] },
  appliesTo: appliesToExistingEvent,
  plan(input, ctx) {
    const location = stringOr(input["location"], undefined);
    if (!location) throw new CoreError("fieldMissing", "event.set-location: location is missing", ["event.set-location", "location"]);
    const plan = planForMutation("event.set-location", ctx, { kind: "location", location });
    plan.summary = `Location changed: "${location}"`;
    plan.summaryKey = "plan.event.set-location.changed";
    plan.summaryArgs = [location];
    return plan;
  },
};

const eventClearLocation: CommandDescriptor = {
  id: "event.clear-location", kind: "event",
  title: "Remove location", titleKey: "cmd.event.clear-location.title",
  description: "Remove the location (LOCATION) of an event", descriptionKey: "cmd.event.clear-location.desc",
  schema: { type: "object", properties: {} },
  appliesTo: appliesToExistingEvent,
  plan(_input, ctx) {
    const plan = planForMutation("event.clear-location", ctx, { kind: "location", location: null });
    plan.summary = "Location removed";
    plan.summaryKey = "plan.event.clear-location.summary";
    plan.summaryArgs = [];
    return plan;
  },
};

const eventSetUrl: CommandDescriptor = {
  id: "event.set-url", kind: "event",
  title: "Change URL", titleKey: "cmd.event.set-url.title",
  description: "Set the URL of an event (to remove it: event.clear-url)", descriptionKey: "cmd.event.set-url.desc",
  schema: { type: "object", properties: { url: { type: "string", format: "uri" } }, required: ["url"] },
  appliesTo: appliesToExistingEvent,
  plan(input, ctx) {
    const url = stringOr(input["url"], undefined);
    if (!url) throw new CoreError("fieldMissing", "event.set-url: url is missing", ["event.set-url", "url"]);
    const plan = planForMutation("event.set-url", ctx, { kind: "url", url });
    plan.summary = `URL changed: ${url}`;
    plan.summaryKey = "plan.event.set-url.changed";
    plan.summaryArgs = [url];
    return plan;
  },
};

const eventClearUrl: CommandDescriptor = {
  id: "event.clear-url", kind: "event",
  title: "Remove URL", titleKey: "cmd.event.clear-url.title",
  description: "Remove the URL of an event", descriptionKey: "cmd.event.clear-url.desc",
  schema: { type: "object", properties: {} },
  appliesTo: appliesToExistingEvent,
  plan(_input, ctx) {
    const plan = planForMutation("event.clear-url", ctx, { kind: "url", url: null });
    plan.summary = "URL removed";
    plan.summaryKey = "plan.event.clear-url.summary";
    plan.summaryArgs = [];
    return plan;
  },
};

const eventSetDescription: CommandDescriptor = {
  id: "event.set-description", kind: "event",
  title: "Change description", titleKey: "cmd.event.set-description.title",
  description: "Set the description (DESCRIPTION) of an event (to remove it: event.clear-description)", descriptionKey: "cmd.event.set-description.desc",
  schema: { type: "object", properties: { description: { type: "string", format: "multiline" } }, required: ["description"] },
  appliesTo: appliesToExistingEvent,
  plan(input, ctx) {
    const description = stringOr(input["description"], undefined);
    if (!description) throw new CoreError("fieldMissing", "event.set-description: description is missing", ["event.set-description", "description"]);
    const plan = planForMutation("event.set-description", ctx, { kind: "description", description });
    plan.summary = "Description changed";
    plan.summaryKey = "plan.event.set-description.changed";
    plan.summaryArgs = [];
    return plan;
  },
};

const eventClearDescription: CommandDescriptor = {
  id: "event.clear-description", kind: "event",
  title: "Remove description", titleKey: "cmd.event.clear-description.title",
  description: "Remove the description (DESCRIPTION) of an event", descriptionKey: "cmd.event.clear-description.desc",
  schema: { type: "object", properties: {} },
  appliesTo: appliesToExistingEvent,
  plan(_input, ctx) {
    const plan = planForMutation("event.clear-description", ctx, { kind: "description", description: null });
    plan.summary = "Description removed";
    plan.summaryKey = "plan.event.clear-description.summary";
    plan.summaryArgs = [];
    return plan;
  },
};

/** Die Adresse eines Teilnehmenden, wie sie im gespeicherten Rohtext steht; `undefined`, wenn niemand sie trägt. In einer pseudonymisierten Sammlung steht dort ein Platzhalter, eingegeben wird die echte.
 *  Lässt sich eine Adresse nicht auflösen, ist „niemand“ keine Auskunft: dann wirft es `placeholderUnresolved`. */
function storedAddress(ctx: CommandContext, wanted: readonly string[]): string | undefined {
  let unread = false;
  const plain = (address: string): string => {
    const real = ctx.reveal ? ctx.reveal(address) : address;
    if (real === undefined) unread = true;
    return (real ?? address).toLowerCase();
  };
  const set = new Set(wanted.map(plain));
  const found = primaryEvent(parseEvents(ctx.raw ?? ""))?.attendees.find((a) => set.has(plain(a.email)))?.email;
  if (found === undefined && unread) throw new CoreError("placeholderUnresolved", "An address is a placeholder that cannot be resolved");
  return found;
}

const eventAddAttendee: CommandDescriptor = {
  id: "event.add-attendee", kind: "event",
  title: "Add attendee", titleKey: "cmd.event.add-attendee.title",
  description: "Add an attendee to an event (triggers an invitation)", descriptionKey: "cmd.event.add-attendee.desc",
  schema: {
    type: "object",
    properties: {
      email: { type: "string", format: "email" },
      name: { type: "string" },
      rsvp: { type: "boolean", description: "Default true", descriptionKey: "cmd.event.add-attendee.field.rsvp" },
    },
    required: ["email"],
  },
  appliesTo: appliesToExistingEvent,
  plan(input, ctx) {
    const email = stringOr(input["email"], undefined);
    if (!email) throw new CoreError("fieldMissing", "event.add-attendee: email is missing", ["event.add-attendee", "email"]);
    const name = stringOr(input["name"], undefined);
    const rsvp = typeof input["rsvp"] === "boolean" ? input["rsvp"] : true;
    const plan = planForMutation("event.add-attendee", ctx, { kind: "addAttendee", attendee: { email: storedAddress(ctx, [email]) ?? email, name, rsvp } });
    plan.summary = `Attendee added: ${email}`;
    plan.summaryKey = "plan.event.add-attendee.summary";
    plan.summaryArgs = [email];
    if (rsvp) plan.invite = { attendees: [email], method: "REQUEST" };
    return plan;
  },
};

const eventRemoveAttendee: CommandDescriptor = {
  id: "event.remove-attendee", kind: "event",
  title: "Remove attendee", titleKey: "cmd.event.remove-attendee.title",
  description: "Remove an attendee from an event (triggers a cancellation, if scheduling is available)", descriptionKey: "cmd.event.remove-attendee.desc",
  schema: { type: "object", properties: { email: { type: "string", format: "email" } }, required: ["email"] },
  appliesTo: appliesToExistingEvent,
  plan(input, ctx) {
    const email = stringOr(input["email"], undefined);
    if (!email) throw new CoreError("fieldMissing", "event.remove-attendee: email is missing", ["event.remove-attendee", "email"]);
    const stored = storedAddress(ctx, [email]);
    if (stored === undefined) throw new CoreError("attendeeNotFound", "Nobody with this address is an attendee of this event");
    const plan = planForMutation("event.remove-attendee", ctx, { kind: "removeAttendee", email: stored });
    plan.summary = `Attendee removed: ${email}`;
    plan.summaryKey = "plan.event.remove-attendee.summary";
    plan.summaryArgs = [email];
    if (ctx.scheduling) plan.invite = { attendees: [email], method: "CANCEL" };
    return plan;
  },
};

/** ALLE eigenen Adressen (Fix M5, Review-Runde 3) — vorher nahm `ownAddress()` NUR
 *  `scheduling.addresses[0]` (oder ersatzweise das Login-`username`) und verglich GENAU
 *  diese eine gegen die Attendee-Liste. Steht die eigene Adresse, unter der man tatsaechlich
 *  eingeladen ist, an einer anderen Stelle in `scheduling.addresses` (RFC 6638
 *  `calendar-user-address-set` liefert oft mehrere Aliase) oder nur im Login-`username`
 *  waehrend `addresses[0]` ein ANDERER Alias ist, warf das Kommando faelschlich "kein
 *  Teilnehmer". Jetzt: Vereinigungsmenge aus `scheduling.addresses` ∪ `username` (falls eine
 *  E-Mail-Form), case-insensitiv gegen jeden Attendee geprueft — die tatsaechlich passende
 *  Attendee-Adresse (nicht die erstbeste eigene) geht in die Mutation. */
function ownAddresses(ctx: CommandContext): string[] {
  const addrs = new Set<string>();
  for (const a of ctx.scheduling?.addresses ?? []) addrs.add(a.toLowerCase());
  if (ctx.account.username.includes("@")) addrs.add(ctx.account.username.toLowerCase());
  return [...addrs];
}

const eventSetPartstat: CommandDescriptor = {
  id: "event.set-partstat", kind: "event",
  title: "Set attendance status", titleKey: "cmd.event.set-partstat.title",
  description: "Set your own attendance status (ACCEPTED/DECLINED/TENTATIVE) for an event", descriptionKey: "cmd.event.set-partstat.desc",
  schema: { type: "object", properties: { partstat: { type: "string", enum: ["ACCEPTED", "DECLINED", "TENTATIVE"] } }, required: ["partstat"] },
  appliesTo: appliesToExistingEvent,
  plan(input, ctx) {
    const partstat = stringOr(input["partstat"], undefined) as "ACCEPTED" | "DECLINED" | "TENTATIVE" | undefined;
    if (!partstat) throw new CoreError("fieldMissing", "event.set-partstat: partstat is missing", ["event.set-partstat", "partstat"]);
    const ownSet = ownAddresses(ctx);
    if (ownSet.length === 0) throw new CoreError("ownAddressUnknown", "Own address unknown");
    const matched = storedAddress(ctx, ownSet);
    if (matched === undefined) throw new CoreError("ownAddressNotAttendee", "Own address is not an attendee of this event");
    const plan = planForMutation("event.set-partstat", ctx, { kind: "partstat", email: matched, partstat });
    plan.summary = `Attendance status set: ${partstat}`;
    plan.summaryKey = "plan.event.set-partstat.summary";
    plan.summaryArgs = [partstat];
    return plan;
  },
};

const eventDelete: CommandDescriptor = {
  id: "event.delete", kind: "event",
  title: "Delete event", titleKey: "cmd.event.delete.title",
  description: "Remove the event from the server", descriptionKey: "cmd.event.delete.desc",
  schema: { type: "object", properties: {} },
  appliesTo: appliesToExistingEvent,
  plan(_input, ctx) {
    return {
      commandId: "event.delete", target: ctx.target,
      summary: "Event deleted", summaryKey: "plan.event.delete.summary", summaryArgs: [],
      diff: [], newRaw: "",
      etag: ctx.etag, contentType: "text/calendar", hrefForPut: hrefOf(ctx.target), createsNew: false, delete: true,
    };
  },
};

const eventCreate: CommandDescriptor = {
  id: "event.create", kind: "event",
  title: "Create event", titleKey: "cmd.event.create.title",
  description: "Create a new event in the target collection", descriptionKey: "cmd.event.create.desc",
  schema: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1 }, start: { type: "string", format: "date-time" }, end: { type: "string", format: "date-time" },
      allDay: { type: "boolean" }, location: { type: "string" }, description: { type: "string", format: "multiline" }, url: { type: "string", format: "uri" },
      alarms: { type: "array", items: { type: "string" }, description: "Reminders as ISO 8601 durations relative to the start, e.g. -P1D (a day before), -PT15M (15 minutes before)", descriptionKey: "cmd.event.create.field.alarms" },
      notePath: { type: "string", description: "Path of an existing note that becomes this event's note (otherwise the sync creates a new one)", descriptionKey: "cmd.event.create.field.notePath" },
    },
    required: ["title", "start"],
  },
  appliesTo: appliesToNewEvent,
  plan(input, ctx) {
    const title = stringOr(input["title"], undefined);
    const start = stringOr(input["start"], undefined);
    if (!title || !start) throw new CoreError("createNeedsTitleStart", "event.create: title and start are required");
    const alarms = alarmsOf(input["alarms"]);
    const notePath = stringOr(input["notePath"], undefined);
    if (notePath) {
      // Die Ausgangsnotiz muss es geben und noch frei sein; sonst legte der Resync eine zweite an (nicht angelegt: dann bliebe
      // der Anspruch wirkungslos) oder ein zweiter Lauf desselben Plans einen zweiten Termin zur selben Notiz.
      const note = ctx.noteInfo?.(notePath);
      if (note && !note.exists) throw new CoreError("noteNotFound", `event.create: note ${notePath} does not exist`, [notePath]);
      if (note?.uid) throw new CoreError("noteAlreadyBound", `event.create: note ${notePath} is already bound to an event`, [notePath]);
    }
    const uid = `${newId("ev", ctx.rand)}@calendar-notes`;
    const url = stringOr(input["url"], undefined);
    const newRaw = newEventIcs(
      {
        uid, summary: title, start, end: stringOr(input["end"], undefined), allDay: typeof input["allDay"] === "boolean" ? input["allDay"] : undefined,
        location: stringOr(input["location"], undefined), description: stringOr(input["description"], undefined),
        ...(url ? { url } : {}), ...(alarms.length ? { alarms } : {}),
      },
      { now: ctx.now },
    );
    const afterEv = primaryEvent(parseEvents(newRaw));
    if (!afterEv) throw new CoreError("createNoVevent", "event.create: no VEVENT was produced");
    const diff = diffEventFields(undefined, afterEv);
    const range = fmtRange(afterEv.start, afterEv.end);
    return {
      commandId: "event.create", target: ctx.target,
      summary: `Event created: ${range}`, summaryKey: "plan.event.create.summary", summaryArgs: [range],
      diff, newRaw,
      contentType: "text/calendar", hrefForPut: `${ctx.collection.href}${uid}.ics`, createsNew: true,
      // Die Ausgangsnotiz beansprucht die erzeugte UID (wie bei `todo.create`, s. `CommandPlan.claimsNote`).
      ...(notePath ? { claimsNote: { path: notePath, uid } } : {}),
    };
  },
};

/** Die Erinnerungen aus der Eingabe: eine Liste von Dauer-Ausloesern nach RFC 5545 (`dur-value`, z. B. `-P1D`; Pruefung: code-kit `ical-duration`); ein Eintrag, der keiner ist, bricht den Plan ab, statt zu
 *  verschwinden (ein Termin ohne die erbetene Erinnerung ist ein stiller Fehler). */
function alarmsOf(v: unknown): string[] {
  if (v === undefined) return [];
  const list = Array.isArray(v) ? v : [v];
  const out: string[] = [];
  for (const raw of list) {
    const a = typeof raw === "string" ? raw.trim() : "";
    if (!isIcalDuration(a)) throw new CoreError("alarmInvalid", `event.create: not an ISO 8601 duration: ${String(raw)}`, [String(raw)]);
    out.push(a);
  }
  return out;
}

export const EVENT_COMMANDS: CommandDescriptor[] = [
  eventMove, eventSetTitle, eventSetLocation, eventClearLocation, eventSetUrl, eventClearUrl, eventSetDescription, eventClearDescription,
  eventAddAttendee, eventRemoveAttendee, eventSetPartstat, eventDelete, eventCreate,
];
