// vendored from obsidian-kit@0.178.0, src/pure/strict-text.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Text aus Bytes, nur wenn sie gültiges UTF-8 sind; ein BOM bleibt Teil des Texts (ein Zurückschreiben erhält ihn). */
export function strictText(data: ArrayBuffer): string | null {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data); } catch { return null; }
}
