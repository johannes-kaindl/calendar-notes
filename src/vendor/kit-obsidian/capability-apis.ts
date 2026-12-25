// vendored from obsidian-kit@0.169.0, src/obsidian/capability-apis.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { IMAGE_GEN_PLUGIN_ID, isImageGenProviderApi, type ImageGenProviderApi } from "../kit/image-gen-provider";
import { OCR_PLUGIN_ID, isOcrProviderApi, type OcrProviderApi } from "../kit/ocr-provider";
import { DESCRIBE_PLUGIN_ID, isDescribeProviderApi, type DescribeProviderApi } from "../kit/describe-provider";
import { PSEUDONYMIZER_PLUGIN_ID, isPseudonymizerApi, type PseudonymizerApi } from "../kit/pseudonymizer-source";
import { VAULT_CREWS_PLUGIN_ID, isVaultCrewsApi, type VaultCrewsApi } from "../kit/vault-crews-source";
import { DRAWPAD_PLUGIN_ID, isDrawPadApi, type DrawPadApi } from "../kit/drawpad-provider";
import { isImageGenerationApi, type ImageGenerationApi } from "../kit/image-generation-api";
import { TASKNOTES_PLUGIN_ID, isTaskNotesApi, type TaskNotesApi } from "../kit/tasknotes-source";
import { isTaskNotesDirectApi, type TaskNotesDirectApi } from "../kit/tasknotes-provider";
import { readPluginApi } from "./plugin-api";

/** Die Bildgenerierungs-API von `local-image-generator` oder `null` (Plugin fehlt, abgeschaltet, falsche Form oder Version). Frisch je Aufruf. */
export function readImageGenApi(app: unknown): ImageGenProviderApi | null {
  return readPluginApi(app, IMAGE_GEN_PLUGIN_ID, isImageGenProviderApi);
}

/** Die OCR-API von `image-to-markdown` oder `null`. */
export function readOcrApi(app: unknown): OcrProviderApi | null {
  return readPluginApi(app, OCR_PLUGIN_ID, isOcrProviderApi);
}

/** Die Beschreibungs-API von `image-to-markdown` (`describeImage`) oder `null`. Dasselbe `api`-Objekt wie bei `readOcrApi`, anderer Form-Guard: ein Anbieter ohne `describeImage` liefert hier `null`. */
export function readDescribeApi(app: unknown): DescribeProviderApi | null {
  return readPluginApi(app, DESCRIBE_PLUGIN_ID, isDescribeProviderApi);
}

/** Die Pseudonymisierungs-API von `pseudonymizer` (Vertrag v1, `pure/pseudonymizer-source`) oder `null` (Plugin fehlt, abgeschaltet, falsche Form oder Version). Frisch je Aufruf.
 *  Wer etwas schreibt oder hinausgibt, liest sie nicht selbst, sondern ruft `pseudonymizeFor` / `restoreFor`: dort steht, was bei `null` gilt (es ist nicht überall Klartext). */
export function readPseudonymizerApi(app: unknown): PseudonymizerApi | null {
  return readPluginApi(app, PSEUDONYMIZER_PLUGIN_ID, isPseudonymizerApi);
}

/** Die Crews-API von `vault-crews` (Vertrag v1, `pure/vault-crews-source`) oder `null` (Plugin fehlt, abgeschaltet, falsche Form oder Version; auf dem iPhone fehlt es immer, `isDesktopOnly`). Frisch je Aufruf.
 *  Wer eine Notiz übergeben will, liest sie nicht selbst, sondern ruft `handOverToCrew` (`crew-handover`). */
export function readCrewsApi(app: unknown): VaultCrewsApi | null {
  return readPluginApi(app, VAULT_CREWS_PLUGIN_ID, isVaultCrewsApi);
}

/** Die Skizzen-API von `drawpad` (Vertrag v1, `pure/drawpad-provider`) oder `null` (Plugin fehlt, abgeschaltet, falsche Form oder Version). Frisch je Aufruf.
 *  Wer eine Skizze anfordert, liest sie nicht selbst, sondern ruft `requestSketch` (`obsidian/sketch-request`): dort steht, dass bei `null` das Kit dieselbe Fläche öffnet. */
export function readDrawPadApi(app: unknown): DrawPadApi | null {
  return readPluginApi(app, DRAWPAD_PLUGIN_ID, isDrawPadApi);
}

/** Die volle Provider-API v1 von `local-image-generator` (status/generate/save/recheck); wann sie statt `readImageGenApi` gebraucht wird: `pure/image-generation-api`. */
export function readImageGenerationApi(app: unknown): ImageGenerationApi | null {
  return readPluginApi(app, IMAGE_GEN_PLUGIN_ID, isImageGenerationApi);
}

/** Das fremde Plugin TaskNotes (`pure/tasknotes-source`). Ein werfender Getter am fremden Objekt ist `null`, nie ein Absturz. */
export function readTaskNotesApi(app: unknown): TaskNotesApi | null {
  try {
    return readPluginApi(app, TASKNOTES_PLUGIN_ID, isTaskNotesApi);
  } catch {
    return null;
  }
}

/** Dasselbe Plugin über seine direkten Methoden (`pure/tasknotes-provider`), mit derselben Zusage: nie ein Wurf. */
export function readTaskNotesDirectApi(app: unknown): TaskNotesDirectApi | null {
  try {
    return readPluginApi(app, TASKNOTES_PLUGIN_ID, isTaskNotesDirectApi);
  } catch {
    return null;
  }
}
