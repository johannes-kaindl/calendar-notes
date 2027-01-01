// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/obsidian/decision-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { ButtonComponent, DropdownComponent, Modal, Notice, type App } from "obsidian";
import { setPrivateText } from "../../../kit-obsidian/snapshot-private";
import type { DecisionOutcome, HandDecision, OpenDecision } from "../core/sync/hand-decisions";
import { t } from "../strings";
import { describeError } from "./error-i18n";

export type DecisionChoice = HandDecision["choice"] | "later";

export interface DecisionModalHost {
  apply(decisions: HandDecision[]): Promise<DecisionOutcome | "busy">;
  /** Klartext zu den Platzhaltern einer pseudonymisierenden Sammlung; ohne Rückweg derselbe Text. */
  reveal(source: string, text: string): string;
}

/** Die offenen Fragen je Notiz, in der Reihenfolge ihres Eintreffens. */
export function decisionGroups(open: readonly OpenDecision[]): { path: string; rows: OpenDecision[] }[] {
  const byPath = new Map<string, OpenDecision[]>();
  for (const o of open) byPath.set(o.path, [...(byPath.get(o.path) ?? []), o]);
  return [...byPath].map(([path, rows]) => ({ path, rows }));
}

const noteName = (path: string): string => path.split("/").pop()!.replace(/\.md$/, "");

/** Was zu tun ist: alles außer „Später“. */
export function chosenDecisions(open: readonly OpenDecision[], choices: ReadonlyMap<OpenDecision, DecisionChoice>): HandDecision[] {
  return open.flatMap((o) => {
    const choice = choices.get(o) ?? "later";
    return choice === "later" ? [] : [{ ...o, choice }];
  });
}

