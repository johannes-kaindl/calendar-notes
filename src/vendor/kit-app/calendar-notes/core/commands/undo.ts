// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/core/commands/undo.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { parseEvents, primaryEvent } from "../ical";
import { parseContact } from "../ical";
import { diffEventFields, hrefOfEventTarget } from "./event-commands";
import { diffContactFields, hrefOfContactTarget } from "./contact-commands";
import type { CommandContext, CommandDescriptor, CommandPlan } from "./types";
import { assertNever, nichtUnterstuetzt } from "../mirror/kind";
import { CoreError } from "../errors";

export interface HistoryEntry {
  etag: string;
  raw: string;
  at: string;
}

export function planUndoLast(ctx: CommandContext, history: HistoryEntry[]): CommandPlan | null {
  const prev = history[0];
  if (!prev) return null;
  const summary = `Undo last change (state from ${prev.at})`;
  const summaryKey = "plan.undo.last.summary";
  const summaryArgs = [prev.at];
  if (ctx.profile.kind === "event") {
    const beforeEv = ctx.raw ? primaryEvent(parseEvents(ctx.raw)) : undefined;
    const afterEv = primaryEvent(parseEvents(prev.raw));
    if (!afterEv) throw new CoreError("undoNoVevent", "undo: no VEVENT in the history");
    return {
      commandId: "undo.last", target: ctx.target, summary, summaryKey, summaryArgs, diff: diffEventFields(beforeEv, afterEv), newRaw: prev.raw, fromRaw: prev.raw,
      etag: ctx.etag, contentType: "text/calendar", hrefForPut: hrefOfEventTarget(ctx.target), createsNew: false,
    };
  }
  if (ctx.profile.kind === "todo") nichtUnterstuetzt(ctx.profile.kind, "Undo");
  else if (ctx.profile.kind !== "contact") assertNever(ctx.profile.kind, "Undo");
  const beforeContact = ctx.raw ? parseContact(ctx.raw) : undefined;
  const afterContact = parseContact(prev.raw);
  return {
    commandId: "undo.last", target: ctx.target, summary, summaryKey, summaryArgs, diff: diffContactFields(beforeContact, afterContact), newRaw: prev.raw, fromRaw: prev.raw,
    etag: ctx.etag, contentType: "text/vcard", hrefForPut: hrefOfContactTarget(ctx.target), createsNew: false,
  };
}

/** Registry-Eintrag fuer `planUndoLast` (Fix-Runde 1, Punkt 0) — vorher nur als freie Funktion
 *  erreichbar, ausschliesslich aus `CommandFlow.runUndo()`. Als regulaerer Deskriptor jetzt auch
 *  ueber `commandsFor()`/`api.plan("undo.last", …)` erreichbar (GUI-Smoke P12). `kind: "any"`,
 *  weil dasselbe Kommando auf Termine UND Kontakte wirkt (`ctx.profile.kind` entscheidet zur
 *  Laufzeit in `planUndoLast` selbst) — eine zweite Registrierung unter demselben Id wäre ein
 *  Verstoss gegen die Eindeutigkeitspruefung in `registerCommands()`. `appliesTo` prueft NUR
 *  `ctx.history` (vom Aufrufer befuellt, s. `buildCommandContext`) — ein Ziel ohne Verlauf hat
 *  nichts rueckgaengig zu machen. */
export const UNDO_LAST_COMMAND: CommandDescriptor = {
  id: "undo.last",
  kind: "any",
  title: "Undo last change",
  titleKey: "cmd.undo.last.title",
  description: "Restores the previous history entry of the target object",
  descriptionKey: "cmd.undo.last.desc",
  schema: { type: "object", properties: {} },
  appliesTo(ctx: CommandContext): boolean {
    return (ctx.history?.length ?? 0) > 0;
  },
  plan(_input: Record<string, unknown>, ctx: CommandContext): CommandPlan {
    const plan = planUndoLast(ctx, ctx.history ?? []);
    if (!plan) throw new CoreError("undoNoHistory", "undo.last: no history available");
    return plan;
  },
};
