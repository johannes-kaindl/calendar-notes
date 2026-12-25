// vendored from obsidian-kit@0.169.0, src/apps/calendar-notes/core/transform/heal-data-lines.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Bis Kit 0.168 ging der ganze Rohtext durch die Erkennung des Pseudonymizers. Ein Datum ohne Uhrzeit oder eine lange Zahl galt dort als Telefonnummer, und im gespeicherten Rohtext steht seither ein Platzhalter
// (`DTSTART;VALUE=DATE:Telefon_…`): der Termin lässt sich nicht mehr lesen. Neue Rohtexte behalten diese Zeilen (`splitRaw`); hier heilen die gespeicherten.
import { restoreDataLines } from "../../../../kit/vcard-raw-shape";
import type { CollectionState } from "../state/collection-state";

/** `restoreDataLines` über alle gespeicherten Objekte. `reveal`: der Rückweg für eine Zeile, `undefined`, wenn er sie nicht auflösen kann. Gibt es nichts zu heilen, kommt `state` selbst zurück. */
export function healDataLines(state: CollectionState, reveal: (line: string) => string | undefined): CollectionState {
  const healed: CollectionState["objects"] = {};
  for (const [hp, o] of Object.entries(state.objects)) {
    const raw = restoreDataLines(o.raw, reveal);
    if (raw !== o.raw) healed[hp] = { ...o, raw };
  }
  return Object.keys(healed).length === 0 ? state : { ...state, objects: { ...state.objects, ...healed } };
}
