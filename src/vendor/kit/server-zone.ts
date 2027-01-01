// vendored from obsidian-kit@0.178.0, src/pure/server-zone.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { ZoneMarkers } from "../code-kit/marker-zone";
import { neutralizeRemoteResources } from "../code-kit/safe-markdown";
import { quietZone, quietZoneBlock } from "./quiet-fields";

/** Die Zone einer Notiz, deren Text von einem Server kommt (Termin, Kontakt): Er bleibt Text (`quietZoneBlock`), und nichts darin laedt von selbst (`neutralizeRemoteResources`). Links und gewoehnliche
 *  Auszeichnung bleiben. Nur fuer die Notiz: Wer den Text mit dem Server vergleicht oder dorthin zurueckschickt, nimmt den Wortlaut, nicht die Zone. */
export function serverZoneBlock(block: string, markers: ZoneMarkers): string {
  // Diese Reihenfolge: umgekehrt koennte beim Entschaerfen eine Zonen-Marke neu entstehen.
  return quietZoneBlock(neutralizeRemoteResources(block), markers);
}

/** Die Zone eines vorhandenen Texts, wie `serverZoneBlock` sie heute schriebe; davor und dahinter bleibt alles Byte fuer Byte, eine beschaedigte Zone auch.
 *  Das unsichtbare Zeichen einer frueheren Fassung geht vorher heraus und wird neu gesetzt: Mit ihm laese `neutralizeRemoteResources` den Text anders als den vom Server, und der naechste Abgleich
 *  schriebe die Notiz noch einmal. Ein Zeichen, das der Server selbst schickt, fehlt dann bis zu seiner naechsten Aenderung. */
export function serverZone(body: string, markers: ZoneMarkers): string {
  return quietZone(body, markers, (block) => neutralizeRemoteResources(block.replaceAll("\u2060", "")));
}
