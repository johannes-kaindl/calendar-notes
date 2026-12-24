// vendored from obsidian-kit@0.164.4, src/pure/drawpad-provider.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Öffentlicher Vertrag des Fähigkeits-Besitzers `drawpad` (Skizze anfordern) — Muster `pure/audio-provider.ts` und `pure/describe-provider.ts`: EINE Quelle, der Besitzer re-exportiert sie, Konsumenten vendoren.
 *  Fehler sind Werte (`SketchError` bei `toPng`), Methoden fangen selbst — nie werfen. Form-Guard statt Versionskopie, siehe `audio-provider.ts` (dieselbe Begründung).
 *
 *  **Vertrag v1 (Welle 45, DrawPad Etappe 3, Spec § 6, Weiche 6):** Ein Abnehmer ruft immer `requestSketch` aus `obsidian/sketch-request`; ist DrawPad installiert und bereit (`readDrawPadApi`), übernimmt es mit den
 *  Stift-Einstellungen des Nutzers und dessen Dateiablage, sonst öffnet das Kit dieselbe Fläche mit den Startwerten. Kein Abnehmer hängt von DrawPad ab. Änderungen nur ADDITIV oder als v2 mit Übergang
 *  (`version: 2`, der Guard nimmt beide). Additiv heißt je Typ: `SketchRequest` und `SketchPngOptions` — ein neues optionales Feld ja, ein neues Pflichtfeld nein; `SketchResult` — ein neues optionales Feld ja,
 *  ein neues Pflichtfeld nein; `SketchError` — ein neuer Wert in `error` ja (jeder Abnehmer muss einen unbekannten Code wie `failed` behandeln); `DrawPadApi` — eine neue OPTIONALE Methode ja
 *  (`isDrawPadApi` prüft nur `requestSketch`). Ein entferntes, umbenanntes oder umgetyptes Feld ist v2. `background` ist schon in v1 (Vorlage zum Durchpausen); die zweite Ausgabeart für Inpainting-Masken
 *  (Weiß auf Schwarz) kommt als v2.
 *
 *  **Rückgabe von `requestSketch`:** `SketchResult`, oder `null`, wenn der Nutzer abbricht oder das `signal` es verlangt. Ein Anbieter, der nicht öffnen kann, wirft nicht in den Aufruf des Abnehmers hinein:
 *  der Kit-Aufruf fängt jeden Wurf und jedes Ergebnis ohne die Form von `isSketchResult` und fällt auf die Kit-Fläche zurück.
 *
 *  **Datei und Bild.** `svg` ist immer da (Dateiformat `drawpad/1`, code-kit `pure/sketch-svg`); `file` nur, wenn gespeichert wurde (`save` nicht `false`). `toPng` rastert über `rasterizeSvg`, der Wächter bekommt
 *  die Optionen von `sketchGuardOptions(svg)`; ohne Größenangabe gilt die Größe des Rahmens (sonst der `viewBox`), mit Papier. Der Hintergrund einer Anfrage steht NIE in der Datei (Spec § 3): `withBackground: true`
 *  legt ihn für dieses PNG unter die Striche (dabei entfällt das Papier, sonst deckte es ihn zu), Standard ist ohne. Ein Fehler ist ein Wert `SketchError`, erkennbar daran, dass er kein `Uint8Array` ist.
 *
 *  **Die Datei im Vault ist kein Typ dieses Vertrags:** `SketchFileRef` ist die kleinste Form, die ein `TFile` erfüllt (der Vertrag ist obsidian-frei und wird vendort). */
export const DRAWPAD_API_VERSION = 1;
/** Plugin-ID des Besitzers (`drawpad`): dort liegt die API unter `app.plugins.plugins[id].api`; gelesen mit `readDrawPadApi`. */
export const DRAWPAD_PLUGIN_ID = "drawpad";

export type SketchErrorCode = "rejected" | "too-large" | "too-costly" | "decode-failed" | "encode-failed" | "unsupported" | "aborted" | "failed";
/** Fehler von `toPng` als Wert. Die Codes der ersten fünf sind die von `rasterizeSvg` (`rejected`: der Wächter hat das SVG abgelehnt). */
export interface SketchError { error: SketchErrorCode; message: string }

