// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/sync/hand-report.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { NotePlan } from "../mirror/plan";
import type { Notifier } from "./types";

/** Eine Notiz und die Felder, um die es an ihr geht. Nie mit Wert: Meldungen nennen nur Orte. */
export interface HandPlace {
  path: string;
  keys: string[];
}

const stays = (p: NotePlan): p is Extract<NotePlan, { op: "update" | "skip" }> => p.op === "update" || p.op === "skip";

/** Handänderungen und unter Schutz stehen gebliebene Links mit Klarnamen, je Notiz. */
export function handPlaces(plans: readonly NotePlan[]): HandPlace[] {
  return plans.flatMap((p) => {
    const keys = p.op === "delete" ? p.handEdited ?? [] : stays(p) ? [...new Set([...(p.handEdited ?? []), ...(p.linkKept ?? [])])] : [];
    return keys.length > 0 ? [{ path: p.path, keys }] : [];
  });
}

/** Was davon eine Meldung wert ist: was einfach stehen blieb und was als offene Entscheidung geführt wird, meldet nicht jeder Lauf neu. */
export function loudPlaces(plans: readonly NotePlan[]): HandPlace[] {
  return plans.flatMap((p) => {
    const calm = stays(p) ? [...(p.quiet ?? []), ...(p.open ?? [])].filter((k) => !p.linkKept?.includes(k)) : [];
    return handPlaces([p]).map((h) => ({ path: h.path, keys: h.keys.filter((k) => !calm.includes(k)) })).filter((h) => h.keys.length > 0);
  });
}

/** Handwerte, die der Plan stehen lässt: in einer pseudonymisierenden Sammlung stehen sie weiter im Klartext, und ein Handwert kann selbst einen Namen enthalten. */
export function plainPlaces(plans: readonly NotePlan[]): HandPlace[] {
  return plans.flatMap((p) => handPlaces([p]).map((h) => ({ path: h.path, keys: h.keys.filter((k) => p.op !== "update" || (!Object.hasOwn(p.set, k) && !p.unset.includes(k))) })).filter((h) => h.keys.length > 0));
}

export function askedCount(plans: readonly NotePlan[]): number {
  return plans.reduce((n, p) => n + (stays(p) ? p.asked?.length ?? 0 : 0), 0);
}

export const undecidedIn = (plans: readonly NotePlan[]): boolean => plans.some((p) => stays(p) && (p.unsure ?? []).length > 0);

/** Eine Meldung je Art, egal wie viele Notizen es sind. */
export function notifyHandValues(notify: Notifier, places: HandPlace[], asked: number, undecided: boolean): void {
  if (places.length > 0) notify.handEdited(places, undecided);
  if (asked > 0) notify.decisions?.(asked);
}
