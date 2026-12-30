// vendored from obsidian-kit@0.172.0, src/obsidian/replace-file-safely.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Eine Datei ersetzen, ohne sie zerstören zu können (Welle 36, h2b, Bestellung 13; gehoben aus `device-files.ts`, Welle 36, kp1b, Teil D).
//
// Messung (REGISTRY „Eine Datei ersetzen, ohne sie zerstören zu können“, gemessen an Obsidian 1.13.7): `adapter.writeBinary` kürzt das Ziel auf 0 Bytes, bevor es die ersten Bytes liefert, und `adapter.rename`
// ersetzt kein vorhandenes Ziel (es wirft `Destination file already exists!`). Ein Schreiben in die Zieldatei oder ein `rename` über sie hinweg ist deshalb kein sicherer Weg. Der Weg hier:
//   1. `<pfad>.tmp` schreiben, zurücklesen und Byte für Byte vergleichen (ein Fehler oder eine Abweichung bricht ab, die Zieldatei ist unberührt);
//   2. die bisherige Fassung per `rename` nach `<pfad>.prev` beiseitelegen (eine vollständige Datei wechselt den Namen, es wird nichts geschrieben);
//   3. `.tmp` per `rename` auf den Zielnamen setzen (das Ziel fehlt jetzt, das `rename` ist erlaubt);
//   4. `.prev` entfernen.
// An jedem Abbruchpunkt liegt eine vollständige Fassung: vor 2 die Zieldatei, zwischen 2 und 3 nur `.prev` (die alte Fassung), nach 3 die Zieldatei. **Wer liest, nimmt deshalb die Zieldatei, und fehlt sie, `.prev`.**
// Der Ausfallmodus „fehlt“ statt „korrupt“ ist der, den die REGISTRY für `remove` + `rename` beschreibt; hier fehlt die Zieldatei höchstens einen Augenblick, und `.prev` deckt ihn ab. Eine `.tmp`-Datei vertraut ein
// Leser nie (sie kann halb geschrieben sein); sie wird beim nächsten Schreiben von `writeBinary` ersetzt (es kürzt ein vorhandenes Ziel), ein eigenes Entfernen wäre totes Gerät. Ausnahme `ifExists: "reject"`: dort räumt jeder Fehlerweg die `.tmp` weg.
//
// - **Keine Warteschlange hier.** Zwei gleichzeitige Aufrufe für DENSELBEN Pfad begegnen sich auf `.tmp` und `.prev`; wer das kann (ein Gerät schreibt seine Datei aus mehreren Stellen), reiht die Aufrufe selbst
//   hintereinander (`createDeviceFiles` tut es). Ein Export schreibt einmal je Lauf.
// - **Wirft nie.** Jeder Fehler (auch des Adapters) kommt als `{ ok: false, message }`; nach einem Fehler vor Schritt 3 ist die Zieldatei unberührt, scheitert Schritt 3, kommt die alte Fassung zurück.
// - **Der Ordner wird angelegt** (`ensureDir`, auch mehrstufig), bevor etwas geschrieben wird.
// - **Leere Bytes werden geschrieben, wie sie sind.** Ob eine leere Datei sinnvoll ist, entscheidet der Aufrufer (`createDeviceFiles` lehnt sie ab).
import { normalizePath, Platform, type DataAdapter } from "obsidian";
import { errorMessage } from "../code-kit/error-message";
import { assertWritableName, vaultDirname } from "../kit/vault-path";
import { ensureDir } from "../code-kit/ensure-dir";
import { bytesEqual } from "../code-kit/bytes-equal";

/** Die Adapter-Aufrufe, die der Weg braucht. Ein Test gibt eine Fake-Platte hinein. */
export type ReplaceFileAdapter = Pick<DataAdapter, "exists" | "mkdir" | "readBinary" | "writeBinary" | "remove" | "rename">;

/** `errorCode` ist der Code des Adapter-Fehlers (etwa `ENOSPC`), falls er einen trägt. */
export type ReplaceFileResult = { ok: true } | { ok: false; message: string; code?: "exists"; errorCode?: string };

export interface ReplaceFileOptions {
  /** `"replace"` (Vorgabe) ersetzt eine vorhandene Datei; `"reject"` legt nur eine NEUE an und meldet `code: "exists"`, wenn Ziel oder `.prev` schon da sind. */
  ifExists?: "replace" | "reject";
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(out).set(bytes);
  return out;
}

/** Ein Aufruf, dessen Scheitern der Weg verschmerzt (Aufräumen, Zurückrollen). `await` im `try` fängt auch einen Adapter, der synchron wirft, statt eine Zusage abzulehnen. */
async function quietly(job: () => Promise<unknown>): Promise<void> {
  try { await job(); } catch { /* verschmerzt: die Zieldatei oder .prev trägt eine vollständige Fassung */ }
}

