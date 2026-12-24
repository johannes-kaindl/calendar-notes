// vendored from obsidian-kit@0.164.7, src/obsidian/schema-form-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** schema-form-modal — Formular aus einem `ObjectSchema` (code-kit `validate-input`), Ergebnis als Wert (seit Welle 49, k-obs).
 *
 *  `pickSchemaForm(app, opts)` / `new SchemaFormModal(app, opts).pick()` öffnet das Fenster und liefert das geprüfte Objekt oder `null` (Abbruch, Esc, Klick daneben).
 *  Je Feld eine `Setting`-Zeile: `boolean` Schalter, `enum` Auswahl, `array` und `format: "multiline"` Textfeld mit mehreren Zeilen (eine Zeile je Eintrag), `format: "date"`
 *  `input[type=date]`, sonst Textfeld (`date-time` mit Platzhalter). Vorbelegung: `initial[key]`, sonst `default` des Felds.
 *  Texte, Feldnamen und Befund-Sätze gehören dem Aufrufer (das Kit hat kein `t()`); Befunde stehen je Zeile in `<cls>-form-errors`, das CSS dazu auch.
 *  `fieldExtra` hängt an eine Zeile eigene Bedienung (calendar-notes: „Kontakt wählen“ bei `format: "email"`).
 *
 *  Herkunft: calendar-notes `obsidian/command-modal.ts` (übersetzte Namen, Vorbelegung, Fehlerblock) und mailstone `obsidian/modals/schema-form-modal.ts`
 *  (`pick()` mit `null`, Datumsfeld). Benannter Unterschied zu beiden: ein `date`-Feld mit einer Vorbelegung, die kein `JJJJ-MM-TT` ist (etwa `--0512` aus vCard),
 *  bleibt ein Textfeld, weil das Datumsfeld sie still leeren würde. */
import { ButtonComponent, Modal, Setting, type App } from "obsidian";
import { inputIssues, type FieldSchema, type ObjectSchema, type ValidationIssue } from "../code-kit/validate-input";
import { scalarToString } from "../code-kit/string-list";

export interface SchemaFormStrings {
  cancel: string;
  submit: string;
  dateTimePlaceholder?: string;
}

export interface SchemaFormOptions {
  title: string;
  /** Absatz unter dem Titel. */
  description?: string;
  schema: ObjectSchema;
  /** Vorbelegung je Feld; schlägt `default` des Schemas. */
  initial?: Record<string, unknown>;
  strings: SchemaFormStrings;
  /** Präfix der CSS-Klasse `<cls>-form-errors`. */
  cls: string;
  /** Anzeigename eines Felds (Vorgabe: der Schlüssel). */
  fieldName?: (key: string) => string;
  /** Beschreibung eines Felds (Vorgabe: `field.description`). */
  fieldDescription?: (field: FieldSchema) => string | undefined;
  /** Satz zu einem Befund (Vorgabe: die englische Meldung des Kits). */
  describeIssue?: (schema: ObjectSchema, issue: ValidationIssue) => string;
  /** Nach einem abgelehnten Absenden (etwa ein Hinweis). */
  onInvalid?: () => void;
  /** Eigene Bedienung an der Zeile eines Felds; `setValue` setzt Wert und Anzeige eines Textfelds. */
  fieldExtra?: (key: string, field: FieldSchema, setting: Setting, setValue: (value: string) => void) => void;
}

const text = (v: unknown): string => scalarToString(v) ?? "";
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Rohwerte der Felder (Text, bei Schaltern boolean) in die Typen des Schemas: Zahl parsen, Liste aus Zeilen; leere OPTIONALE Felder fallen weg, leere Pflichtfelder
 *  bleiben, damit die Prüfung sie bemängelt. Schlüssel, die das Schema nicht kennt, werden übergangen. */
export function parseFormValues(schema: ObjectSchema, raw: Record<string, unknown>): Record<string, unknown> {
  const required = new Set(schema.required ?? []);
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema.properties ?? {})) {
    const v = raw[key];
    if (v === undefined) continue;
    if (field.type === "boolean") { out[key] = Boolean(v); continue; }
    if (field.type === "number" || field.type === "integer") {
      const s = text(v).trim();
      if (s === "" && !required.has(key)) continue;
      out[key] = Number(s);
      continue;
    }
    if (field.type === "array") {
      const items = (typeof v === "string" ? v : "").split("\n").map((x) => x.trim()).filter((x) => x !== "");
      if (items.length === 0 && !required.has(key)) continue;
      out[key] = items;
      continue;
    }
    const s = text(v);
    if (s === "" && !required.has(key)) continue;
    out[key] = s;
  }
  return out;
}

export class SchemaFormModal extends Modal {
  private readonly values: Record<string, unknown> = {};
  private resolve: ((value: Record<string, unknown> | null) => void) | null = null;
  private errorsEl: HTMLElement | null = null;

  private readonly dateInputs = new Map<string, HTMLInputElement>();

