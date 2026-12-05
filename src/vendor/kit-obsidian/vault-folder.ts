// vendored from obsidian-kit@0.127.1, src/obsidian/vault-folder.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { normalizePath, type App } from "obsidian";
import { ensureDir, type DirStore } from "../code-kit/ensure-dir";
import { errorMessage } from "../code-kit/error-message";

/** Einen Ordner im Vault samt Eltern anlegen, so dass der Vault ihn sofort kennt (Welle 39, K15). Aufsatz auf code-kit `ensureDir`, nicht daneben:
 *  Reihenfolge der Eltern, Wettlauf (Wirkung statt Fehlertext) und leere Abschnitte regelt `ensureDir`; dieses Modul gibt ihm die Vault-Ebene und
 *  die Fallen, die nur ein Vault hat.
 *
 *  - `vaultDirStore(app)` ist der `DirStore` für `ensureDir`: `exists` über `adapter.exists`, `mkdir` über `vault.createFolder`, wie es die Träger
 *    begründen (nach `adapter.mkdir` kenne der Vault den Ordner erst nach dem Dateiwächter). Gemessen an Obsidian 1.15.1 Desktop kennt der Index den
 *    Ordner auch nach `adapter.mkdir` sofort (Pilot `ordner-anlegen`); `createFolder` bleibt der Weg, weil es der Vault-API entspricht und Mobil
 *    nicht gemessen ist. `createFolder` wirft „Folder already exists.“ nur für einen Ordner, den der Index schon kennt; zwei gleichzeitige rohe Aufrufe
 *    werfen beide nicht (1.15.1). `ensureDir` fängt den Wurf an der Wirkung ab.
 *    `exists` fragt den Adapter, nicht den Vault-Index: ein Ordner, den der Index noch nicht kennt, steht auf der Platte schon, und `createFolder`
 *    würde dort werfen (wikijs-maintainer und paperless-storage fragten den Index, paperless-storage zählte dabei eine Datei als Ordner: Drift).
 *  - `ensureVaultFolder(app, path, { level? })` wirft nie und meldet `{ ok, path, created }` oder `{ ok: false, code, path, message }`, Codes wie
 *    `createNote`: `invalid-folder` (`.` oder `..` als Abschnitt, geprüft am Rohwert wie `create-note.ts:61`), `not-a-folder` (am Ort oder auf dem Weg
 *    liegt eine Datei; `ensureDir` allein hielte eine Datei am Ziel für den Ordner), `error` (das Anlegen scheiterte, Text des Adapters).
 *    `""`, `"/"` und Pfade aus nur Schrägstrichen heißen Wurzel: `{ ok: true, path: "", created: false }`. `created` heißt: dieser Aufruf hat
 *    angelegt, ohne dass das Anlegen warf; zwei gleichzeitige Aufrufe können beide `true` melden.
 *  - **Groß- und Kleinschreibung:** Gibt es einen Abschnitt schon in anderer Schreibung (`Notizen` für `notizen`), nimmt die Funktion den vorhandenen
 *    Ordner und meldet dessen Pfad in `path`. Ein Dateisystem ohne Unterscheidung (macOS, Windows) legt keinen zweiten an, der Vault-Index aber kennt
 *    nur eine Schreibung: ein roher `createFolder("gross/neu")` neben `Gross` legt im Index einen zweiten Ordner `gross` an (gemessen 1.15.1), wer mit
 *    der angefragten Schreibung weiterschreibt, verfehlt den Ordner im Vault. Deshalb schreibt der Aufrufer in `result.path`.
 *  - **Ebene:** `level: "vault"` (Vorgabe) legt über `vault.createFolder` an. Unter dem Konfig-Ordner (`app.vault.configDir`, etwa `.obsidian/…`) kennt
 *    der Vault keine Ordner (gemessen: auch ein roher `createFolder` dort legt an, der Index kennt ihn danach nicht); dort geht die Funktion von selbst
 *    über `adapter.mkdir` (`level: "adapter"`, auch ausdrücklich wählbar, etwa für einen Ordner mit Punkt am Anfang). Ein Ordner auf Adapter-Ebene steht
 *    nach dem Aufruf auf der Platte, im Vault-Index womöglich nie.
 *
 *  Nicht abgedeckt: ein Ordner, den ein anderer Schreiber gleichzeitig in anderer Schreibung anlegt (der Abgleich der Schreibung liest den Stand vor
 *  dem Anlegen); ein bloßes `ensureDir(vaultDirStore(app), path)` gleicht keine Schreibung ab und hält eine Datei am Ziel für einen Ordner.
 *
 *  Herkunft: mailstone `src/obsidian/vault-notes.ts:17-19` (`ensureFolder`, DirStore aus `adapter.exists` und `vault.createFolder`), epub-exporter
 *  `src/obsidian/vault-dir-store.ts:6-13` (`vaultDirStore`), dieselbe Form in calendar-notes `src/obsidian/vault-notes.ts:110`; Fallen gemessen im
 *  Pilot `pilot/ordner-anlegen.ts`. */

