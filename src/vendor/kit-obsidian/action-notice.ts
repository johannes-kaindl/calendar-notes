// vendored from obsidian-kit@0.178.0, src/obsidian/action-notice.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** action-notice — ein Hinweis (`Notice`) mit Aktionsknöpfen, etwa „Rückgängig“ (Welle 47, D8).
 *
 *  Vertrag: `actionNotice(text, actions, opts?) → Notice`. Ein Klick auf einen Knopf schließt den Hinweis und läuft dann `run`. `duration` in Millisekunden, Standard 0: der Hinweis bleibt stehen. Obsidian schließt einen Hinweis auch beim Klick neben die Knöpfe. Die Knopftexte und der Text kommen übersetzt vom Plugin.
 *
 *  Klassen: `okit-notice` (dazu `opts.cls`) mit `okit-notice-actions`; {@link ACTION_NOTICE_CSS} gehört in die `styles.css`, sonst stehen die Knöpfe ohne Abstand nebeneinander.
 *
 *  Träger: diachronic `obsidian/exchange-io.ts:19` (bestes Exemplar, bleibt stehen), json-editor `obsidian/JsonFileView.ts:820` (Löschen rückgängig, 8000 ms). Benannter Unterschied: die Dauer, als Parameter. json-editor setzte Text und Knopf in eine Zeile, hier steht der Text über den Knöpfen wie bei diachronic. */
import { Notice } from "obsidian";

export interface NoticeAction {
  label: string;
  run: () => void | Promise<void>;
}

export interface ActionNoticeOptions {
  /** Millisekunden; Standard 0 = bleibt, bis er geschlossen wird. */
  duration?: number;
  /** Zusätzliche Klasse am Inhalt. */
  cls?: string;
}

export const ACTION_NOTICE_CSS = `
.okit-notice-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--size-4-2);
  margin-top: var(--size-4-2);
}
`;

export function actionNotice(text: string, actions: readonly NoticeAction[], opts: ActionNoticeOptions = {}): Notice {
  const frag = createFragment();
  const box = frag.createDiv({ cls: opts.cls ? `okit-notice ${opts.cls}` : "okit-notice" });
  box.createDiv({ text });
  const row = box.createDiv({ cls: "okit-notice-actions" });
  const notice = new Notice(frag, opts.duration ?? 0);
  for (const action of actions) {
    row.createEl("button", { text: action.label, attr: { type: "button" } }).addEventListener("click", () => {
      notice.hide();
      void action.run();
    });
  }
  return notice;
}