  constructor(app: App, private readonly opts: SchemaFormOptions) {
    super(app);
    // Verschachtelte Felder kann das Formular nicht zeigen; still weglassen verlöre ihre Vorbelegung.
    for (const [key, field] of Object.entries(opts.schema.properties ?? {})) {
      if (field.type === "object") throw new Error(`schema-form-modal: nested object field ${key}`);
    }
  }

  /** Öffnet das Fenster; `null` bei Abbruch. Einmal je Fenster. */
  pick(): Promise<Record<string, unknown> | null> {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.open();
    });
  }

  onOpen(): void {
    this.modalEl.addClass("okit-titled-modal");
    const { opts } = this;
    this.titleEl.setText(opts.title);
    if (opts.description !== undefined && opts.description !== "") this.contentEl.createEl("p", { text: opts.description, cls: "setting-item-description" });
    for (const [key, field] of Object.entries(opts.schema.properties ?? {})) this.renderField(key, field);
    this.errorsEl = this.contentEl.createDiv({ cls: `${opts.cls}-form-errors` });
    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    new ButtonComponent(buttons).setButtonText(opts.strings.cancel).onClick(() => { this.close(); });
    new ButtonComponent(buttons).setButtonText(opts.strings.submit).setCta().onClick(() => { this.submit(); });
  }

  onClose(): void {
    this.contentEl.empty();
    this.settle(null);
  }

  private renderField(key: string, field: FieldSchema): void {
    const { opts } = this;
    const setting = new Setting(this.contentEl).setName(opts.fieldName?.(key) ?? key);
    const description = opts.fieldDescription ? opts.fieldDescription(field) : field.description;
    if (description !== undefined && description !== "") setting.setDesc(description);
    // `null` ist eine leere Vorbelegung, kein Grund für `default`.
    const given = opts.initial?.[key];
    const initial = given === null ? "" : given ?? ("default" in field ? field.default : undefined);
    let show: ((value: string) => void) | null = null;
    const setValue = (value: string): void => { this.values[key] = value; show?.(value); };

    if (field.type === "boolean") {
      this.values[key] = initial === true || initial === "true";
      setting.addToggle((c) => { c.setValue(Boolean(this.values[key])); c.onChange((v) => { this.values[key] = v; }); });
    } else if (field.type === "string" && field.enum) {
      // Ein fremder Wert bleibt sichtbar als eigene Option und fällt beim Absenden als `not-in-enum` auf.
      const chosen = typeof initial === "string" && initial !== "" ? initial : undefined;
      const options = chosen === undefined || field.enum.includes(chosen) ? field.enum : [...field.enum, chosen];
      const start = chosen ?? options[0] ?? "";
      this.values[key] = start;
      setting.addDropdown((c) => {
        for (const option of options) c.addOption(option, option);
        c.setValue(start);
        c.onChange((v) => { this.values[key] = v; });
        show = (v) => { c.setValue(v); };
      });
    } else {
      const lines = field.type === "array" || (field.type === "string" && field.format === "multiline");
      const start = Array.isArray(initial) ? initial.map(text).join("\n") : text(initial);
      this.values[key] = start;
      const fill = (c: { setValue(v: string): unknown; onChange(cb: (v: string) => void): unknown }): void => {
        c.setValue(start);
        c.onChange((v) => { this.values[key] = v; });
        show = (v) => { c.setValue(v); };
      };
      if (lines) {
        setting.addTextArea((c) => { c.inputEl.rows = field.type === "array" ? 4 : 6; fill(c); });
      } else {
        setting.addText((c) => {
          if (field.type === "string" && field.format === "date" && (start === "" || ISO_DAY.test(start))) { c.inputEl.type = "date"; this.dateInputs.set(key, c.inputEl); }
          if (field.type === "string" && field.format === "date-time" && opts.strings.dateTimePlaceholder !== undefined) c.setPlaceholder(opts.strings.dateTimePlaceholder);
          fill(c);
        });
      }
    }
    opts.fieldExtra?.(key, field, setting, setValue);
  }

  private submit(): void {
    const { schema } = this.opts;
    const parsed = parseFormValues(schema, this.values);
    const issues = inputIssues(schema, parsed).filter((i) => i.severity !== "warning");
    // Ein halb ausgefülltes Datumsfeld liefert "" ohne Ereignis; das ist eine Falscheingabe, keine leere.
    for (const [key, input] of this.dateInputs) {
      if (input.validity?.badInput === true) issues.push({ path: key, code: "format", message: `${key}: must be a date (YYYY-MM-DD)` });
    }
    if (issues.length > 0) {
      this.errorsEl?.empty();
      for (const issue of issues) this.errorsEl?.createEl("p", { text: this.opts.describeIssue?.(schema, issue) ?? issue.message });
      this.opts.onInvalid?.();
      return;
    }
    this.settle(parsed);
    this.close();
  }

  private settle(value: Record<string, unknown> | null): void {
    const resolve = this.resolve;
    this.resolve = null;
    resolve?.(value);
  }
}

/** Kurzform: `await pickSchemaForm(app, opts)`, `null` bei Abbruch. */
export function pickSchemaForm(app: App, opts: SchemaFormOptions): Promise<Record<string, unknown> | null> {
  return new SchemaFormModal(app, opts).pick();
}
