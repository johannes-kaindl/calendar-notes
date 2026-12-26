// vendored from obsidian-kit@0.171.2, src/apps/calendar-notes/obsidian/vault-notes.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { TFile, getFrontMatterInfo, parseYaml, stringifyYaml, type App } from "obsidian";
import type { ExistingNote, NotePlan } from "../core/mirror/plan";
import type { NoteLookup } from "../core/mirror/apply";
import { serverKeys, type MappingProfile } from "../core/mirror/profile";
import type { PlanExecutor } from "../core/sync/types";
import { MARKERS, mergeBody } from "../core/mirror/body";
import { serverZone } from "../../../kit/server-zone";
import { joinVaultPath, vaultDirname } from "../../../kit/vault-path";
import { ensureVaultFolder } from "../../../kit-obsidian/vault-folder";
import { locateFrontmatter } from "../../../kit/frontmatter";
import { quietHead, quietValue, unquietValue } from "../../../kit/quiet-marks";
import { createExclusive } from "../../../kit-obsidian/path-reservation";

export type { PlanExecutor };

export interface NoteIndexEntry { path: string; uid: string; source: string; recurrenceId?: string }

/** Ohne das unsichtbare Zeichen: die Notiz wird ohne es gelesen, eine Kennung vom Server kann es selbst tragen. */
function indexKey(source: string, uid: string, recurrenceId?: string): string {
  return JSON.stringify([source, unquietValue(uid), unquietValue(recurrenceId ?? "")]);
}

/** Die Felder einer Notiz aus dem Cache, wie der Server sie kennt: das unsichtbare Zeichen, das `quietHead` in fremde Werte setzt, ist hier wieder draußen. Jeder Leser im Plugin geht hier durch, dann sieht kein Vergleich,
 *  keine Kennung und kein Rückweg zum Server etwas davon. */
export function noteFields(app: App, file: TFile): Record<string, unknown> | undefined {
  const fields = app.metadataCache.getFileCache(file)?.frontmatter;
  return fields && (unquietValue(fields) as Record<string, unknown>);
}

/** Pure Helfer: baut den Uid/Source/RecurrenceId → Pfad-Index aus einer Liste von
 *  (bereits aus dem Vault gelesenen) Datei-Frontmatter-Paaren. Dateien ohne uid/source
 *  im Profil-Feld werden übersprungen (gehören nicht zu diesem Profil). */
export function buildNoteIndex(
  files: { path: string; frontmatter?: Record<string, unknown> }[],
  profile: MappingProfile,
): Map<string, NoteIndexEntry> {
  const index = new Map<string, NoteIndexEntry>();
  for (const f of files) {
    const fm = f.frontmatter;
    if (!fm) continue;
    const uidVal = fm[profile.uidField];
    const sourceVal = fm[profile.sourceField];
    if (typeof uidVal !== "string" || uidVal.length === 0) continue;
    if (typeof sourceVal !== "string" || sourceVal.length === 0) continue;
    const ridVal = fm[profile.recurrenceIdField];
    const recurrenceId = typeof ridVal === "string" && ridVal.length > 0 ? ridVal : undefined;
    const entry: NoteIndexEntry = { path: f.path, uid: uidVal, source: sourceVal, ...(recurrenceId ? { recurrenceId } : {}) };
    index.set(indexKey(sourceVal, uidVal, recurrenceId), entry);
  }
  return index;
}

/** NoteLookup ueber den Vault: `NoteLookup` (M2a) ist synchron, `app.vault.cachedRead`
 *  ist es nicht — deshalb cached diese Klasse Koerper ueber `prime()`, das der Aufrufer
 *  (SyncService) vor `applyDelta` aufruft. `byPath` fuer einen nicht geprimten Pfad
 *  liefert bewusst `undefined` statt selbst nachzuladen — `applyDelta` meldet das dann
 *  als Fehler, das ist der gewuenschte Ausfall statt eines stillen Ueberspringens. */
export class VaultNoteLookup implements NoteLookup {
  private index: Map<string, NoteIndexEntry> | undefined;
  private copies = new Set<string>();
  private readonly primed = new Map<string, ExistingNote>();

  constructor(private readonly app: App, private readonly profile: MappingProfile) {}

