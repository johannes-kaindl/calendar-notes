// vendored from obsidian-kit@0.171.1, src/pure/schema-i18n.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** schema-i18n — Uebersetzungen rund um `ObjectSchema` (code-kit `validate-input`), seit Welle 49 (u-b).
 *
 *  Herkunft: calendar-notes `obsidian/command-i18n.ts` (alle drei) und mailstone (`trFieldDescription`, zeichengleich). Ein Feld traegt
 *  `descriptionKey` und als Rueckfall den englischen `description`-Text; aufgeloest wird mit code-kit `tOr`. Die Befund-Saetze gehoeren
 *  dem Aufrufer: `describeIssue` bekommt seine Uebersetzungsfunktion mit den Schluesseln `validation.*`. */
import { tOr } from "../code-kit/i18n";
import type { FieldSchema, ObjectSchema, ValidationIssue } from "../code-kit/validate-input";

/** Liefert den Satz zu einem Schluessel `validation.*`, Positionsargumente `{0}`, `{1}`. */
export type IssueText = (key: string, ...args: (string | number)[]) => string;

/** Uebersetzte Feld-Beschreibung; ohne `descriptionKey` der Text selbst (`undefined` bleibt `undefined`). */
export function trFieldDescription(field: FieldSchema): string | undefined {
  if (!field.descriptionKey) return field.description;
  return tOr(field.descriptionKey, field.description ?? "");
}

/** Uebersetzte Kopie eines Schemas: jede Feld-`description` durch {@link trFieldDescription} ersetzt. */
export function trSchema(schema: ObjectSchema): ObjectSchema {
  const properties: Record<string, FieldSchema> = {};
  for (const [key, field] of Object.entries(schema.properties ?? {})) {
    const description = trFieldDescription(field);
    properties[key] = description === undefined ? field : { ...field, description };
  }
  return { ...schema, properties };
}

/** Der Satz zu einem Pruefbefund (`inputIssues`). Was der Code nicht sagt (Typ, Mindestlaenge, Auswahl, Grenzen), liest die Funktion aus
 *  dem Schema; ein Befund ohne eigenen Satz (`unsupported-type`, `bad-schema`) bleibt der englische Kit-Text. */
export function describeIssue(schema: ObjectSchema, issue: ValidationIssue, text: IssueText): string {
  const root = issue.path.replace(/\[\d+\]$/, "");
  const properties = schema.properties ?? {};
  const field: FieldSchema | undefined = Object.hasOwn(properties, root) ? properties[root] : undefined;
  const isItem = root !== issue.path;
  switch (issue.code) {
    case "not-object": return text("validation.notObject");
    case "missing": return text("validation.missing", issue.path);
    case "unknown-field": return text("validation.unknownField", issue.path);
    // Fuer verschachtelte Objekte gibt es keinen eigenen Satz (das Formular zeigt keine): Kit-Text.
    case "type": return !isItem && field?.type === "object" ? issue.message : text(`validation.type.${isItem ? "string" : (field?.type ?? "string")}`, issue.path);
    case "too-short": return field?.type === "string" && field.minLength !== undefined ? text("validation.tooShort", issue.path, field.minLength) : issue.message;
    case "not-in-enum": return field?.type === "string" && field.enum ? text("validation.notInEnum", issue.path, field.enum.join(", ")) : issue.message;
    case "format": {
      const format = field?.type === "string" ? field.format : field?.type === "array" && !Array.isArray(field.items) && field.items?.type === "string" ? field.items.format : undefined;
      return format === "date" || format === "date-time" || format === "email" ? text(`validation.format.${format}`, issue.path) : issue.message;
    }
    case "below-minimum": return (field?.type === "number" || field?.type === "integer") && field.minimum !== undefined ? text("validation.belowMin", issue.path, field.minimum) : issue.message;
    case "above-maximum": return (field?.type === "number" || field?.type === "integer") && field.maximum !== undefined ? text("validation.aboveMax", issue.path, field.maximum) : issue.message;
    default: return issue.message;
  }
}
