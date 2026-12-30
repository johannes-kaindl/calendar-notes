// vendored from obsidian-kit@0.173.0, src/obsidian/plan-card.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Plan-Karte: die Info-/Ergebnis-Karte (UI-STANDARD §8) für einen Plan VOR dem Schreiben, mit einem nativen `<details>` je Gruppe, einem Zähler „unverändert“
 *  und einer optionalen Auswahl, welche Einträge überschrieben werden dürfen. Die Karte entscheidet nichts: Gruppen, Zeilen und Texte kommen fertig vom
 *  Aufrufer. Herkunft: docs-mirror `obsidian/plan-view.ts` (`renderPlan`), 2026-12-05 gehoben; zweiter Verbraucher ist die Import-Vorschau von mailstone.
 *
 *  `PLAN_CARD_CSS` gehört wortgleich in die `styles.css` des Konsumenten.
 *
 *  Zugänglichkeit: `<details>`/`<summary>` sind nativ per Tastatur bedienbar, jedes Kästchen trägt ein `aria-label` mit dem Zeilentext, und wer die Karte neu
 *  zeichnet, hält mit `keepPlanCardFocus` den Fokus auf demselben Bedienelement. */

/** Stabiler Schlüssel jedes Bedienelements der Karte. */
export const PLAN_CARD_FOCUS_ATTR = "data-okit-plan-focus";
/** Gruppe eines Bedienelements: Rückfall des Fokus, wenn das Element nach dem Neuzeichnen fehlt. */
export const PLAN_CARD_GROUP_ATTR = "data-okit-plan-group";
/** Mehr Zeilen zeigt eine Gruppe nicht, sobald der Aufrufer `moreText` gibt: eine Gruppe mit tausenden Einträgen friert die Oberfläche sonst ein. */
export const PLAN_CARD_ROW_LIMIT = 500;

const FOCUSABLE = "okit-plan-focusable";

export interface PlanCardRow {
  /** Stabiler Schlüssel; die Auswahl zum Überschreiben hängt daran. */
  key: string;
  /** Sichtbarer Text, meist der Zielpfad. */
  label: string;
  /** Begründung oder Hinweis unter der Zeile. */
  note?: string | null;
  /** Ein Knopf an der Zeile, etwa „Unterschied ansehen“; `ariaLabel` nennt die Zeile für Screenreader. */
  action?: { label: string; ariaLabel?: string; run: () => void };
  /** Nur diese Zeilen bekommen ein Kästchen (wenn die Karte eine Auswahl hat), und nur ihre Gruppe die Knöpfe „alle“ und „keine“. */
  overwritable?: boolean;
}

export interface PlanCardGroup {
  /** Stabiler Schlüssel der Gruppe (Auf-/Zu-Zustand, Fokus-Rückfall). */
  id: string;
  /** Zusammenfassung der Gruppe, mit Zahl, z. B. „2 new files“. */
  label: string;
  /** Anfangszustand; was der Mensch klappt, hält `openState`. */
  open?: boolean;
  /** Abgesetzt gezeigt (gestrichelte Linie): etwas, das der Lauf nicht anfasst. */
  separate?: boolean;
  hint?: string | null;
  /** Ein Knopf für die ganze Gruppe, über den Zeilen, etwa „Alle freigeben“; `ariaLabel` nennt die Gruppe für Screenreader. */
  action?: { label: string; ariaLabel?: string; run: () => void };
  rows: readonly PlanCardRow[];
  /** „… und N weitere“, wenn der Aufrufer selbst gekappt hat; dann kappt die Karte nicht mehr. */
  more?: string | null;
}

export interface PlanCardModel {
  heading: string;
  /** Gründe, warum bestätigt werden muss (normale Textfarbe). */
  reasons?: readonly string[];
  /** Nebenangaben (gedämpft). */
  notes?: readonly string[];
  /** Einträge, die der Lauf nicht anfasst; gezeigt nach den `notes`, nur bei `count > 0`. */
  unchanged?: { count: number; text: (count: number) => string };
  groups: readonly PlanCardGroup[];
}

/** Was der Mensch zum Überschreiben angekreuzt hat. `all` gilt für jede überschreibbare Zeile des Plans, auch für gekappte; die Kästchen sind dann gesetzt und gesperrt. */
export interface PlanCardSelection {
  all: boolean;
  keys: Set<string>;
}

export interface PlanCardOverwrite {
  /** Wird an Ort und Stelle geändert; der Aufrufer liest sie beim Ausführen. */
  selection: PlanCardSelection;
  allLabel: string;
  noneLabel: string;
  /** `aria-label` eines Kästchens aus dem Zeilentext. */
  boxLabel: (rowLabel: string) => string;
}

export interface PlanCardOptions {
  /** Fehlt sie, gibt es weder Kästchen noch Knöpfe (reine Vorschau). */
  overwrite?: PlanCardOverwrite;
  /** Auf-/Zu-Zustand je Gruppen-`id`, über Neuzeichnen hinweg. */
  openState?: Map<string, boolean>;
  /** Text für die Zeilen, die die Karte ab `PLAN_CARD_ROW_LIMIT` weglässt; ohne ihn wird nichts gekappt. */
  moreText?: (rest: number) => string;
  /** Zusätzliche Klasse des Aufrufers an der Karte. */
  cls?: string;
}

