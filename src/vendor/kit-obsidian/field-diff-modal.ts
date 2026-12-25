// vendored from obsidian-kit@0.169.0, src/obsidian/field-diff-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Vorschau eines Einzel-Befehls als Feld-Diff (Feld, vorher, nachher) mit Abbrechen links und Ausführen rechts (UI-STANDARD §2). Zusammengeführt aus den zwei
 *  Kopien `PlanPreviewModal` von mailstone (Zusage: bestätigt, abgebrochen, einmal) und calendar-notes (Hinweiszeile, Ausführen im Dialog mit Konflikt und
 *  Wiederholen), 2026-12-05. Texte und die Aufbereitung der Zeilen (Feldnamen, Gründe) macht der Aufrufer.
 *
 *  `FIELD_DIFF_CSS` gehört wortgleich in die `styles.css` des Konsumenten. */
import { ButtonComponent, Modal, Notice, type App } from "obsidian";
import { errorMessage } from "../code-kit/error-message";

export interface FieldDiffRow { field: string; before?: string; after?: string }

export interface FieldDiffTexts {
  /** Spaltenköpfe. */
  field: string;
  before: string;
  after: string;
  confirm: string;
  cancel: string;
  /** Nur nach einem Konflikt; fehlt er, gibt es dann nur „Abbrechen“. */
  retry?: string;
  /** Meldung, wenn `run` wirft; ohne sie die Fehlermeldung selbst. */
  unexpected?: (message: string) => string;
  /** Zelle für einen fehlenden Vorher- oder Nachher-Wert. */
  empty?: string;
}

export type FieldDiffOutcome =
  | { kind: "done" }
  /** Der Stand hat sich geändert: der Dialog bleibt offen, zeigt die Meldung und bietet „Wiederholen“. */
  | { kind: "conflict"; message: string }
  | { kind: "failed"; message: string };

export interface FieldDiffOptions {
  title: string;
  summary: string;
  /** Zusatzzeile unter der Zusammenfassung (z. B. wie eine Einladung hinausgeht). */
  hint?: string;
  rows: readonly FieldDiffRow[];
  texts: FieldDiffTexts;
  /** Führt im Dialog aus. Fehlt es, löst „Ausführen“ sofort `confirmed` auf und der Aufrufer führt selbst aus. */
  run?: () => Promise<FieldDiffOutcome>;
  /** Zusätzliche Klasse des Aufrufers am Dialog. */
  cls?: string;
}

/** `confirmed`: bestätigt (mit `run`: ausgeführt). `retry`: nach einem Konflikt „Wiederholen“ gewählt. `failed`: der Lauf ist gescheitert, die Meldung hat
 *  der Nutzer schon gesehen. `cancelled`: nichts geschrieben. */
export type FieldDiffResult = "confirmed" | "cancelled" | "retry" | "failed";

class FieldDiffModal extends Modal {
  private done: ((r: FieldDiffResult) => void) | null;
  private footer: HTMLElement | null = null;
  private running = false;
  private closed = false;
  /** Ergebnis, mit dem das Schließen auflöst; nach einem Konflikt `failed` statt `cancelled`. */
  private onDismiss: FieldDiffResult = "cancelled";

  constructor(app: App, private readonly options: FieldDiffOptions, done: (r: FieldDiffResult) => void) {
    super(app);
    this.done = done;
  }

