// vendored from obsidian-kit@0.169.0, src/obsidian/show-text.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { App, ButtonComponent, Modal } from "obsidian";
import { copyToClipboard } from "./clipboard";

/** Dialog „Text anzeigen“: ein nur lesbares Feld, Kopieren, Schließen und weitere Knöpfe (`actions`), hinter einer Promise-Fassade.
 *
 *  Träger (gelesen am 2026-12-13): calendar-notes `invite.ts` (IcsModal), kuro-gamification `DataIoModal.ts` (ExportDataModal) und `PackIoModal.ts` (ExportPackModal),
 *  koda-agent `prompt-modal.ts`, finance-ledger `TBCPanel.ts` (ImportErrorModal). Bestes Exemplar ist kuros ExportDataModal (Rückfall `ta.select()`, wenn das Kopieren scheitert).
 *  **Zum Bearbeiten ist er nicht da:** ein Text, den der Mensch ändert und abgibt, ist `promptText(app, { multiline: true })`.
 *
 *  Was die Träger unterscheidet, ist hier Parameter oder hat einen Grund:
 *
 *  - **Feld** (koda, finance: `pre`): immer ein `textarea readonly`. Ein Grund für `pre` steht nirgends; das Feld lässt sich markieren, scrollen und von Screenreadern lesen.
 *  - **Scheitert das Kopieren** (kuro: markiert still, calendar und finance: Meldung): das Feld markiert seinen Text und es erscheint keine Meldung, der Text steht zum Kopieren von Hand bereit.
 *    Kopiert der Knopf **anderen** Text als den gezeigten (`copyText`, finance: Befehl statt Fehlerdetails), hilft Markieren nicht; dann kommt die Meldung (`failedMessage`, Vorgabe des Kits „Copy failed“).
 *  - **Knöpfe** (kuro: eigene Klassen): native Knopfreihe, Schließen links, `actions`, Kopieren rechts (UI-STANDARD § 2); Kopieren ist Hauptknopf, solange keine Aktion `cta` setzt.
 *  - **Beschriftung**: Parameter mit englischen Vorgaben, das Kit bleibt i18n-frei.
 *
 *  Koda lud den Text erst im offenen Dialog: hier vor dem Öffnen laden (`showText(app, { text: await preview(), … })`). */
export interface ShowTextAction {
  label: string;
  /** Hauptknopf; dann ist „Kopieren“ neutral. */
  cta?: boolean;
  /** Bekommt den gezeigten Text. Danach schließt der Dialog, außer die Antwort ist `false` (auch als Promise). Während ein Promise läuft, ist der Knopf gesperrt. */
  onClick: (text: string) => void | boolean | Promise<void | boolean>;
}

export interface ShowTextOptions {
  /** Titelzeile des Dialogs; zugleich der Name des Feldes für Screenreader. */
  title: string;
  /** Optionaler Text unter dem Titel: ein Absatz oder eine Zeile je Array-Element. */
  message?: string | string[];
  /** Der gezeigte Text. */
  text: string;
  /** Zeilen des Feldes. Vorgabe 14. */
  rows?: number;
  /** Vorgabe `"Copy"`. */
  copyLabel?: string;
  /** Was „Kopieren“ in die Zwischenablage legt, wenn es nicht der gezeigte Text ist. */
  copyText?: string;
  /** Erfolgsmeldung nach dem Kopieren; ohne sie bleibt es still. */
  copiedMessage?: string;
  /** Meldung, wenn das Kopieren scheitert (siehe oben, wann sie erscheint). */
  failedMessage?: string;
  /** Vorgabe `"Close"`. */
  closeLabel?: string;
  /** Weitere Knöpfe zwischen Schließen und Kopieren. */
  actions?: ShowTextAction[];
}

class ShowTextModal extends Modal {
  private done: (() => void) | null;

  constructor(app: App, private readonly opts: ShowTextOptions, done: () => void) {
    super(app);
    this.done = done;
  }

  onOpen(): void {
    this.modalEl.addClass("okit-titled-modal");
    const { opts, contentEl } = this;
    this.titleEl.setText(opts.title);
    const message = opts.message;
    if (message !== undefined) for (const line of Array.isArray(message) ? message : [message]) contentEl.createEl("p", { text: line });
    const field = contentEl.createEl("textarea", {
      cls: "okit-show-text",
      // `cols`: Schaltet Obsidian das Plugin ab, ist dessen styles.css weg, ein offener Dialog steht aber noch da. Mit SHOW_TEXT_CSS gilt die volle Breite.
      attr: { rows: String(opts.rows ?? 14), cols: "60", readonly: "readonly", spellcheck: "false", "aria-label": opts.title },
    });
    field.value = opts.text;
    const btns = contentEl.createDiv({ cls: "modal-button-container" });
    new ButtonComponent(btns).setButtonText(opts.closeLabel ?? "Close").onClick(() => { this.close(); });
    const actions = opts.actions ?? [];
    for (const action of actions) {
      const b = new ButtonComponent(btns).setButtonText(action.label).onClick(() => { this.act(action, b); });
      if (action.cta === true) b.setCta();
    }
    const copy = new ButtonComponent(btns).setButtonText(opts.copyLabel ?? "Copy").onClick(() => { this.copy(field); });
    if (!actions.some((a) => a.cta === true)) copy.setCta();
  }

  onClose(): void {
    this.contentEl.empty();
    const done = this.done;
    this.done = null;
    done?.();
  }

  private act(action: ShowTextAction, button: ButtonComponent): void {
    const result = action.onClick(this.opts.text);
    if (result instanceof Promise) {
      button.setDisabled(true);
      void result.then((keep) => { if (keep !== false) this.close(); }).finally(() => { button.setDisabled(false); });
    } else if (result !== false) {
      this.close();
    }
  }

  private copy(field: HTMLTextAreaElement): void {
    const { copyText, copiedMessage, failedMessage, text } = this.opts;
    const shown = copyText === undefined;
    void copyToClipboard(copyText ?? text, {
      ...(copiedMessage !== undefined ? { copiedMessage } : {}),
      ...(failedMessage !== undefined ? { failedMessage } : shown ? { failedMessage: null } : {}),
      ...(shown ? { onFailed: () => { field.select(); } } : {}),
    });
  }
}

/** Öffnet den Dialog; löst auf, sobald er geschlossen ist.
 *  @example await showText(app, { title: "Export", text: json, copiedMessage: t("copied") }); */
export function showText(app: App, opts: ShowTextOptions): Promise<void> {
  return new Promise((resolve) => {
    new ShowTextModal(app, opts, resolve).open();
  });
}

/** Gehört in die `styles.css` des Consumers — das Kit injiziert kein CSS. Nur Theme-Variablen. */
export const SHOW_TEXT_CSS = `
/* Gezeigt werden JSON, Kalenderdaten, Befehle und Prompts: volle Breite und Dickte, damit Einrückungen lesbar bleiben. */
.okit-show-text { display: block; width: 100%; box-sizing: border-box; resize: vertical; font-family: var(--font-monospace); font-size: var(--font-ui-small); }
`;
