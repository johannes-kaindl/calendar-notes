// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/obsidian/preview-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { App } from "obsidian";
import { askChoice } from "../../../kit-obsidian/choice-modal";
import { renderPlanCard, type PlanCardGroup, type PlanCardModel } from "../../../kit-obsidian/plan-card";
import type { NotePlan } from "../core/mirror/plan";
import type { CollectionRunResult, RunResult } from "../core/sync/types";
import { t } from "../strings";

export interface PerCollectionSummary {
  id: string;
  counts: CollectionRunResult["counts"];
  error?: string;
  skippedReason?: string;
}

export interface PlanSummary {
  path: string;
  detail?: string;
}

export interface RunSummary {
  perCollection: PerCollectionSummary[];
  byOp: Record<NotePlan["op"], PlanSummary[]>;
  total: number;
}

/** set/unset-Keys + „Body" bei update, der Löschmodus bei delete — sonst keine Details
 *  (create/archive/skip zaehlen im Modal nur, s. summarizeRun-Aufrufer). */
function detailOf(p: NotePlan): string | undefined {
  if (p.op === "update") {
    const bits: string[] = [];
    if (Object.keys(p.set).length > 0) bits.push(`set: ${Object.keys(p.set).join(", ")}`);
    if (p.unset.length > 0) bits.push(`unset: ${p.unset.join(", ")}`);
    if (p.body !== undefined) bits.push("Body");
    return bits.length > 0 ? bits.join("; ") : undefined;
  }
  if (p.op === "delete") return p.mode;
  return undefined;
}

/** Pure Gruppierung eines Sync-Laufs für die Vorschau — kein Obsidian-/DOM-Zugriff. */
export function summarizeRun(r: RunResult): RunSummary {
  const perCollection: PerCollectionSummary[] = r.collections.map((c) => ({
    id: c.collectionId,
    counts: c.counts,
    ...(c.error !== undefined ? { error: c.error } : {}),
    ...(c.skippedReason !== undefined ? { skippedReason: c.skippedReason } : {}),
  }));

  const byOp: Record<NotePlan["op"], PlanSummary[]> = { create: [], update: [], skip: [], archive: [], delete: [] };
  let total = 0;
  for (const c of r.collections) {
    for (const p of c.plans) {
      total++;
      const detail = detailOf(p);
      byOp[p.op].push({ path: p.path, ...(detail !== undefined ? { detail } : {}) });
    }
  }
  return { perCollection, byOp, total };
}

const OPS: NotePlan["op"][] = ["create", "update", "archive", "delete"];

/** So viele Notizen mit Hand-Edit-Schluesseln zeigt die Vorschau einzeln, der Rest steht als Zaehler. */
const HAND_EDITED_ROWS = 20;

/** Das Modell der Plan-Karte (Kit `renderPlanCard`): Zaehler und Fehler je Sammlung im Kopf, je Operation eine Gruppe mit den Notizen,
 *  Hand-Edits als eigene, offene Gruppe, und davon getrennt, was beim Pseudonymisieren im Klartext stehen bleibt. */
export function previewCardModel(result: RunResult, summary: RunSummary, nameOf: (collectionId: string) => string): PlanCardModel {
  const reasons: string[] = [];
  const notes: string[] = [];
  for (const c of summary.perCollection) {
    const label = nameOf(c.id);
    if (c.error !== undefined) reasons.push(t("preview.perCollection.error", label, c.error));
    else if (c.skippedReason !== undefined) notes.push(t("preview.perCollection.skipped", label, c.skippedReason));
    else notes.push(t("preview.perCollection.counts", label, c.counts.created, c.counts.updated, c.counts.archived, c.counts.deleted, c.counts.skipped, c.counts.errors));
    if (c.counts.filtered) notes.push(t("preview.perCollection.filtered", label, c.counts.filtered));
    if (c.counts.waiting) notes.push(t("preview.perCollection.waiting", label, c.counts.waiting));
  }

  const groups: PlanCardGroup[] = [];
  for (const op of OPS) {
    const list = summary.byOp[op];
    if (list.length === 0) continue;
    groups.push({ id: op, label: t(`preview.byOp.${op}`, list.length), rows: list.map((p, i) => ({ key: `${op}:${i}`, label: p.path, note: p.detail ?? null })) });
  }

  const handGroup = (id: "hand" | "plain", key: "preview.handPlain" | "preview.handEdited", places: { path: string; keys: string[] }[]): void => {
    if (places.length === 0) return;
    groups.push({
      id: id === "hand" ? "hand-edited" : "hand-plain",
      label: t(key, places.length, places.reduce((n, p) => n + p.keys.length, 0)),
      open: true,
      separate: true,
      hint: t(`${key}.hint`),
      rows: places.slice(0, HAND_EDITED_ROWS).map((r, i) => ({ key: `${id}:${i}`, label: t("preview.handEdited.item", r.path, r.keys.join(", ")) })),
      ...(places.length > HAND_EDITED_ROWS ? { more: t("preview.handEdited.more", places.length - HAND_EDITED_ROWS) } : {}),
    });
  };
  handGroup("plain", "preview.handPlain", result.collections.flatMap((c) => c.handPlain ?? []));
  handGroup("hand", "preview.handEdited", result.collections.flatMap((c) => c.handEdited));

  return {
    heading: t("preview.heading", summary.total),
    reasons,
    notes,
    unchanged: { count: summary.byOp.skip.length, text: (n) => t("preview.byOp.skip", n) },
    groups,
  };
}

/** Vorschau eines Trockenlaufs (Kit `askChoice` mit Plan-Karte): „Jetzt ausführen" ruft `onExecute`; „Schließen", Esc und Klick daneben tun nichts. */
export function openPreview(
  app: App,
  result: RunResult,
  onExecute: () => void,
  /** Anzeigename je Sammlung — ohne Resolver erscheint die interne ID (col-…), und die sagt
   *  dem Nutzer nichts (gemessen 2026-08-23 an preview.png). */
  nameOf: (collectionId: string) => string = (id) => id,
): void {
  const model = previewCardModel(result, summarizeRun(result), nameOf);
  void askChoice(app, {
    title: t("preview.title"),
    render: (el) => { renderPlanCard(el, model, { moreText: (n) => t("preview.handEdited.more", n) }); },
    cancelLabel: t("preview.close"),
    options: [{ value: "execute", label: t("preview.execute"), cta: true }],
  }).then((choice) => { if (choice === "execute") onExecute(); });
}
