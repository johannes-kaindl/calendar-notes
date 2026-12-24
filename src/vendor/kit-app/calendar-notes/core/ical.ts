// vendored from obsidian-kit@0.164.4, src/apps/calendar-notes/core/ical.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** iCalendar und vCard: die Bausteine aus code-kit, hier einmal an `ical.js` gebunden. */
import ICAL from "ical.js";
import { createIcalReader } from "../../../code-kit/ical";
import { createIcalWriter } from "../../../code-kit/ical-write";
import { createVcard } from "../../../code-kit/vcard";

export { isOpen, primaryEvent, primaryTodo, type Attendee, type EventData, type TodoData } from "../../../code-kit/ical";
export { type EventMutation, type TodoMutation, type VtodoStatus } from "../../../code-kit/ical-write";
export { formatAddress, normalizeDate, primaryEmail, primaryTel, type ContactData, type ContactMutation, type PostalAddress } from "../../../code-kit/vcard";

export const { parseEvents, parseTodos, eventOccursWithin, timeToIso } = createIcalReader(ICAL);
export const { applyMutation, applyTodoMutation, newEventIcs, newTodoIcs } = createIcalWriter(ICAL, { prodId: "-//Johannes Kaindl//calendar-notes//DE" });
export const { parseContact, applyContactMutation, newContactVcf } = createVcard(ICAL);
