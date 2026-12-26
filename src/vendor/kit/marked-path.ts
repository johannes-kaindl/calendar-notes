// vendored from obsidian-kit@0.171.2, src/pure/marked-path.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Ein Vault-Pfad für eine Rückfrage („Aufgabe löschen: …“): was man nicht sieht, steht als `[U+200B]` da. Zwei verschiedene Dateien sehen darin nie gleich aus.
//
// Ablehnen (die Fassung davor in `tasknotes-provider`) war zu streng: Persisch braucht U+200C, ein Emoji mit Hautton und Verbinder trägt U+200D, japanische Namen U+3000. Solche Aufgaben ließen sich
// anlegen, aber nicht mehr ändern. Unsichtbares wegzulassen wäre zu lasch: gelöscht würde `a<U+200C>b.md`, während `ab.md` im Dialog steht (Urteil 47, Welle 50).
//
// Stehen bleibt, was ein sichtbares Zeichen formt: der Verbinder zwischen zwei Bildzeichen (auch hinter einem Hautton), U+FE0F hinter einem Zeichen, das ohne ihn als Text erschiene, und die Tastenkappe.
// Markiert wird auch das zweite von zwei Leerzeichen und eines am Rand (HTML zieht sie zusammen), jeder andere Leerraum und ein Name, der selbst `[U+200B]` heißt.
// Nur für die Anzeige: gelesen und geschrieben wird immer der Pfad selbst. Andere Aufgabe als code-kit `visibleLine`, das Unsichtbares weglässt.

const KEPT = String.raw`\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?\u200D(?=\p{Extended_Pictographic})|(?!\p{Emoji_Presentation})\p{Extended_Pictographic}\uFE0F|[0-9#*]\uFE0F(?=\u20E3)`;
const HIDDEN = String.raw`\[(?=U\+[0-9A-F]{4,6}\])|(?! )[\p{Zs}\p{Zl}\p{Zp}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]`;
const PART = new RegExp(`(${KEPT})|(^ +| {2,}| $)|${HIDDEN}`, "gu");

const mark = (c: string): string => `[U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`;

/** @example markedPath("Tasks/a\u200Cb.md") // → "Tasks/a[U+200C]b.md"
 *  @example markedPath("Tasks/Büro äöü.md") // → "Tasks/Büro äöü.md" */
export function markedPath(path: string): string {
  return path.replace(PART, (hit: string, kept: string | undefined, blanks: string | undefined, at: number) => {
    if (kept !== undefined) return hit;
    if (blanks === undefined) return mark(hit);
    // Das erste Leerzeichen einer Folge ist ein gewöhnliches, außer am Rand.
    const plain = at > 0 && blanks.length > 1 ? " " : "";
    return plain + mark(" ").repeat(blanks.length - plain.length);
  });
}
