// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/mirror/hand-value.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { fmEquals } from "./hash";
import type { FmVal } from "./profile";
import { frontmatterList } from "../../../../kit/frontmatter";
import { hasPlaceholder } from "../../../../kit/placeholder-names";
import { isWrittenValue, linksAgree } from "../../../../kit/written-value";

/** Einstellung „Von Hand geänderte Werte“. `ask`: hat auch der Server das Feld geändert, bleibt der Handwert und die Stelle wird eine offene Entscheidung.
 *  `note`: der Handwert bleibt, bis der Server das Feld ändert. `server`: der Server ersetzt jeden Handwert. */
export const HAND_VALUE_MODES = ["ask", "note", "server"] as const;
export type HandValueMode = (typeof HAND_VALUE_MODES)[number];

/** `none`: nichts von Hand, der Server darf schreiben. Sonst ein Handwert, und zwar je nach dem, was der Server seit dem letzten Abgleich mit dem Feld getan hat:
 *  `unchanged` nichts, `changed` etwas anderes, `unknown` nicht feststellbar (kein Vergleichswert, oder inzwischen schrieb ein anderes Gerät). */
export type HandValue = "none" | ServerMove;
export type ServerMove = "unchanged" | "changed" | "unknown";

export interface HandValueInput {
  current: unknown;
  /** Der Serverwert jetzt; fehlt er, hat der Server das Feld nicht (mehr). */
  incoming: FmVal | undefined;
  /** Der beim letzten Abgleich geschriebene Wert. */
  written: FmVal | undefined;
  /** Derselbe Stand, wie der Abgleich ihn heute schriebe: daran ist ein Link zu erkennen, den Obsidian beim Verschieben einer Notiz mitgezogen hat. */
  renewed?: FmVal | undefined;
  /** Am alten und neuen Rohtext abgelesen; fehlt es, entscheidet der Vergleich mit `written`. */
  move?: ServerMove | undefined;
  /** Unter Schutz der unersetzte Serverwert; trägt die Notiz noch etwas davon, geht der Schutz vor und der Wert gilt nicht als Handwert. */
  clear?: FmVal | undefined;
  /** Der Schutz ist seit dem letzten Abgleich dazugekommen: auch was damals im Klartext geschrieben wurde, ist Spiegelwert. */
  newlyShielded?: boolean;
}

/** Ordnet den Notizwert eines Felds ein. Verglichen wird linkbewusst: ein neuer Pfad im Link des Abgleichs ist keine Serveränderung. */
export function handValue({ current, incoming, written, renewed, move, clear, newlyShielded = false }: HandValueInput): HandValue {
  const equal = (a: unknown, b: FmVal | undefined): boolean => b !== undefined && fmEquals(a, b, { linkAware: true });
  if (frontmatterList(current).length === 0 || (written !== undefined && isWrittenValue(current, written, renewed))) return "none";
  const among = (v: unknown, list: FmVal | undefined): boolean => list !== undefined && [list].flat().some((w) => equal(v, w));
  if (clear !== undefined && [current].flat().some((v) => (among(v, clear) || (newlyShielded && among(v, written))) && !among(v, incoming))) return "none";
  // Ein- oder ausgeschaltetes Pseudonymisieren ändert die Schreibung, nicht den Server: ersetzt ist derselbe Wert (`clear`), beim Ausschalten ist es nicht zu erkennen.
  const still = move === "unchanged" || (move !== "changed" && written !== undefined && (equal(written, incoming) || equal(written, clear)));
  if (still && written !== undefined) return "unchanged";
  if (equal(current, incoming) && linksAgree(current, incoming)) return "none";
  // Der Abgleich führt das Feld zum ersten Mal (neu zugeordnet): ob der Notizwert neuer ist, weiß niemand.
  if (still) return "unknown";
  return move ?? (written === undefined || (clear === undefined && hasPlaceholder(written) && !hasPlaceholder(incoming)) ? "unknown" : "changed");
}
