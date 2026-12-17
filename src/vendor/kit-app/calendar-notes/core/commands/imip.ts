// vendored from obsidian-kit@0.159.3, src/apps/calendar-notes/core/commands/imip.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { parseEvents, primaryEvent } from "../ical";
import type { CommandPlan } from "./types";
import type { ImipMessage } from "../../../../kit/calendar-notes-source";
import { insertMethod } from "../../../../code-kit/ical-write";

export type { ImipMessage };

/** Sprach-Text fuer `buildImip` — `src/core/**` bleibt i18n-frei (kein `t()`-Import, `check:pure`
 *  scannt zwar nur obsidian/node/DOM, aber deutschsprachige Literale gehoeren trotzdem nicht in
 *  den Kern): der Aufrufer (`invite.ts`) reicht die uebersetzten Labels durch. */
export interface ImipLabels {
  invitation: string;
  cancellation: string;
  title: string;
  time: string;
  location: string;
  description: string;
}

function displayTime(start: string, end?: string): string {
  return end ? `${start} – ${end}` : start;
}

/** Baut die iMIP-Nachricht (Betreff/Klartext/ics mit METHOD) aus einem `CommandPlan` mit
 *  `invite` (event-commands.ts fuellt das bei Kommandos, die eine Zu-/Absage ausloesen).
 *  Pure — kein Obsidian-/Node-/DOM-Zugriff (`src/core/**`, `check:pure`); `opts.labels`
 *  liefert die deutsch/englisch uebersetzten Beschriftungen (der Aufrufer liest sie aus
 *  `t("invite.label.*")`, s. `src/obsidian/invite.ts`). */
export function buildImip(plan: CommandPlan, method: "REQUEST" | "CANCEL", from: string, opts: { now: Date; labels: ImipLabels }): ImipMessage {
  if (!plan.invite) throw new Error("buildImip: plan carries no invite data");
  const ics = insertMethod(plan.newRaw, method);
  const ev = primaryEvent(parseEvents(ics));
  if (!ev) throw new Error("buildImip: no VEVENT in the plan");

  const { labels } = opts;
  const title = ev.summary;
  const time = displayTime(ev.start, ev.end);
  const verb = method === "CANCEL" ? labels.cancellation : labels.invitation;
  const subject = `${verb}: ${title}, ${time}`;

  const lines = [`${labels.title}: ${title}`, `${labels.time}: ${time}`];
  if (ev.location) lines.push(`${labels.location}: ${ev.location}`);
  if (ev.description) lines.push(`${labels.description}: ${ev.description}`);
  const text = lines.join("\n");

  return { method, from, to: plan.invite.attendees, subject, text, ics };
}