  onOpen(): void {
    const { options } = this;
    const { texts } = options;
    if (options.cls !== undefined) this.modalEl.addClass(options.cls);
    this.modalEl.addClass("okit-titled-modal");
    this.titleEl.setText(options.title);
    this.contentEl.createEl("p", { text: options.summary });
    if (options.hint !== undefined) this.contentEl.createEl("p", { cls: "okit-diff-hint", text: options.hint });
    if (options.rows.length > 0) {
      const table = this.contentEl.createEl("table", { cls: "okit-diff-table" });
      const head = table.createEl("thead").createEl("tr");
      for (const h of [texts.field, texts.before, texts.after]) head.createEl("th", { text: h, attr: { scope: "col" } });
      const body = table.createEl("tbody");
      const empty = texts.empty ?? "—";
      for (const row of options.rows) {
        const tr = body.createEl("tr");
        for (const cell of [row.field, row.before ?? empty, row.after ?? empty]) tr.createEl("td", { text: cell });
      }
    }
    this.footer = this.contentEl.createDiv({ cls: "modal-button-container" });
    const cancel = new ButtonComponent(this.footer).setButtonText(texts.cancel).onClick(() => { this.close(); });
    const confirm = new ButtonComponent(this.footer).setButtonText(texts.confirm).setCta().onClick(() => {
      if (this.running) return;
      const run = options.run;
      if (run === undefined) { this.finish("confirmed"); this.close(); return; }
      void this.execute(run, [cancel, confirm]);
    });
  }

  onClose(): void {
    this.closed = true;
    // Läuft gerade geschrieben, entscheidet das Ergebnis, nicht das Schließen: sonst meldete der Dialog „abgebrochen“ über einem geschriebenen Stand.
    if (!this.running) this.finish(this.onDismiss);
    this.contentEl.empty();
  }

  private async execute(run: () => Promise<FieldDiffOutcome>, buttons: ButtonComponent[]): Promise<void> {
    this.running = true;
    for (const b of buttons) b.setDisabled(true);
    let outcome: FieldDiffOutcome;
    try {
      outcome = await run();
    } catch (e) {
      const message = errorMessage(e);
      outcome = { kind: "failed", message: this.options.texts.unexpected?.(message) ?? message };
    }
    this.running = false;
    if (outcome.kind === "done") { this.finish("confirmed"); this.close(); return; }
    if (outcome.kind === "failed" || this.closed) { new Notice(outcome.message); this.finish("failed"); this.close(); return; }
    this.showConflict(outcome.message);
  }

  private showConflict(message: string): void {
    const { texts } = this.options;
    this.onDismiss = "failed";
    this.footer?.remove();
    this.contentEl.createEl("p", { cls: "okit-diff-error", text: message, attr: { role: "alert" } });
    this.footer = this.contentEl.createDiv({ cls: "modal-button-container" });
    new ButtonComponent(this.footer).setButtonText(texts.cancel).onClick(() => { this.close(); });
    if (texts.retry === undefined) return;
    const retry = new ButtonComponent(this.footer).setButtonText(texts.retry).setCta().onClick(() => { this.finish("retry"); this.close(); });
    retry.buttonEl.focus();
  }

  private finish(result: FieldDiffResult): void {
    if (this.done === null) return;
    const cb = this.done;
    this.done = null;
    cb(result);
  }
}

/** Zeigt den Dialog und löst auf, wenn der Nutzer fertig ist. */
export function previewFieldDiff(app: App, options: FieldDiffOptions): Promise<FieldDiffResult> {
  return new Promise((resolve) => { new FieldDiffModal(app, options, resolve).open(); });
}

/** Styles des Bausteins; nur Theme-Variablen, Konsumenten kopieren die Konstante wortgleich in ihre `styles.css`. */
export const FIELD_DIFF_CSS = `
.okit-diff-table { width: 100%; border-collapse: collapse; margin: var(--size-4-2) 0; }
.okit-diff-table th,
.okit-diff-table td { text-align: left; vertical-align: top; padding: var(--size-4-1) var(--size-4-2); border-bottom: 1px solid var(--background-modifier-border); overflow-wrap: anywhere; }
.okit-diff-table th { color: var(--text-muted); font-weight: var(--font-medium); }
/* Ohne feste Anteile schrumpft die Tabelle die kurzen Spalten auf einzelne Buchstaben, sobald eine Zelle einen langen Wert trägt. */
.okit-diff-table th:not(:first-child) { width: 40%; }
.okit-diff-table th:first-child,
.okit-diff-table td:first-child { overflow-wrap: break-word; }
.okit-diff-hint { color: var(--text-muted); }
.okit-diff-error { color: var(--text-error); }
`;
