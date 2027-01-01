// vendored from obsidian-kit@0.178.0, src/pure/quiet-fields.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// quiet-fields.ts — `quiet-marks` für eine App, deren Kern kein obsidian importiert und deren Notizen aus eigenen Kopffeldern und einer verwalteten Zone bestehen. Kein obsidian-Import.
//
// `quietHead` braucht den YAML-Leser, der die Notiz später liest (Obsidians `parseYaml`). Ein Kern ohne obsidian-Import bekommt ihn einmal beim Laden (`useYamlReader`), statt ihn durch jede Funktion zu reichen.
// Einen einfacheren Leser gibt es hier mit Absicht nicht: er übersähe Schreibweisen, die Obsidian kennt. Wer im Kern obsidian importiert, ruft `quietHead(note, foreign, parseYaml)` direkt.
//
// Vorgelebt in mailstone (Notizen aus Mails, Welle 50).
import { parseFrontmatter } from "./frontmatter";
import { quietMarkdown } from "./quiet-code";
import { quietHead, quietMarks, unquietMarks, type ParseYaml } from "./quiet-marks";
import { neutralizeMarkers, splitZone, upsertZone, type SplitZoneOptions, type ZoneMarkers } from "../code-kit/marker-zone";
import { sha256HexUtf8 } from "../code-kit/sha256";

let reader: ParseYaml | null = null;

/** Einmal beim Laden des Plugins, vor dem ersten Schreiben: Obsidians `parseYaml`. */
export function useYamlReader(parse: ParseYaml | null): void { reader = parse; }

/** Die Felder aus `foreign` so geschrieben, dass ihr Text Text bleibt (`quietHead`). Wirft ohne Leser: sonst fehlte der Schutz, ohne dass es jemand merkt. */
export function quietFields(note: string, foreign: readonly string[]): string {
  if (reader === null) throw new Error("quiet-fields: no YAML reader set, call useYamlReader(parseYaml) first");
  return quietHead(note, foreign, reader);
}

/** Eine vorhandene Notiz so schreiben wie eine neue: geändert werden nur die Kopffelder `keys` und die Zone zwischen den Marken. Alles andere bleibt Byte für Byte, auch was jemand in der Zone selbst
 *  geschrieben hat: dort kommt höchstens das unsichtbare Zeichen hinzu, neu aufgebaut wird nichts. Das Ergebnis hängt nur am Text, zwei Geräte kommen also zum selben, und ein zweiter Durchgang ändert nichts. */
export function quietManagedNote(note: string, keys: readonly string[], markers: ZoneMarkers, opts: SplitZoneOptions = {}): string {
  const headed = quietFields(note, keys);
  const { body } = parseFrontmatter(headed);
  const z = splitZone(body, markers, opts);
  if (z.kind !== "zone") return headed;
  const from = headed.length - body.length + z.before.length, to = headed.length - z.after.length;
  return headed.slice(0, from) + quietMarks(headed.slice(from, to)) + headed.slice(to);
}

/** Fremder Text für die Zone zwischen den Marken: Abfragen, Codeblöcke und Marken darin bleiben Text (`quietMarkdown`), eine Zonen-Marke im Text ist ersetzt. Für einen Block, der frisch geschrieben wird.
 *  Die Marken-Zeile wird mitgelesen: ohne sie sähe ein Block, der mit `---` beginnt, wie Frontmatter aus. Die Marken selbst dürfen nichts tragen, was `quietMarkdown` ändert (ein Kommentar `%% … %%` ist richtig). */
export function quietZoneBlock(block: string, markers: ZoneMarkers): string {
  const lead = `${markers.begin}\n`;
  return quietMarkdown(lead + neutralizeMarkers(block, markers)).slice(lead.length);
}

/** Die Zone eines vorhandenen Texts, wie `quietZoneBlock` sie heute schriebe; davor und dahinter bleibt alles Byte für Byte. Eine beschädigte Zone bleibt, wie sie ist: das meldet, wer sie schreiben will.
 *  `quietManagedNote` rührt dagegen nur Marken an: für Zonen, deren Text die App schon selbst aufbereitet hat. `prepare`: was die App vor `quietZoneBlock` mit dem Text tut. */
export function quietZone(body: string, markers: ZoneMarkers, prepare: (block: string) => string = (block) => block): string {
  const z = splitZone(body, markers);
  if (z.kind !== "zone") return body;
  const block = quietZoneBlock(prepare(z.block), markers);
  if (block === z.block) return body;
  const result = upsertZone(body, markers, block);
  return result.ok ? result.body : body;
}

const hashOf = (block: string): string => sha256HexUtf8(block.replace(/\r\n/g, "\n").trim());

/** Vergleichswert für „hat jemand die Zone von Hand geändert?“. Zeilenenden zählen nicht: der Wert entsteht einmal aus dem frisch geschriebenen Block (LF) und einmal aus dem, was in der Notiz steht;
 *  sonst meldete jede CRLF-Notiz einen Konflikt, den niemand verursacht hat. Das Zeichen aus `quietMarks` zählt auch nicht: es kommt nachträglich in vorhandene Notizen, und das ist keine Handarbeit. */
export function zoneHash(block: string): string {
  return hashOf(unquietMarks(block));
}

/** Ob die Zone noch zu einem der gespeicherten Werte passt. Vor `quiet-marks` gespeicherte Werte zählten das Zeichen mit: brachte der fremde Text es schon mit, steht der alte Wert noch so da. */
export function matchesZoneHash(block: string, stored: readonly string[]): boolean {
  return stored.includes(zoneHash(block)) || stored.includes(hashOf(block));
}
