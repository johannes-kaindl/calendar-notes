// vendored from obsidian-kit@0.164.7, src/apps/calendar-notes/core/commands/registry.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { createCommandRegistry } from "../../../../code-kit/command-registry";
import { CONTACT_COMMANDS } from "./contact-commands";
import { EVENT_COMMANDS } from "./event-commands";
import type { CommandContext, CommandDescriptor } from "./types";
import { UNDO_LAST_COMMAND } from "./undo";

// Die Registry ist code-kit `command-registry`; hier stehen nur der Kontext-Typ und der eingebaute Satz. Kommandos registrieren sich
// als Arrays (keine Seiteneffekte beim Import der Kommando-Module). `ensureDefaultCommands()` ist idempotent und gehoert in die
// Komposition: ohne den Aufruf bleibt die Registry leer (GUI-Smoke P10/P11/P13).
const registry = createCommandRegistry<CommandContext, CommandDescriptor>(() => [...EVENT_COMMANDS, ...CONTACT_COMMANDS, UNDO_LAST_COMMAND]);

export const registerCommands = registry.register;
export const ensureDefaultCommands = registry.ensureDefaults;
export const resetCommands = registry.reset;
export const commandRegistry = registry.all;
export const findCommand = registry.find;
export const commandsFor = registry.for;

export function toolDefinitions(): { name: string; description: string; parameters: CommandDescriptor["schema"] }[] {
  return registry.all().map((c) => ({
    name: c.id.replace(/\./g, "_"),
    description: `${c.title} — ${c.description}`,
    parameters: c.schema,
  }));
}
