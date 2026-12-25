// vendored from obsidian-kit@0.164.7, src/pure/pseudonymize-mode.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Der Schalter eines Verbrauchers der Pseudonymisierungs-API: Aus, Wenn verfügbar, Verlangt. Rein, damit auch `core/` eines Plugins ihn prüfen kann, ohne die obsidian-Schicht zu importieren;
 *  der Kit-Aufruf (`obsidian/pseudonymizer-call.ts`) reicht Typ und Liste weiter. */
export type PseudonymizeMode = "off" | "if-available" | "required";
/** Die Stellungen des Schalters in Anzeigereihenfolge (Auswahlliste, Prüfung gespeicherter Werte). */
export const PSEUDONYMIZE_MODES: readonly PseudonymizeMode[] = ["off", "if-available", "required"];
export const isPseudonymizeMode = (v: unknown): v is PseudonymizeMode => typeof v === "string" && (PSEUDONYMIZE_MODES as readonly string[]).includes(v);