  private ensureIndex(): Map<string, NoteIndexEntry> {
    if (!this.index) {
      const files = this.app.vault.getMarkdownFiles().map((f: TFile) => ({
        path: f.path,
        frontmatter: noteFields(this.app, f),
      }));
      this.index = buildNoteIndex(files, this.profile);
      // Kennungen, die mehr als eine Datei trägt.
      const seen = new Set<string>();
      for (const f of files) {
        for (const [key] of buildNoteIndex([f], this.profile)) {
          if (seen.has(key)) this.copies.add(key);
          seen.add(key);
        }
      }
    }
    return this.index;
  }

  /** Laedt Frontmatter+Koerper fuer alle Index-Treffer des Profils UND fuer die
   *  uebergebenen zusaetzlichen Pfade (State-Pfade, die evtl. nicht mehr im Index
   *  auftauchen — etwa nach einem manuellen Frontmatter-Edit). Ein Pfad ohne
   *  entsprechende Datei im Vault bleibt unprimed. */
  async prime(paths?: string[]): Promise<void> {
    const idx = this.ensureIndex();
    const targets = new Set<string>([...idx.values()].map((e) => e.path));
    for (const p of paths ?? []) targets.add(p);
    for (const path of targets) {
      const file = this.app.vault.getFileByPath(path);
      if (!file) continue;
      this.primed.set(path, asNote(this.app, file, path, await this.app.vault.cachedRead(file)));
    }
  }

  byUid(uid: string, source: string, recurrenceId?: string): ExistingNote | undefined {
    const entry = this.ensureIndex().get(indexKey(source, uid, recurrenceId));
    return entry ? this.primed.get(entry.path) : undefined;
  }

  hasCopies(uid: string, source: string, recurrenceId?: string): boolean {
    this.ensureIndex();
    return this.copies.has(indexKey(source, uid, recurrenceId));
  }

  byPath(path: string): ExistingNote | undefined {
    return this.primed.get(path);
  }

  /** Vaultweit, NICHT aus dem Profil-Index: eine Nicht-Profil-Notiz am selben Pfad
   *  muss als "belegt" gelten, sonst ueberschreibt die Kollisions-Suffixierung
   *  (`freePath` in core/mirror/apply.ts) eine fremde Notiz. */
  exists(path: string): boolean {
    // `getAbstractFileByPath`: Belegungsprobe, auch ein Ordner belegt den Namen (`getFileByPath` sähe ihn nicht).
    return this.app.vault.getAbstractFileByPath(path) != null;
  }

  hasBacklinks(path: string): boolean {
    const resolved = this.app.metadataCache.resolvedLinks as Record<string, Record<string, number>> | undefined;
    for (const targets of Object.values(resolved ?? {})) {
      if (Object.hasOwn(targets, path)) return true;
    }
    return false;
  }
}

/** Den Elternordner von `path` anlegen (Kit `ensureVaultFolder`: Eltern, Wettlauf, Datei im Weg) und den Pfad liefern, in den
 *  geschrieben wird: liegt der Ordner schon in anderer Schreibung auf der Platte, geht die Notiz dorthin — ein `vault.create` mit
 *  der angefragten Schreibung legte im Vault-Index einen zweiten Ordner an. Ein Fehler wird geworfen und zaehlt als Fehler
 *  dieses einen Plans (`service.ts`/`execute.ts`). */
async function targetPath(app: App, path: string): Promise<string> {
  const dir = vaultDirname(path);
  if (!dir) return path;
  const folder = await ensureVaultFolder(app, dir);
  if (!folder.ok) throw new Error(folder.message);
  return joinVaultPath(folder.path, path.slice(dir.length + 1));
}

/** Koerper ohne YAML-Frontmatter fuer den M2a-Mirror-Vertrag (`ExistingNote.body`,
 *  `src/core/mirror/plan.ts`/`body.ts` rechnen NIE mit Frontmatter im Body). Bevorzugt
 *  `metadataCache.getFileCache(file)?.frontmatterPosition?.end.offset` (Obsidians eigene
 *  Positionsangabe); ohne Cache-Eintrag findet das Kit den Block (`lenientClose`: Leerraum hinter dem Schlusszaun gilt, wie beim metadataCache). */
export function stripFrontmatter(raw: string, end: number | undefined): string {
  if (end !== undefined) return raw.slice(end).replace(/^\r?\n/, "");
  const span = locateFrontmatter(raw, { lenientClose: true });
  return span ? raw.slice(span.bodyFrom) : raw;
}

/** Die Notiz, wie der Spiegel sie sieht. Einlesen und die Pruefung vor dem Papierkorb rechnen gleich. */
function asNote(app: App, file: TFile, path: string, raw: string): ExistingNote {
  const cache = app.metadataCache.getFileCache(file);
  return { path, frontmatter: noteFields(app, file) ?? {}, body: stripFrontmatter(raw, cache?.frontmatterPosition?.end.offset), raw };
}