interface Box { key: string; input: HTMLInputElement }
interface Build { options: PlanCardOptions; boxes: Box[]; sync: () => void }

/** Zeichnet die Karte unter `parent` und gibt ihr Wurzelelement zurück. */
export function renderPlanCard(parent: HTMLElement, model: PlanCardModel, options: PlanCardOptions = {}): HTMLElement {
  const card = parent.createDiv({ cls: options.cls === undefined ? "okit-plan" : `okit-plan ${options.cls}` });
  card.createEl("h3", { cls: "okit-plan-heading", text: model.heading });
  for (const reason of model.reasons ?? []) card.createDiv({ cls: "okit-plan-reason", text: reason });
  for (const note of model.notes ?? []) card.createDiv({ cls: "okit-plan-note", text: note });
  if (model.unchanged !== undefined && model.unchanged.count > 0) card.createDiv({ cls: "okit-plan-note", text: model.unchanged.text(model.unchanged.count) });

  const boxes: Box[] = [];
  const sync = (): void => {
    const sel = options.overwrite?.selection;
    if (sel === undefined) return;
    for (const b of boxes) {
      b.input.checked = sel.all || sel.keys.has(b.key);
      b.input.disabled = sel.all;
    }
  };
  for (const group of model.groups) renderGroup(card, group, { options, boxes, sync });
  sync();
  return card;
}

function renderGroup(card: HTMLElement, group: PlanCardGroup, build: Build): void {
  const { options, sync } = build;
  const open = options.openState?.get(group.id) ?? group.open ?? false;
  const details = card.createEl("details", {
    cls: group.separate === true ? "okit-plan-group is-separate" : "okit-plan-group",
    attr: open ? { open: "" } : {},
  });
  // Was der Mensch auf- oder zuklappt, bleibt beim nächsten Zeichnen so.
  details.addEventListener("toggle", () => { options.openState?.set(group.id, details.open); });
  details.createEl("summary", { cls: `okit-plan-summary ${FOCUSABLE}`, text: group.label, attr: focusAttr(`summary:${group.id}`, group.id) });
  if (group.hint !== undefined && group.hint !== null) details.createDiv({ cls: "okit-plan-hint", text: group.hint });

  const action = group.action;
  if (action !== undefined) {
    const attr: Record<string, string> = { type: "button", ...focusAttr(`groupaction:${group.id}`, group.id) };
    if (action.ariaLabel !== undefined) attr["aria-label"] = action.ariaLabel;
    details.createDiv({ cls: "okit-plan-bar" }).createEl("button", { cls: FOCUSABLE, text: action.label, attr }).addEventListener("click", () => { action.run(); });
  }

  const overwrite = options.overwrite;
  if (overwrite !== undefined && group.rows.some((r) => r.overwritable === true)) {
    const bar = details.createDiv({ cls: "okit-plan-bar" });
    bar.createEl("button", { cls: FOCUSABLE, text: overwrite.allLabel, attr: { type: "button", ...focusAttr(`all:${group.id}`, group.id) } }).addEventListener("click", () => {
      overwrite.selection.all = true;
      sync();
    });
    bar.createEl("button", { cls: FOCUSABLE, text: overwrite.noneLabel, attr: { type: "button", ...focusAttr(`none:${group.id}`, group.id) } }).addEventListener("click", () => {
      overwrite.selection.all = false;
      overwrite.selection.keys.clear();
      sync();
    });
  }

  const ownMore = group.more ?? null;
  const moreText = options.moreText;
  const rest = ownMore === null && moreText !== undefined ? Math.max(0, group.rows.length - PLAN_CARD_ROW_LIMIT) : 0;
  const list = details.createDiv({ cls: "okit-plan-rows" });
  for (const row of rest > 0 ? group.rows.slice(0, PLAN_CARD_ROW_LIMIT) : group.rows) renderRow(list, row, group.id, build);
  const more = rest > 0 && moreText !== undefined ? moreText(rest) : ownMore;
  if (more !== null) details.createDiv({ cls: "okit-plan-more", text: more });
}

function renderRow(list: HTMLElement, row: PlanCardRow, groupId: string, build: Build): void {
  const el = list.createDiv({ cls: "okit-plan-row" });
  const overwrite = build.options.overwrite;
  if (overwrite !== undefined && row.overwritable === true) {
    const input = el.createEl("input", { cls: `okit-plan-check ${FOCUSABLE}`, attr: { type: "checkbox", "aria-label": overwrite.boxLabel(row.label), ...focusAttr(`overwrite:${row.key}`, groupId) } });
    input.addEventListener("change", () => {
      if (overwrite.selection.all) return;
      if (input.checked) overwrite.selection.keys.add(row.key);
      else overwrite.selection.keys.delete(row.key);
    });
    build.boxes.push({ key: row.key, input });
  }
  el.createSpan({ cls: "okit-plan-label", text: row.label });
  if (row.note !== undefined && row.note !== null) el.createDiv({ cls: "okit-plan-row-note", text: row.note });
  const action = row.action;
  if (action === undefined) return;
  const attr: Record<string, string> = { type: "button", ...focusAttr(`action:${row.key}`, groupId) };
  if (action.ariaLabel !== undefined) attr["aria-label"] = action.ariaLabel;
  el.createDiv({ cls: "okit-plan-bar" }).createEl("button", { cls: FOCUSABLE, text: action.label, attr }).addEventListener("click", () => { action.run(); });
}