/** Wo `ensureVaultFolder` anlegt: über den Vault (Index kennt den Ordner sofort) oder nur über den Adapter (Konfig-Ordner). */
export type VaultFolderLevel = "vault" | "adapter";

export interface EnsureVaultFolderOptions {
  /** Vorgabe: `"adapter"` für Pfade im Konfig-Ordner, sonst `"vault"`. */
  level?: VaultFolderLevel;
}

export type EnsureVaultFolderErrorCode = "invalid-folder" | "not-a-folder" | "error";

export type EnsureVaultFolderResult =
  | { ok: true; /** Der Ordner, in den der Aufrufer schreibt: normalisiert, in der Schreibung, die auf der Platte steht. */ path: string; created: boolean; level: VaultFolderLevel }
  | { ok: false; code: EnsureVaultFolderErrorCode; path: string; message: string };

/** Der `DirStore` für code-kit `ensureDir` auf Vault-Ebene: `mkdir` über `vault.createFolder`, damit der Vault den Ordner sofort kennt. */
export function vaultDirStore(app: App): DirStore {
  return {
    exists: (path) => app.vault.adapter.exists(path),
    mkdir: async (path) => {
      await app.vault.createFolder(path);
    },
  };
}

function inConfigDir(app: App, path: string): boolean {
  const config = normalizePath(app.vault.configDir);
  return path === config || path.startsWith(config + "/");
}

/** Die Abschnitte von `path` in der Schreibung, die schon auf der Platte steht; ab dem ersten fehlenden Abschnitt wie angefragt. `fileAt` ungleich `null`:
 *  auf dem Weg oder am Ziel liegt eine Datei (in genau der angefragten Schreibung oder gleich ohne Rücksicht auf sie), `fileAt` ist ihr Pfad. */
async function onDiskCasing(app: App, parts: string[]): Promise<{ parts: string[]; fileAt: string | null }> {
  const adapter = app.vault.adapter;
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const want = parts[i] ?? "";
    const parent = out.join("/");
    const exact = parent === "" ? want : `${parent}/${want}`;
    if (await adapter.exists(exact, true)) {
      // eine Datei in genau dieser Schreibung: auf dem Weg ist sie kein Ordner (am Ziel fängt es die Prüfung nach `ensureDir` auch, hier mit ihrem Pfad)
      if ((await adapter.stat(exact))?.type === "file") return { parts: out, fileAt: exact };
      out.push(want);
      continue;
    }
    const listing = await adapter.list(parent === "" ? "/" : parent).catch(() => null);
    const lower = want.toLowerCase();
    const nameOf = (p: string): string => p.split("/").pop() ?? p;
    const folder = listing?.folders.map(nameOf).find((n) => n.toLowerCase() === lower);
    if (folder !== undefined) { out.push(folder); continue; }
    const file = listing?.files.map(nameOf).find((n) => n.toLowerCase() === lower);
    if (file !== undefined) return { parts: out, fileAt: parent === "" ? file : `${parent}/${file}` };
    return { parts: [...out, ...parts.slice(i)], fileAt: null };
  }
  return { parts: out, fileAt: null };
}

/** Den Ordner `path` samt Eltern anlegen (siehe Kopf). Wirft nie. */
export async function ensureVaultFolder(app: App, path: string, options: EnsureVaultFolderOptions = {}): Promise<EnsureVaultFolderResult> {
  const raw = path.trim();
  if (raw.split(/[\\/]/).some((part) => part === "." || part === "..")) return { ok: false, code: "invalid-folder", path, message: `invalid folder: ${path}` };
  const asked = normalizePath(raw).split("/").filter((part) => part !== "");
  if (asked.length === 0) return { ok: true, path: "", created: false, level: options.level ?? "vault" };
  const level: VaultFolderLevel = options.level ?? (inConfigDir(app, asked.join("/")) ? "adapter" : "vault");
  try {
    const { parts, fileAt } = await onDiskCasing(app, asked);
    if (fileAt !== null) return { ok: false, code: "not-a-folder", path: fileAt, message: `a file is in the way: ${fileAt}` };
    const target = parts.join("/");
    const base: DirStore = level === "vault" ? vaultDirStore(app) : app.vault.adapter;
    let created = false;
    await ensureDir({ exists: (p) => base.exists(p), mkdir: async (p) => { await base.mkdir(p); created = true; } }, target);
    const stat = await app.vault.adapter.stat(target);
    if (stat?.type !== "folder") return { ok: false, code: "not-a-folder", path: target, message: `not a folder: ${target}` };
    return { ok: true, path: target, created, level };
  } catch (error) {
    return { ok: false, code: "error", path: asked.join("/"), message: errorMessage(error) };
  }
}
