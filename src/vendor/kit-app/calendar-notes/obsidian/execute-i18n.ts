// vendored from obsidian-kit@0.127.1, src/apps/calendar-notes/obsidian/execute-i18n.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { ExecuteErrorCode } from "../core/sync/execute";
import { t } from "../strings";

/** Uebersetzt die neutralen `ExecuteErrorCode`s aus `core/sync/execute.ts` (core bleibt
 *  i18n-frei) — einziger Ort, an dem `execute.error.<code>` gelesen wird. */
export function describeExecuteError(code: ExecuteErrorCode): string {
  return t(`execute.error.${code}`);
}
