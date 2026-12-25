// vendored from obsidian-kit@0.169.0, src/pure/image-generation-api.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Verbraucher-Vertrag der vollen Provider-API v1 von `local-image-generator` (`app.plugins.plugins["local-image-generator"].api`), W47 D11.
 *
 *  **Warum neben `image-gen-provider`:** Das sind zwei Gesichter desselben Objekts mit verschiedenen Fragen. `image-gen-provider` (`version`, `generateImage`) ist der
 *  backend-unabhängige Vertrag „Prompt → Bild im Vault“ für Abnehmer, die nur ein Bild wollen. Dieser Vertrag (`apiVersion`) ist plugin-eigen und reich:
 *  Bereitschaft und Fähigkeiten (Größen, Negativ-Prompt, img2img), Base64 vor dem Speichern, Fortschritt, Ablage nach den Einstellungen des Nutzers.
 *  Wer Größen anbietet, eine Vorschau zeigt oder Metadaten schreibt, braucht diesen; alle anderen `readImageGenApi`.
 *
 *  Quelle der Typen: local-image-generator `src/core/plugin-api.ts` (Besitzer). Träger der früheren Abschriften: epub-exporter `core/image-api.ts` (ohne `save`, ohne
 *  `aborted`/`unsupported`), slide-deck `obsidian/image/image-api.ts`. Angeglichen ohne Grund zur Abweichung: die Form verlangt `save` (seit v1 da, slide-deck prüfte es);
 *  `recheck` darf fehlen (erst ab 0.10.0, gleiche Version). Felder, die ältere Stände nicht tragen, sind optional. */
import type { Crop } from "../code-kit/crop";

export const IMAGE_GENERATION_API_VERSION = 1;

/** Erwartbare Zustände als Werte; derselbe Satz für `status()` und `generate()`. */
export const IMAGE_API_FAILURES = ["busy", "not-configured", "unreachable", "model-not-downloaded", "no-gpu"] as const;
export type ImageApiFailure = (typeof IMAGE_API_FAILURES)[number];

export interface ImageSize { width: number; height: number }

export interface ImageApiCapabilities {
  negativePrompt: boolean;
  cfg: boolean;
  maxSteps: number;
  fixedSize: ImageSize | null;
  /** `null` = freie Wahl. */
  sizes: readonly ImageSize[] | null;
  initImage?: boolean;
  edit?: boolean;
  upscale?: boolean;
}

export interface ImageStylePreset { id: string; label: string; suffix: string }

export interface ImageApiStatus {
  apiVersion: number;
  engine: "builtin" | "server" | "comfy" | "playground";
  /** Synchron und netzfrei, kann im Server-Betrieb veraltet sein (`recheck`). */
  ready: boolean;
  reason: ImageApiFailure | null;
  capabilities: ImageApiCapabilities;
  /** Vom Nutzer pflegbar, bei jedem Bedarf neu lesen. */
  presets?: readonly ImageStylePreset[];
}

export interface ImageApiRequest {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
  seed?: number;
  /** Base64-PNG ohne `data:`-Präfix. */
  initImage?: string;
  initCrop?: Crop;
  /** Bricht den Lauf ab; im Server- und ComfyUI-Betrieb endet nur das Warten. */
  signal?: AbortSignal;
  denoising?: number;
  onProgress?: (pct: number | null, phase: "loading-model" | "generating") => void;
  task?: "generate" | "edit";
}

/** Was tatsächlich gerechnet wurde. `cfg: null` = vom Plugin nicht bestimmt (ComfyUI). */
export interface ImageApiParams {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  steps: number;
  seed: number;
  cfg: number | null;
  model: string;
  created: string;
  denoising: number | null;
  initCrop?: Crop | null;
  task?: "edit";
  workflow?: string;
}

export interface ImageApiUpscaleParams { task: "upscale"; workflow: string; width: number; height: number; created: string }

export interface ImageApiImage { base64: string; params: ImageApiParams }
export interface ImageApiUpscaleImage { base64: string; params: ImageApiUpscaleParams }

type ImageApiRefusal =
  | { ok: false; reason: ImageApiFailure }
  | { ok: false; reason: "failed"; message: string }
  | { ok: false; reason: "aborted" }
  | { ok: false; reason: "unsupported" };

export type ImageApiResult = { ok: true; image: ImageApiImage } | ImageApiRefusal;
export type ImageApiUpscaleResult = { ok: true; image: ImageApiUpscaleImage } | ImageApiRefusal;

export type ImageApiSaveResult =
  | { ok: true; imagePath: string; notePath: string | null }
  | { ok: false; reason: "write-failed"; message: string };

export interface ImageGenerationApi {
  readonly apiVersion: number;
  status(): ImageApiStatus;
  /** Ab 0.10.0; ein Netzaufruf, der die Bereitschaft neu ermittelt. */
  recheck?(): Promise<ImageApiStatus>;
  generate(req: ImageApiRequest): Promise<ImageApiResult>;
  /** Nur im ComfyUI-Betrieb mit Hochskalieren-Workflow. */
  upscale?(req: { image: string; signal?: AbortSignal }): Promise<ImageApiUpscaleResult>;
  /** Der einzige Vault-Schreibvorgang; ohne `createNote` gilt die Einstellung des Nutzers. */
  save(image: ImageApiImage | ImageApiUpscaleImage, opts?: { createNote?: boolean }): Promise<ImageApiSaveResult>;
}

/** Form und Version prüfen: die Versionszahl allein ist eine Behauptung, ein halb gestartetes Plugin macht sie genauso. */
export function isImageGenerationApi(x: unknown): x is ImageGenerationApi {
  if (x === null || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  if (o.apiVersion !== IMAGE_GENERATION_API_VERSION) return false;
  return typeof o.status === "function" && typeof o.generate === "function" && typeof o.save === "function";
}

/** `status()` ist netzfrei und kann einen erst später gestarteten Server nicht sehen: genau dann (`unreachable`) kostet es einen `recheck()`. */
export async function ensureImageGenerationReady(api: ImageGenerationApi): Promise<ImageApiStatus> {
  const first = api.status();
  if (first.ready || first.reason !== "unreachable" || typeof api.recheck !== "function") return first;
  return api.recheck();
}
