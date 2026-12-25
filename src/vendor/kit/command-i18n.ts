// vendored from obsidian-kit@0.171.1, src/pure/command-i18n.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** command-i18n — Titel, Beschreibung und Plan-Satz eines Kommandos uebersetzen.
 *
 *  Herkunft: calendar-notes und mailstone `obsidian/command-i18n.ts` (in allen vier Funktionen gleich). Der Kern einer App bleibt i18n-frei,
 *  traegt aber die Schluessel und je Feld einen englischen Rueckfall-Text; aufgeloest wird mit code-kit `tOr` (fehlt der Schluessel, steht
 *  der Rueckfall woertlich da: ein Fremd-Deskriptor darf eigene Schluessel tragen). Feld-Beschreibungen: `schema-i18n`. */
import { tOr } from "../code-kit/i18n";

/** Der uebersetzbare Teil eines Kommando-Deskriptors. */
export interface TranslatableCommand {
  titleKey: string;
  title: string;
  descriptionKey: string;
  description: string;
}

/** Der uebersetzbare Teil eines Kommando-Plans. `summary` ist schon mit `summaryArgs` formatiert. */
export interface TranslatablePlan {
  summaryKey: string;
  summary: string;
  summaryArgs: (string | number)[];
}

/** Uebersetzter Titel, mit Rueckfall auf `title`. */
export function trTitle(command: TranslatableCommand): string {
  return tOr(command.titleKey, command.title);
}

/** Uebersetzte Beschreibung, mit Rueckfall auf `description`. */
export function trDescription(command: TranslatableCommand): string {
  return tOr(command.descriptionKey, command.description);
}

/** Titel und Beschreibung in einem Aufruf, fuer Formular und Auswahlliste. */
export function tr(command: TranslatableCommand): { title: string; description: string } {
  return { title: trTitle(command), description: trDescription(command) };
}

/** Uebersetzter Plan-Satz, mit Rueckfall auf `summary` (nicht erneut gefuellt). */
export function trPlan(plan: TranslatablePlan): string {
  return tOr(plan.summaryKey, plan.summary, ...plan.summaryArgs);
}