/** Der Name der Zwischendatei und der beiseitegelegten Fassung zu einem Zielpfad; die Leser (`device-files`) kennen die Endungen. */
export const REPLACE_TMP_SUFFIX = ".tmp";
export const REPLACE_PREV_SUFFIX = ".prev";

/** Ist diese Umbenennung ein Schritt des Ersetzens (die Fassung geht beiseite, kommt zurück oder rückt an ihren Platz)? Wer am `rename`-Ereignis etwas
 *  mitführt, das zum Pfad einer Datei gehört, übergeht sie: die Datei heißt danach wie vorher. */
export function isReplaceRename(from: string, to: string): boolean {
  return to === `${from}${REPLACE_PREV_SUFFIX}` || from === `${to}${REPLACE_PREV_SUFFIX}` || from === `${to}${REPLACE_TMP_SUFFIX}`;
}

function failure(e: unknown): ReplaceFileResult {
  const code = (e as { code?: unknown } | null)?.code;
  return { ok: false, message: errorMessage(e), ...(typeof code === "string" ? { errorCode: code } : {}) };
}

/** Schreibt `bytes` nach `path` und ersetzt dabei eine vorhandene Datei, ohne dass ein Abbruch eine halbe oder fehlende Datei ohne Ersatz hinterlässt (siehe Kopf). */
export async function replaceFileSafely(adapter: ReplaceFileAdapter, path: string, bytes: Uint8Array, options: ReplaceFileOptions = {}): Promise<ReplaceFileResult> {
  const onlyNew = options.ifExists === "reject";
  const exists: ReplaceFileResult = { ok: false, code: "exists", message: `${path} already exists` };
  const tmp = `${path}${REPLACE_TMP_SUFFIX}`;
  const prev = `${path}${REPLACE_PREV_SUFFIX}`;
  try {
    assertWritableName(path, Platform.isWin); // das Zurücklesen in Schritt 1 fände den Verlust nicht, es liest denselben Datenstrom
    if (onlyNew && ((await adapter.exists(path)) || (await adapter.exists(prev)))) return exists;
    const dir = vaultDirname(path);
    if (dir !== "") await ensureDir(adapter, dir);
    // 1. vollständig in .tmp schreiben und zurücklesen
    await adapter.writeBinary(tmp, toArrayBuffer(bytes));
    const back = new Uint8Array(await adapter.readBinary(tmp));
    if (!bytesEqual(back, bytes)) {
      await quietly(() => adapter.remove(tmp));
      return { ok: false, message: "the written file does not read back as it was written; the previous file is unchanged" };
    }
    // 2. die bisherige Fassung beiseitelegen (eine vollständige Datei wechselt den Namen)
    // Mit `"reject"` wird nie etwas beiseitegelegt: entstand das Ziel inzwischen, weigert sich `rename` in Schritt 3.
    const hadTarget = !onlyNew && (await adapter.exists(path));
    if (hadTarget) {
      if (await adapter.exists(prev)) await adapter.remove(prev);
      await adapter.rename(path, prev);
    }
    // 3. .tmp wird die Zieldatei
    try {
      await adapter.rename(tmp, path);
    } catch (e) {
      if (hadTarget) await quietly(() => adapter.rename(prev, path));
      if (onlyNew && (await adapter.exists(path))) {
        await quietly(() => adapter.remove(tmp));
        return exists;
      }
      if (onlyNew) await quietly(() => adapter.remove(tmp));
      return failure(e);
    }
    // 4. .prev aufräumen (bleibt es liegen, ist es harmlos: die Zieldatei geht vor)
    await quietly(async () => { if (await adapter.exists(prev)) await adapter.remove(prev); });
    return { ok: true };
  } catch (e) {
    // Eine NEUE Datei soll keinen Rest im Ordner des Menschen lassen; beim Ersetzen überschreibt der nächste Lauf die .tmp (siehe Kopf).
    if (onlyNew) await quietly(() => adapter.remove(tmp));
    return failure(e);
  }
}

