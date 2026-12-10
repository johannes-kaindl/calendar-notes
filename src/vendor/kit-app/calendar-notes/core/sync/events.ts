// vendored from obsidian-kit@0.145.0, src/apps/calendar-notes/core/sync/events.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Emitter kommt aus code-kit `typed-emitter` (Kopierfamilie mit mailstone), hier bleiben nur die Payload-Typen. Ein
// werfender Listener stoppt weder die anderen noch den Aufrufer (SyncService, executeCommandPlan) — ein Fremdplugin-Callback
// (`api.on(...)`) soll den eigenen Sync-/Kommando-Lauf nicht kippen koennen.
import type { NotePlan } from "../mirror/plan";
import type { RunInfo } from "../state/collection-state";
import type { Emitter } from "../../../../code-kit/typed-emitter";

export { createEmitter, type Emitter, type Unsubscribe } from "../../../../code-kit/typed-emitter";

/** Events, die `SyncService`/`executeCommandPlan` ueber `SyncDeps.events` feuern (Task 7,
 *  Spec §5b) — `synced` nach jedem Collection-Ergebnis (Trockenlauf inklusive), `changed`
 *  je tatsaechlich ausgefuehrtem `NotePlan` (Sync-Lauf UND Kommando-Resync). */
export interface SyncEvents extends Record<string, unknown> {
  synced: { collectionId: string; counts: RunInfo["counts"] };
  changed: { path: string; op: NotePlan["op"]; uid: string };
}

export type SyncEmitter = Emitter<SyncEvents>;
