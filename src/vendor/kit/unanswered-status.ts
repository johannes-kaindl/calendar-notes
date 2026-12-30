// vendored from obsidian-kit@0.173.0, src/pure/unanswered-status.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Hat auf die Anfrage niemand geantwortet? `0` steht für: keine Verbindung, oder die eigene Frist lief ab (so melden es Transporte, die nicht werfen); `504`, `522`, `524`: ein Vermittler wartete vergeblich auf den Server.
 *  Wer viele Anfragen nacheinander stellt, hört dann auf: die nächste kostet wohl wieder eine volle Frist. Ein 500 oder 503 ist dagegen eine Antwort und kam sofort. */
export const isUnansweredStatus = (status: number): boolean => [0, 504, 522, 524].includes(status);