function focusAttr(key: string, groupId: string): Record<string, string> {
  return { [PLAN_CARD_FOCUS_ATTR]: key, [PLAN_CARD_GROUP_ATTR]: groupId };
}

/** Zeichnet mit `redraw` neu, was in `container` steht, und gibt den Fokus zurück: lag er auf einem Bedienelement einer Karte darin, bekommt ihn dasselbe
 *  Element der neuen Karte, fehlt es (der Eintrag ist aus dem Plan), die Überschrift derselben Gruppe. Lag er woanders, bleibt er unberührt. */
export function keepPlanCardFocus(container: HTMLElement, redraw: () => void): void {
  const held = focusedIn(container);
  redraw();
  if (held === null) return;
  const next = Array.from(container.querySelectorAll<HTMLElement>(`.${FOCUSABLE}`));
  const target = next.find((el) => el.getAttribute(PLAN_CARD_FOCUS_ATTR) === held.key)
    ?? (held.group === null ? undefined : next.find((el) => el.getAttribute(PLAN_CARD_FOCUS_ATTR) === `summary:${held.group}`));
  target?.focus({ preventScroll: true });
}

function focusedIn(container: HTMLElement): { key: string; group: string | null } | null {
  const active = (container.ownerDocument as Document | undefined)?.activeElement ?? null;
  if (active === null) return null;
  const hit = Array.from(container.querySelectorAll(`.${FOCUSABLE}`)).find((el) => el === active);
  const key = hit?.getAttribute(PLAN_CARD_FOCUS_ATTR);
  return key === undefined || key === null ? null : { key, group: hit?.getAttribute(PLAN_CARD_GROUP_ATTR) ?? null };
}

/** Eine Auswahl überlebt das Neuzeichnen nur für Zeilen, die der aktuelle Plan noch als überschreibbar zeigt; `all` bleibt. Ändert `selection` an Ort und Stelle. */
export function prunePlanCardSelection(selection: PlanCardSelection, groups: readonly PlanCardGroup[]): void {
  const live = new Set(groups.flatMap((g) => g.rows.filter((r) => r.overwritable === true).map((r) => r.key)));
  for (const key of [...selection.keys]) if (!live.has(key)) selection.keys.delete(key);
}

/** Styles des Bausteins; nur Theme-Variablen, Konsumenten kopieren die Konstante wortgleich in ihre `styles.css`. */
export const PLAN_CARD_CSS = `
.okit-plan {
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  padding: var(--size-4-3);
  margin-bottom: var(--size-4-3);
}
.okit-plan-heading { margin: 0 0 var(--size-4-2); font-size: var(--font-ui-medium); }
.okit-plan-reason { color: var(--text-normal); font-size: var(--font-ui-small); margin-bottom: var(--size-4-1); }
.okit-plan-note { color: var(--text-muted); font-size: var(--font-ui-small); margin-bottom: var(--size-4-1); }
/* Gruppen: natives details */
.okit-plan-group { border-top: 1px solid var(--background-modifier-border); padding: var(--size-4-1) 0; }
.okit-plan-group:first-of-type { margin-top: var(--size-4-2); }
.okit-plan-group.is-separate { margin-top: var(--size-4-3); border-top-style: dashed; }
.okit-plan-summary { cursor: pointer; padding: var(--size-4-1) 0; font-size: var(--font-ui-small); }
.okit-plan-hint { color: var(--text-muted); font-size: var(--font-ui-smaller); margin: var(--size-4-1) 0; }
.okit-plan-bar { display: flex; gap: var(--size-4-2); margin: var(--size-4-1) 0; }
.okit-plan-rows { display: flex; flex-direction: column; gap: var(--size-4-1); }
.okit-plan-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--size-4-1) var(--size-4-2);
  font-size: var(--font-ui-smaller);
}
.okit-plan-row .okit-plan-check { margin: 0; }
.okit-plan-label { overflow-wrap: anywhere; }
.okit-plan-row-note { flex: 1 1 100%; min-width: 0; color: var(--text-muted); }
/* Steht die Notiz unter einem Kästchen, beginnt sie unter dem Text statt unter dem Kästchen. */
.okit-plan-check ~ .okit-plan-row-note { margin-left: calc(var(--checkbox-size) + var(--size-4-2)); }
.okit-plan-more { color: var(--text-faint); font-size: var(--font-ui-smaller); margin-top: var(--size-4-1); }
`;
