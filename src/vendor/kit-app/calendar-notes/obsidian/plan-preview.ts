// vendored from obsidian-kit@0.161.4, src/apps/calendar-notes/obsidian/plan-preview.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { App } from "obsidian";
import { previewFieldDiff, type FieldDiffOptions, type FieldDiffOutcome, type FieldDiffResult } from "../../../kit-obsidian/field-diff-modal";
import { setPrivateText } from "../../../kit-obsidian/snapshot-private";
import type { CommandPlan } from "../core/commands/types";
import type { ExecuteResult } from "../core/sync/execute";
import { t } from "../strings";
import { trPlan } from "./command-i18n";
import { describeError } from "./error-i18n";
import { describeExecuteError } from "./execute-i18n";
import { fieldLabel } from "./field-labels";

/** Diff-Zeilen fuers Anzeigen — Feldname uebersetzt (dieselbe `fieldLabel()` wie im
 *  Formular, s. `command-modal.ts`, damit `allDay` z. B. auch hier „Ganztägig"/„All day"
 *  zeigt statt des rohen Schema-Schluessels), `—` statt `undefined` fuer fehlende
 *  Vorher/Nachher-Werte. Pure, damit sie ohne Modal/DOM getestet werden kann. */
export function diffRows(plan: CommandPlan): { field: string; before: string; after: string }[] {
  return plan.diff.map((d) => ({ field: fieldLabel(d.field), before: d.before ?? "—", after: d.after ?? "—" }));
}

/** Die Vorschau eines Einzel-Befehls fuer `previewFieldDiff`: Texte, Zeilen und die Uebersetzung des Ausfuehrungs-Ergebnisses.
 *  `hint` ist der schon formatierte Einladungs-Hinweis (der Aufrufer kennt die Transport-Route). `canRetry`: nach einem Konflikt
 *  gibt es „Mit frischem Stand erneut" nur, wenn der Aufrufer die Kette neu aufziehen kann (es gibt eine Notiz). */
export function planPreviewOptions(plan: CommandPlan, opts: { execute: () => Promise<ExecuteResult>; canRetry: boolean; hint?: string }): FieldDiffOptions {
  const failed = (message: string): FieldDiffOutcome => ({ kind: "failed", message: t("notice.unexpected", t("op.command"), message) });
  return {
    title: t("plan.heading"),
    summary: trPlan(plan),
    ...(opts.hint ? { hint: opts.hint } : {}),
    rows: diffRows(plan),
    texts: {
      field: t("plan.col.field"),
      before: t("plan.col.before"),
      after: t("plan.col.after"),
      confirm: t("plan.execute"),
      cancel: t("plan.cancel"),
      ...(opts.canRetry ? { retry: t("plan.retry") } : {}),
    },
    run: async (): Promise<FieldDiffOutcome> => {
      let result: ExecuteResult;
      try {
        result = await opts.execute();
      } catch (e) {
        return failed(describeError(e));
      }
      if (result.ok) return { kind: "done" };
      if (result.conflict) return { kind: "conflict", message: t("plan.conflict") };
      // Die Platzhalter-Sperre ist ein bekannter Fall, kein unerwarteter Fehler: die Meldung steht für sich.
      if (result.error === "placeholder-unresolved") return { kind: "failed", message: describeExecuteError(result.error) };
      return failed(describeExecuteError(result.error));
    },
  };
}

const PREVIEW_CLS = "calendar-notes-plan";

/** Zeigt die Vorschau (Kit `previewFieldDiff`) und darin den Klartext zu den Platzhaltern einer pseudonymisierenden Sammlung. Im Licht-DOM bleibt der Platzhalter
 *  (Obsidians Fenster-Abzug kopiert es), der Klartext steht nur im Shadow Root (`setPrivateText`). Löst `reveal` nichts auf (Plugin fehlt, gesperrt), bleibt der Platzhalter stehen.
 *  Der Kit-Dialog füllt seine Zellen synchron beim Öffnen, darum genügt der Durchgang direkt danach. */
export function openPlanPreview(app: App, options: FieldDiffOptions, reveal: (text: string) => string): Promise<FieldDiffResult> {
  const done = previewFieldDiff(app, { ...options, cls: PREVIEW_CLS });
  const modals = activeDocument.querySelectorAll<HTMLElement>(`.${PREVIEW_CLS}`);
  modals[modals.length - 1]?.querySelectorAll<HTMLElement>(".modal-content > p:not([class]), .okit-diff-table tbody td").forEach((cell) => {
    const light = cell.textContent ?? "";
    const shown = reveal(light);
    if (shown === light) return;
    cell.empty();
    setPrivateText(cell.createSpan(), shown, light);
  });
  return done;
}