/** Obsidian speichert einen offenen Editor erst nach rund zwei Sekunden: ohne dies laese der Vergleich vor dem Papierkorb den alten Text. */
async function saveOpenViews(app: App, file: TFile): Promise<void> {
  const views: { save?: () => Promise<void> }[] = [];
  app.workspace?.iterateAllLeaves((leaf) => {
    const view = leaf.view as unknown as { file?: TFile | null; save?: () => Promise<void> };
    if (view.file === file) views.push(view);
  });
  for (const view of views) await view.save?.();
}

/** Die Felder, wie sie in der Datei stehen. Ein Block, den Obsidian nicht liest (offenes Anfuehrungszeichen), sieht im Cache wie „keine Felder“ aus und wirft hier. */
function fieldsOf(raw: string, path: string): unknown {
  const info = getFrontMatterInfo(raw);
  if (!info.exists) return {};
  try {
    return unquietValue(parseYaml(info.frontmatter)) ?? {};
  } catch {
    throw new Error(`Note has unreadable frontmatter, left alone: ${path}`);
  }
}

/** `vault.read` und der Cache lassen ein BOM weg, `processFrontMatter` liest die Datei roh, findet den Block dann nicht und jeder Lauf scheitert mit „changed“. */
async function dropBom(app: App, file: TFile): Promise<void> {
  const raw = await app.vault.adapter?.read?.(file.path);
  if (raw?.charCodeAt(0) === 0xfeff) await app.vault.process(file, (data) => (data.charCodeAt(0) === 0xfeff ? data.slice(1) : data));
}

function fileAt(app: App, path: string): TFile {
  const f = app.vault.getFileByPath(path);
  if (!f) throw new Error(`Notiz nicht gefunden: ${path}`);
  return f;
}

/** Seit dem Einlesen getippt (oder per Sync geaendert): dieser Plan schreibt nichts, der Stand rueckt nicht vor und der naechste Lauf plant auf dem neuen Inhalt. */
function changedSinceRead(path: string): Error {
  return new Error(`Note changed during the sync, nothing written: ${path}`);
}

/** Vor dem ersten Schreiben in `processFrontMatter`: ein Wurf dort laesst die Datei unberuehrt. */
function assertUnchanged(fm: Record<string, unknown>, seen: Record<string, unknown> | undefined, path: string): void {
  for (const [k, v] of Object.entries(seen ?? {})) if (JSON.stringify(unquietValue(fm[k])) !== JSON.stringify(v)) throw changedSinceRead(path);
}

/** Felder einer Notiz schreiben. Werte vom Server gehen schon in der geschützten Schreibweise hinein (`quietValue`). Obsidian schreibt dabei den ganzen Kopf neu, `quietHead` geht deshalb danach noch einmal darüber. */
export async function writeFields(app: App, file: TFile, profile: MappingProfile, fn: (fm: Record<string, unknown>) => void): Promise<void> {
  let foreign: string[] = [], again = false;
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
    fn(fm);
    foreign = serverKeys(profile, fm);
    for (const k of foreign) if (Object.hasOwn(fm, k)) fm[k] = quietValue(fm[k]);
    again = JSON.stringify(fm).includes("<%");
  });
  if (again) await app.vault.process(file, (data) => quietHead(data, foreign, parseYaml));
}

/** Stellt fremden Text in vorhandenen Notizen ruhig, in den Zonen und in den Feldern vom Server: alle, die die Kennungsfelder des Profils tragen (gleich aus welcher Sammlung, auch Kopien), und die Pfade aus dem Stand. Geschrieben wird nur, was sich ändert,
 *  und nur diese Stellen. `false`, wenn eine Notiz nicht zu lesen oder zu schreiben war. */
