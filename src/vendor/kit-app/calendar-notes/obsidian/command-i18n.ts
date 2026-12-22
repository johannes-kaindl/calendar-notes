// vendored from obsidian-kit@0.161.4, src/apps/calendar-notes/obsidian/command-i18n.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { CommandDescriptor, CommandPlan } from "../core/commands/types";
import { tOr } from "../../../code-kit/i18n";

/**
 * i18n-Bruecke fuer Kommando-Deskriptoren/-Plaene (M5, Task 1) — Kern bleibt i18n-frei
 * (`src/core/**`, `check:pure`), traegt aber die Schluessel (`titleKey`/`descriptionKey`/
 * `summaryKey`/`FieldSchema.descriptionKey`) UND einen englischen Fallback-Text je Feld.
 * Aufgeloest wird ausschliesslich hier, in der Obsidian-Schicht.
 *
 * Aufgeloest wird mit code-kit `tOr`: fehlt ein Key im aktiven UND im EN-Woerterbuch (`registerCommands()` ist oeffentliche API, ein
 * Fremd-Deskriptor kann eigene Keys tragen), steht der mitgelieferte englische Text da statt des rohen Keys.
 */
/** Uebersetzter Titel eines Kommando-Deskriptors, mit Rueckfall auf `descriptor.title`. */
export function trTitle(descriptor: CommandDescriptor): string {
  return tOr(descriptor.titleKey, descriptor.title);
}

/** Uebersetzte Beschreibung eines Kommando-Deskriptors, mit Rueckfall auf `descriptor.description`. */
export function trDescription(descriptor: CommandDescriptor): string {
  return tOr(descriptor.descriptionKey, descriptor.description);
}

/** Titel + Beschreibung eines Deskriptors in einem Aufruf — fuer Formular-/Suggester-Anzeige. */
export function tr(descriptor: CommandDescriptor): { title: string; description: string } {
  return { title: trTitle(descriptor), description: trDescription(descriptor) };
}

/** Uebersetzte `CommandPlan.summary`, mit Rueckfall auf `plan.summary` (bereits fertig
 *  formatierter englischer Text mit denselben Argumenten). */
export function trPlan(plan: CommandPlan): string {
  return tOr(plan.summaryKey, plan.summary, ...plan.summaryArgs);
}