/** Ein Frontmatter-Wert als Text: Listen mit einem Eintrag je Zeile, Fehlendes als „(kein Wert)“. */
export function decisionValueText(value: unknown): string {
  if (value === undefined || value === null) return t("decide.removed");
  if (Array.isArray(value)) return value.map(decisionValueText).join("\n");
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Das Fenster der offenen Entscheidungen: je Notiz eine Tabelle, je Feld Notizwert, Serverwert und die Wahl. Vorbelegt ist „Später“, geschrieben wird nur auf Knopfdruck.
 *
 *  Warum kein Kit-Baustein: `previewFieldDiff` und `openChangeReview` bestätigen eine Reihe im Ganzen, `buildReviewList` kennt keine zwei Werte nebeneinander. Vorbild und
 *  Tabelle (`okit-diff-table`) sind der Aufgaben-Abgleich daneben (`todo-sync-modal.ts`). */
export class DecisionModal extends Modal {
  private readonly choices = new Map<OpenDecision, DecisionChoice>();
  private readonly dropdowns = new Map<OpenDecision, DropdownComponent>();
  private buttons: ButtonComponent[] = [];
  private applyButton?: ButtonComponent;
  private running = false;

  constructor(app: App, private readonly decisions: readonly OpenDecision[], private readonly host: DecisionModalHost) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(t("decide.title"));
    this.modalEl.addClass("calendar-notes-decide");
    this.contentEl.createEl("p", { text: t("decide.intro"), cls: "calendar-notes-invite-hint" });
    const groups = decisionGroups(this.decisions);
    const names = groups.map((g) => noteName(g.path));
    groups.forEach((g, n) => this.group(g, names.filter((x) => x === names[n]).length > 1 ? g.path.replace(/\.md$/, "") : names[n]!));
    const bar = this.contentEl.createDiv({ cls: "modal-button-container" });
    const cancel = new ButtonComponent(bar).setButtonText(t("decide.cancel")).onClick(() => this.close());
    const allNote = new ButtonComponent(bar).setButtonText(t("decide.allNote")).onClick(() => this.choose(this.decisions, "note"));
    const allServer = new ButtonComponent(bar).setButtonText(t("decide.allServer")).onClick(() => this.choose(this.decisions, "server"));
    this.applyButton = new ButtonComponent(bar).setCta().onClick(() => { void this.apply(); });
    this.buttons = [cancel, allNote, allServer];
    this.refresh();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  /** `name`: der Dateiname, bei gleichnamigen Notizen mit Ordner. */
  private group(group: { path: string; rows: OpenDecision[] }, name: string): void {
    this.contentEl.createEl("h3", { text: name, attr: { title: group.path } });
    const table = this.contentEl.createEl("table", { cls: "okit-diff-table" });
    const columns = [t("decide.col.field"), t("decide.col.note"), t("decide.col.server"), t("decide.col.choice")];
    const head = table.createEl("thead").createEl("tr");
    for (const text of columns) head.createEl("th", { text, attr: { scope: "col" } });
    const body = table.createEl("tbody");
    for (const row of group.rows) {
      const tr = body.createEl("tr");
      // Am Telefon stehen die Zellen untereinander; der Spaltenname kommt dann aus dem Attribut.
      const cell = (column: number): HTMLElement => tr.createEl("td", { attr: { "data-label": columns[column]! } });
      cell(0).setText(row.key);
      this.value(cell(1), row.source, row.note);
      this.value(cell(2), row.source, row.server);
      const choice = new DropdownComponent(cell(3))
        .addOption("later", t("decide.choice.later")).addOption("note", t("decide.choice.note")).addOption("server", t("decide.choice.server"))
        .setValue("later")
        .onChange((v) => this.choose(row.bound ? group.rows.filter((r) => r.bound && r.source === row.source && r.rid === row.rid) : [row], v as DecisionChoice));
      choice.selectEl.setAttribute("aria-label", t("decide.choice.label", row.key, name));
      this.dropdowns.set(row, choice);
    }
  }

  private value(cell: HTMLElement, source: string, value: unknown): void {
    const light = decisionValueText(value);
    const el = cell.createDiv({ cls: "calendar-notes-decide-value", text: light });
    const shown = this.host.reveal(source, light);
    if (shown !== light) setPrivateText(el, shown, light);
  }

  private choose(rows: Iterable<OpenDecision>, choice: DecisionChoice): void {
    for (const row of rows) {
      this.choices.set(row, choice);
      this.dropdowns.get(row)?.setValue(choice);
    }
    this.refresh();
  }

  private refresh(): void {
    const count = chosenDecisions(this.decisions, this.choices).length;
    this.applyButton?.setButtonText(t("decide.apply", count)).setDisabled(this.running || count === 0);
    for (const b of this.buttons) b.setDisabled(this.running);
    for (const d of this.dropdowns.values()) d.setDisabled(this.running);
  }

  private async apply(): Promise<void> {
    const chosen = chosenDecisions(this.decisions, this.choices);
    if (this.running || chosen.length === 0) return;
    this.running = true;
    this.refresh();
    let outcome: DecisionOutcome | "busy";
    try {
      outcome = await this.host.apply(chosen);
    } catch (e) {
      outcome = { applied: 0, stale: 0, outdated: 0, failed: [{ path: "", message: describeError(e) }] };
    }
    this.running = false;
    if (outcome === "busy") {
      new Notice(t("decide.busy"));
      this.refresh();
      return;
    }
    const failed = outcome.failed.map((f) => (f.path === "" ? f.message : `${f.path}: ${f.message}`)).join("; ");
    const parts = [t("decide.done", outcome.applied), ...(outcome.stale > 0 ? [t("decide.stale", outcome.stale)] : []), ...(outcome.outdated > 0 ? [t("decide.outdated", outcome.outdated)] : []), ...(failed !== "" ? [t("decide.failed", failed)] : [])];
    new Notice(parts.join(" "), failed !== "" || outcome.outdated > 0 ? 10000 : undefined);
    this.close();
  }
}
