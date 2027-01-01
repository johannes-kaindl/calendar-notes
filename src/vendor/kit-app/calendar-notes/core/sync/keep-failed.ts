// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/sync/keep-failed.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { SyncSnapshot } from "../dav/sync";
import type { NotePlan } from "../mirror/plan";
import { HISTORY_MAX, type CollectionState } from "../state/collection-state";

/** `next` mit ctag und syncToken von `prev`. */
export function keepCollectionMark(next: CollectionState, prev: CollectionState): CollectionState {
  const { ctag, syncToken } = prev.snapshot;
  const snap = { ...next.snapshot };
  delete snap.ctag;
  delete snap.syncToken;
  return { ...next, snapshot: { ...snap, ...(ctag !== undefined ? { ctag } : {}), ...(syncToken !== undefined ? { syncToken } : {}) } };
}

/** Ein Eintrag, den frühere Läufe nicht bekamen (`before.open`), ist jetzt geliefert, aber nicht geschrieben (`paths`: er wartet, ist unlesbar, das Schreiben scheiterte): er bleibt offen. ctag und syncToken sind
 *  längst an ihm vorbei; vergäße ihn der Schnappschuss, fragte kein Lauf je wieder nach ihm. */
export function keepOpen(next: CollectionState, before: SyncSnapshot, paths: readonly string[]): CollectionState {
  const open = { ...next.snapshot.open };
  let kept = false;
  for (const hp of paths) {
    const was = before.open?.[hp];
    if (was === undefined || open[hp] !== undefined) continue;
    open[hp] = was;
    kept = true;
  }
  return kept ? { ...next, snapshot: { ...next.snapshot, open } } : next;
}

/** Die Objekte mit einem gescheiterten Plan bleiben auf dem Stand vor dem Lauf (etag, raw; die Eintraege der gescheiterten Notizen; ein neues Objekt ohne
 *  geschriebene Notiz verschwindet), damit der naechste Lauf sie erneut liefert. Gelungene Geschwister-Notizen behalten ihren neuen Eintrag, in den
 *  Papierkorb gelegte fallen heraus (sonst meldete der naechste Lauf „Notiz nicht auffindbar“). Zugeordnet wird ueber das Objekt (`origin`), nicht ueber den
 *  Pfad: eine verschobene Notiz steht im Zustand noch unter dem alten. */
export function keepFailed(
  next: CollectionState,
  prev: CollectionState,
  prevEtags: Record<string, string>,
  applied: { plans: NotePlan[]; origin: Map<NotePlan, string>; movedFrom?: Map<NotePlan, string> },
  failed: ReadonlySet<NotePlan>,
): CollectionState {
  const objects = { ...next.objects };
  const etags = { ...next.snapshot.etags };
  for (const hp of new Set([...failed].map((p) => applied.origin.get(p)))) {
    if (hp === undefined) continue;
    const before = prev.objects[hp];
    const current = next.objects[hp];
    const base = before ?? current;
    const notes = { ...(current ?? before)?.notes };
    for (const plan of applied.plans) {
      if (applied.origin.get(plan) !== hp) continue;
      const bad = failed.has(plan);
      if (!bad && !(plan.op === "delete" && plan.mode === "trash")) continue;
      // Ein gescheitertes Entfernen eines Vorkommens: sein Eintrag ist schon gestrichen und kommt aus dem alten Stand zurück.
      if (bad) for (const [rid, n] of Object.entries(before?.notes ?? {})) if (n.path === plan.path) notes[rid] = n;
      // Ein gescheitertes Umziehen eines Vorkommens: im alten Stand steht es unter der alten Kennung und vielleicht unter einem anderen Pfad.
      const was = bad ? applied.movedFrom?.get(plan) : undefined;
      const moved = was === undefined ? undefined : before?.notes[was];
      if (was !== undefined && moved) {
        delete notes[("recurrenceId" in plan ? plan.recurrenceId : undefined) ?? ""];
        notes[was] = moved;
        continue;
      }
      for (const [rid, n] of Object.entries(notes)) {
        if (n.path !== plan.path) continue;
        const old = before?.notes[rid];
        if (bad && old) notes[rid] = old;
        else delete notes[rid];
      }
    }
    // Gelungene Geschwister-Notizen tragen schon den neuen Stand: er steht hinten im Verlauf (vorn liest „Rückgängig“), sonst wüsste der nächste Lauf nicht, was der Server seither geändert hat.
    const newer = before && current && current.etag !== before.etag ? [{ etag: current.etag, raw: current.raw, at: next.lastRun?.at ?? "" }] : [];
    if (base && (before || Object.keys(notes).length > 0)) objects[hp] = { ...base, notes, history: [...base.history.slice(0, HISTORY_MAX - newer.length), ...newer] };
    else delete objects[hp];
    const etag = prevEtags[hp];
    if (etag !== undefined) etags[hp] = etag;
    else delete etags[hp];
    // Umgezogen (gleiche Kennung, neuer Pfad), und die Notiz steht noch auf dem alten Stand: dann kennt sie nur noch der alte Eintrag. Fehlte er, gehörte sie niemandem, und keine Löschung erreichte sie je.
    if (before === undefined) for (const [old, o] of Object.entries(prev.objects)) {
      if (o.uid !== current?.uid || next.objects[old] !== undefined) continue;
      objects[old] = o;
      etags[old] = prevEtags[old] ?? prev.snapshot.etags[old] ?? "*";
    }
  }
  return { ...next, objects, snapshot: { ...next.snapshot, etags } };
}