/** Die Datei einer gespeicherten Skizze: das, was ein `TFile` mindestens trägt. */
export interface SketchFileRef { path: string }

export interface SketchBackground {
  /** Eine Vorlage als SVG-Text; sie geht durch `checkSvg`, nie als DOM in die Seite. */
  svg?: string;
  /** Eine Vorlage als PNG. Ist `svg` auch da, gilt `svg`. */
  png?: Uint8Array;
  /** 0 bis 1, Standard 1: wie stark die Vorlage unter der Fläche (und im PNG mit `withBackground`) steht. */
  opacity?: number;
}

export interface SketchSave {
  /** Pfad der Notiz, deren Anhangordner gilt; `null`: Obsidians Standard-Anhangordner. */
  notePath: string | null;
  /** Vault-Pfad einer vorhandenen Skizze zum Weiterzeichnen. Ist sie keine unveränderte Datei von DrawPad (fremd, ohne Metadaten oder seither verändert), wird sie NICHT überschrieben und nicht darauf
   *  weitergezeichnet: das Ergebnis meldet sie als fremde Datei (`foreign`, im Kit `SketchOutcome` von `openSketchOutcome`; `requestSketch` selbst liefert dafür `null`), die Datei bleibt unberührt, und DrawPad
   *  bietet dem Nutzer „Als Vorlage für eine neue Skizze“ an (neue Datei, das alte Bild als Hintergrund, Spec § 3). */
  file?: string;
}

export interface SketchRequest {
  /** Plugin-ID des Abnehmers. */
  caller: string;
  /** Fester Rahmen in Weltpixeln, z. B. 1024 × 1024 für img2img: gespeichert und gerastert wird genau er. */
  frame?: { width: number; height: number };
  /** Vorlage unter der Fläche. */
  background?: SketchBackground;
  /** `false`: nichts im Vault ablegen. Fehlt das Feld, gilt `{ notePath: null }`. */
  save?: SketchSave | false;
  /** Beendet den Aufruf; die Fläche schließt ohne zu speichern, das Ergebnis ist `null`. */
  signal?: AbortSignal;
}

export interface SketchPngOptions {
  /** Zielbreite in Bildpunkten; fehlt eine Seite, folgt sie dem Seitenverhältnis. */
  width?: number;
  height?: number;
  /** Die Vorlage der Anfrage unter die Striche legen. Standard `false`. */
  withBackground?: boolean;
}

export interface SketchResult {
  /** Der Dateitext (`drawpad/1`), immer. */
  svg: string;
  /** Nur wenn gespeichert wurde. */
  file?: SketchFileRef;
  /** Rastert die Skizze; ein Fehler ist ein Wert, nie ein Wurf. */
  toPng(opts?: SketchPngOptions): Promise<Uint8Array | SketchError>;
}

export interface DrawPadApi {
  version: 1;
  /** Öffnet die Zeichenfläche; `null`: abgebrochen. */
  requestSketch(req: SketchRequest): Promise<SketchResult | null>;
}

const METHODS = ["requestSketch"] as const;

export function isDrawPadApi(x: unknown): x is DrawPadApi {
  if (x === null || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  if (o.version !== DRAWPAD_API_VERSION) return false;
  return METHODS.every((m) => typeof o[m] === "function");
}

/** Hat `x` die Form eines `SketchResult`? Ein Anbieter, der etwas anderes liefert, ist für den Kit-Aufruf ein Fehlschlag. */
export function isSketchResult(x: unknown): x is SketchResult {
  if (x === null || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  if (typeof o.svg !== "string" || typeof o.toPng !== "function") return false;
  if (o.file === undefined) return true;
  return o.file !== null && typeof o.file === "object" && typeof (o.file as { path?: unknown }).path === "string";
}

/** Ist `x` der Fehlerwert von `toPng` (und keine Bytes)? */
export function isSketchError(x: unknown): x is SketchError {
  if (x === null || typeof x !== "object" || x instanceof Uint8Array) return false;
  const o = x as { error?: unknown; message?: unknown };
  return typeof o.error === "string" && typeof o.message === "string";
}