export async function quietNotes(app: App, profile: MappingProfile, statePaths: readonly string[]): Promise<boolean> {
  const own = app.vault.getMarkdownFiles().filter((f: TFile) => buildNoteIndex([{ path: f.path, frontmatter: noteFields(app, f) }], profile).size > 0).map((f) => f.path);
  const quieted = (data: string, foreign: readonly string[]): string => {
    const from = getFrontMatterInfo(data).contentStart;
    return quietHead(data.slice(0, from), foreign, parseYaml) + serverZone(data.slice(from), MARKERS);
  };
  /** Ohne Cache (gleich nach dem Start) aus dem Text. Ein Kopf, der nicht zu lesen ist, zählt als Vorkommen: lieber ein Zeichen zu viel als eines zu wenig. */
  const foreignIn = (file: TFile, data: string): string[] => {
    try {
      return serverKeys(profile, noteFields(app, file) ?? (fieldsOf(data, file.path) as Record<string, unknown>));
    } catch {
      return serverKeys(profile, { [profile.recurrenceIdField]: file.path });
    }
  };
  let done = true;
  for (const path of new Set([...own, ...statePaths])) {
    const file = app.vault.getFileByPath(path);
    if (!file) continue;
    try {
      const data = await app.vault.cachedRead(file);
      const foreign = foreignIn(file, data);
      if (quieted(data, foreign) !== data) await app.vault.process(file, (text) => quieted(text, foreign));
    } catch (e) {
      console.warn(`[calendar-notes] note could not be updated: ${path}`, e);
      done = false;
    }
  }
  return done;
}

/** Fuehrt einen `NotePlan` gegen den Vault aus. `create` legt die fertige Notiz an, `update`/`archive`/`delete:mark`
 *  gehen ueber `writeFields`, `delete:trash` ueber `fileManager.trashFile`. `skip` tut nichts. */
export function vaultPlanExecutor(app: App): PlanExecutor {
  return {
    async execute(plan: NotePlan, profile: MappingProfile): Promise<void> {
      switch (plan.op) {
        case "create": {
          const at = await targetPath(app, plan.path);
          // In einem Zug, mit fertigem Kopf: eine Notiz ohne uid fände kein Lauf wieder.
          const text = quietHead(`---\n${stringifyYaml(plan.frontmatter)}---\n${plan.body}`, Object.keys(plan.written), parseYaml);
          // Den Text vom Server hat `quietNotes` schon geschützt, Feld für Feld; was sonst noch darin steht, kommt aus dem Profil des Nutzers und bleibt.
          if (!(await createExclusive(app, at, text, "own"))) throw new Error(`Note already exists: ${at}`);
          return;
        }
        case "update": {
          const file = fileAt(app, plan.path);
          const zone = plan.zone;
          // Vorab, damit eine inzwischen beschaedigte Zone auch keine Felder schreibt (`mergeBody` wirft).
          if (zone !== undefined) {
            const data = await app.vault.read(file);
            mergeBody(data.slice(getFrontMatterInfo(data).contentStart), zone, "block");
          }
          await dropBom(app, file);
          await writeFields(app, file, profile, (fm) => {
            assertUnchanged(fm, plan.seen, plan.path);
            for (const [k, v] of Object.entries(plan.set)) fm[k] = v;
            for (const k of plan.unset) delete fm[k];
          });
          if (zone !== undefined) {
            // Nur die Zone, gemischt in den Text von jetzt: der beim Einlesen gelesene Text ist veraltet. Die YAML-Zeilen davor bleiben
            // stehen. Eine inzwischen beschaedigte Zone wirft (`BrokenZoneError`), dann bleibt der Text unberuehrt.
            await app.vault.process(file, (data) => {
              const from = getFrontMatterInfo(data).contentStart;
              return data.slice(0, from) + mergeBody(data.slice(from), zone, "block");
            });
          }
          return;
        }
        case "archive": {
          const file = fileAt(app, plan.path);
          await dropBom(app, file);
          await writeFields(app, file, profile, (fm) => {
            for (const [k, v] of Object.entries(plan.set)) fm[k] = v;
          });
          return;
        }
        case "delete": {
          const file = fileAt(app, plan.path);
          if (plan.mode === "trash") {
            const read = plan.read;
            if (read) {
              await saveOpenViews(app, file);
              const raw = await app.vault.read(file);
              // Rohtext gegen Rohtext: der `metadataCache` haengt hinter der Datei her.
              if (raw !== read.raw) throw changedSinceRead(plan.path);
              // War der Cache schon beim Einlesen alt, ist der Rohtext beide Male gleich: die Felder der Entscheidung muessen die der Datei sein.
              if (JSON.stringify(fieldsOf(raw, plan.path)) !== JSON.stringify(read.frontmatter)) throw changedSinceRead(plan.path);
            }
            await app.fileManager.trashFile(file);
            return;
          }
          await dropBom(app, file);
          await writeFields(app, file, profile, (fm) => {
            for (const [k, v] of Object.entries(plan.set ?? {})) fm[k] = v;
          });
          return;
        }
        case "skip":
          return;
      }
    },
  };
}