// Textvariante für Zustandsdateien (Welle 47, B9). `adapter.write` kürzt das Ziel vor dem Schreiben auf 0 Bytes; wer damit seinen Zustand schreibt, verliert ihn bei einem Abbruch.
// - **Nur für eigene Zustandsdateien, nicht für Notizen:** der Weg tauscht die Datei per `rename`, eine offene Notiz und der Vault-Index sähen eine entfernte und eine neue Datei.
// - **Wer mit `replaceTextSafely` schreibt, liest mit `readTextOrPrev` und löscht mit `removeWithPrev`.** Ein Leser, der nur das Ziel kennt (`exists` + `read`), hält einen Abbruch zwischen Schritt 2 und 3 für
//   „keine Datei“ und überschreibt den alten Stand beim nächsten Speichern; ein `remove`, das nur das Ziel entfernt, lässt eine liegengebliebene `.prev` wieder auferstehen.
// - **Anders als `replaceFileSafely` reiht die Textvariante** Schreiben, Lesen und Löschen je Adapter und Pfad hintereinander: Zustände werden aus Datei-Ereignissen ohne `await` geschrieben, zwei Aufrufe
//   begegneten sich sonst auf `.tmp` und scheiterten beide. Die Reihe gilt je vendorter Kopie (Zustandsdateien gehören einem Plugin); ein fremdes `adapter.append`/`write` auf denselben Pfad sieht sie nicht.

const queues = new WeakMap<object, Map<string, Promise<unknown>>>();

function inTurn<T>(adapter: object, path: string, job: () => Promise<T>): Promise<T> {
  let tails = queues.get(adapter);
  if (tails === undefined) queues.set(adapter, (tails = new Map<string, Promise<unknown>>()));
  const key = path.toLowerCase(); // der Aufrufer reicht den normalisierten Pfad (NFC, ein Schrägstrich): sonst teilten sich zwei Schreibweisen einer Datei `.tmp` und `.prev`
  const run = (tails.get(key) ?? Promise.resolve()).then(job);
  const tail = run.then(() => undefined, () => undefined);
  tails.set(key, tail);
  void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
  return run;
}

/** `bytes` nach `path` mit dem Weg von {@link replaceFileSafely}, eingereiht hinter jeden laufenden Aufruf für denselben Pfad. Wirft nie. */
export function replaceBytesSafely(adapter: ReplaceFileAdapter, path: string, bytes: Uint8Array, options: ReplaceFileOptions = {}): Promise<ReplaceFileResult> {
  const target = normalizePath(path);
  return inTurn(adapter, target, () => replaceFileSafely(adapter, target, bytes, options));
}

/** `text` als UTF-8 nach `path`, sonst wie {@link replaceBytesSafely}. Wirft nie. */
export function replaceTextSafely(adapter: ReplaceFileAdapter, path: string, text: string, options: ReplaceFileOptions = {}): Promise<ReplaceFileResult> {
  return replaceBytesSafely(adapter, path, new TextEncoder().encode(text), options);
}

async function existingOrPrev(adapter: Pick<ReplaceFileAdapter, "exists">, target: string): Promise<string | null> {
  for (const candidate of [target, `${target}${REPLACE_PREV_SUFFIX}`]) {
    if (await adapter.exists(candidate)) return candidate;
  }
  return null;
}

/** Ob die Zieldatei oder ihre `.prev` da ist. Ein Fehler des Adapters wird geworfen. `.tmp` zählt nie. */
export function existsOrPrev(adapter: Pick<ReplaceFileAdapter, "exists">, path: string): Promise<boolean> {
  const target = normalizePath(path);
  return inTurn(adapter, target, async () => (await existingOrPrev(adapter, target)) !== null);
}

/** Die Bytes der Zieldatei, fehlt sie die von `.prev`, sonst `null`. Ein Lesefehler wird geworfen (er ist nicht dasselbe wie „keine Datei“). `.tmp` zählt nie. */
export function readBytesOrPrev(adapter: Pick<ReplaceFileAdapter, "exists" | "readBinary">, path: string): Promise<ArrayBuffer | null> {
  const target = normalizePath(path);
  return inTurn(adapter, target, async () => {
    const found = await existingOrPrev(adapter, target);
    return found === null ? null : adapter.readBinary(found);
  });
}

/** Wie {@link readBytesOrPrev}, als UTF-8-Text. */
export async function readTextOrPrev(adapter: Pick<ReplaceFileAdapter, "exists" | "readBinary">, path: string): Promise<string | null> {
  const bytes = await readBytesOrPrev(adapter, path);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

/** Entfernt `.tmp`, `.prev` und dann die Zieldatei (in dieser Reihenfolge: ein Abbruch lässt die aktuelle Fassung stehen, nie nur die alte). Fehlendes ist kein Fehler; ein Fehler des Adapters wird geworfen. */
export function removeWithPrev(adapter: Pick<ReplaceFileAdapter, "exists" | "remove">, path: string): Promise<void> {
  const target = normalizePath(path);
  return inTurn(adapter, target, async () => {
    for (const candidate of [`${target}${REPLACE_TMP_SUFFIX}`, `${target}${REPLACE_PREV_SUFFIX}`, target]) {
      if (await adapter.exists(candidate)) await adapter.remove(candidate);
    }
  });
}
