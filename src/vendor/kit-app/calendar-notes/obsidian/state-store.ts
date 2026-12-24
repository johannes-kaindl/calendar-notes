// vendored from obsidian-kit@0.164.4, src/apps/calendar-notes/obsidian/state-store.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { emptyState, parseState, type CollectionState } from "../core/state/collection-state";
import type { StateStore } from "../core/sync/types";
import { readTextOrPrev, removeWithPrev, replaceTextSafely, type ReplaceFileAdapter } from "../../../kit-obsidian/replace-file-safely";

export type { StateStore };

/** Die Adapter-Aufrufe des Zustandsspeichers (Teilmenge von `vault.adapter`), damit Tests eine schlanke Attrappe uebergeben koennen. */
export type MinimalDataAdapter = ReplaceFileAdapter;

function encode(source: string): string {
  return source.replace(/\//g, "__");
}

/** StateStore ueber den Vault-Adapter — eine Datei je Collection unter `${pluginDir}/state/${source mit / -> __}.json`.
 *  Schreiben, Lesen und Loeschen laufen ueber den Kit-Weg `replace-file-safely` (`.tmp`, Zuruecklesen, `.prev`): ein Abbruch mitten im Schreiben
 *  laesst den alten Stand lesbar. `load` ist tolerant (fehlende/kaputte Datei -> `emptyState(source)`, `parseState` filtert Muell; Lesefehler -> Wurf). */
export function adapterStateStore(adapter: MinimalDataAdapter, pluginDir: string): StateStore {
  const pathFor = (source: string) => `${pluginDir}/state/${encode(source)}.json`;

  return {
    async load(source: string): Promise<CollectionState> {
      // Ein Lesefehler wird geworfen: er heisst nicht „keine Datei“, und ein leerer Stand wuerde beim naechsten Speichern den echten ueberschreiben.
      const raw = await readTextOrPrev(adapter, pathFor(source));
      if (raw === null) return emptyState(source);
      try {
        return parseState(JSON.parse(raw) as unknown, source);
      } catch {
        return emptyState(source);
      }
    },
    async save(state: CollectionState): Promise<void> {
      const result = await replaceTextSafely(adapter, pathFor(state.source), JSON.stringify(state));
      if (!result.ok) throw new Error(result.message);
    },
    async remove(source: string): Promise<void> {
      await removeWithPrev(adapter, pathFor(source));
    },
  };
}

/** In-Memory-Fallback fuer Tests. */
export class MemoryStateStore implements StateStore {
  private readonly states = new Map<string, CollectionState>();

  async load(source: string): Promise<CollectionState> {
    return this.states.get(source) ?? emptyState(source);
  }

  async save(state: CollectionState): Promise<void> {
    this.states.set(state.source, state);
  }

  async remove(source: string): Promise<void> {
    this.states.delete(source);
  }
}
