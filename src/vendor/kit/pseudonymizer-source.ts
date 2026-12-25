// vendored from obsidian-kit@0.171.1, src/pure/pseudonymizer-source.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/* VERTRAG v1, EINGEFROREN von Anfang an (Spec pseudonymizer 2026-11-18, Abschnitt 8.7, von Johannes um 22:44 freigegeben; mit mailstone abgestimmt): `ApiError` (im Index
 * `PseudonymizerApiError`), `TransformPart`, `TransformEntity`, `TransformRequest`, `TransformResult`, `RestoreResult` und `PseudonymizerApi` gelten wie gebaut als Vertrag der Plugin-API v1; geändert
 * werden sie nur ADDITIV oder als v2 mit Übergang (`version: 2`, `isPseudonymizerApi` nimmt beide, das Kit bedient beide, bis das Plugin v1 abkündigt). Additiv heißt je Typ (dieselbe Tabelle
 * wie bei `describe-provider.ts` und `filename-sanitizer-source.ts`): `TransformRequest` — ein neues OPTIONALES Feld ja, ein neues Pflichtfeld nein; `TransformPart` und `TransformEntity` —
 * ein neues optionales Feld ja, ein neuer Wert in `kind` nein (der Besitzer müsste ihn kennen, ein Aufrufer ihn senden dürfen: das ist v2); `TransformResult` und `RestoreResult` — ein neues
 * optionales Feld ja, ein neues Pflichtfeld nein; `PseudonymizerApi` — eine neue OPTIONALE Methode ja (`isPseudonymizerApi` prüft nur die vier heutigen), eine neue Pflichtmethode, eine andere
 * Rückgabe oder `version` ungleich 1 nein; `ApiError` — ein neues optionales Feld ja, ein neuer Wert in `error` ja, weil jeder Konsument einen unbekannten Fehler wie `not-ready` behandeln muss
 * (nichts hinausgeben, nichts schreiben, warten). Ein neues PFLICHTfeld, ein entferntes, umbenanntes oder umgetyptes Feld ist v2. Gehalten wird die Form von
 * `tests/pseudonymizer-source.types.test.ts`: `npm run typecheck` bricht bei einer nicht additiven Änderung. `forget` fehlt in v1 mit Absicht (Entscheidung C der Planung, Spec 5.2). */

import { findPlaceholders } from "../code-kit/placeholder";

/** Vertrag der Plugin-API v1 des Plugins `pseudonymizer` (Spec 2026-11-18, § 8.7), so wie ein Plugin ihn braucht, das Text hinausgibt oder schreibt. Das Plugin besitzt die Platzhalter-Tabelle,
 *  den Schlüssel, die Erkennung und das Einblenden des Klartexts; wer Text pseudonymisieren oder zurücksetzen will, ruft die API (`readPseudonymizerApi`, `src/obsidian/`; der Aufruf mit dem Schalter
 *  Aus / Wenn verfügbar / Verlangt ist `pseudonymizeFor` / `restoreFor`, nicht hier). Die Datei hat keinen `obsidian`-Import; aus code-kit kommt nur die Grammatik der Platzhalter (`pure/placeholder`).
 *
 *  **Regeln des Vertrags:**
 *  - **Fehler sind Werte, nie Ausnahmen** (`ApiError`); `version` wird streng mit `1` verglichen.
 *  - **`transform` ist asynchron und alles oder nichts:** entweder kommen alle Teile zurück oder ein Fehlerwert, und dann ist nichts gespeichert. Es kehrt **erst nach dem Schreiben der Tabelle**
 *    (neue Zuordnungen in der Gerätedatei) zurück, sonst könnte der Verbraucher eine Notiz mit Platzhaltern schreiben, deren Zuordnung ein Absturz verschluckt; scheitert das Schreiben, kommt
 *    `storage-failed` und der Verbraucher schreibt nichts. Es ist deterministisch (gleiche Eingabe und gleiche Tabelle, dieselbe Ausgabe). `interactive: false` liefert das Ergebnis nur, wenn jede
 *    Fundstelle durch eine frühere Entscheidung gedeckt ist, sonst `deferred`; `interactive: true` öffnet bei offenen Kandidaten das Prüffenster, ein Abbruch ergibt `cancelled`.
 *  - **`restore` ist synchron** (Anzeige und Senden brauchen das) und arbeitet auf der Tabelle im Arbeitsspeicher. `unknown` nennt Platzhalter, die es gerade nicht auflösen kann (fremd, oder ein
 *    anderes Gerät hat noch nicht nachgezogen), `forgotten` die vergessenen. **Ein nicht leeres `unknown` heißt für jeden, der etwas hinausgibt: nichts hinausgeben** und die Platzhalter nennen
 *    (wie bei `locked`). Vergessene Platzhalter gehen als Platzhalter hinaus, nach einem Hinweis im Dialog des Verbrauchers; in einem Adressfeld sind sie ein Fehler.
 *  - **Grenze von `restore`:** Ohne Schalter setzt `restore` überall zurück, auch in Link-Zielen, Bild-URLs, HTML-Attributen und Code; wer den Text weitergibt, verantwortet, wohin er geht. Mit `skipAddressesAndCode: true`
 *    bleiben Platzhalter dort stehen, wo `transform` nicht ersetzen würde (`listReplaceableSpans` aus code-kit: Frontmatter-Block als Ganzes, Codeblöcke, Inline-Code, Kommentare, Mathe, Einbettungen, das Ziel eines
 *    Wikilinks (der Alias bleibt frei), Link- und Bildziele samt Referenzdefinitionen, nackte URLs, `#tags`); das Ziel von `mailto:` wird zurückgesetzt; im Frontmatter wird je Eigenschaftswert geprüft, nicht der Block als
 *    Ganzes. Ein HTML-Attribut schützt nur, soweit es eine nackte URL trägt (`href="https://…"`); ein Attribut mit anderem Wert (`alt="…"`) liegt außerhalb und wird zurückgesetzt. Solche Platzhalter stehen weder in `unknown`
 *    noch in `forgotten`. Das Feld ist additiv (optional, Vorgabe aus); ein Plugin, das es nicht kennt, ignoriert es und setzt überall zurück.
 *
 *  @example
 *  isPseudonymizerApi({ version: 1, status() {}, transform() {}, restore() {}, containsPlaceholder() {} }); // true */
export const PSEUDONYMIZER_PLUGIN_ID = "pseudonymizer";
export const PSEUDONYMIZER_API_VERSION = 1;

export interface ApiError { error: "not-ready" | "locked" | "cancelled" | "deferred" | "invalid-input" | "storage-failed"; message: string }

/** `noSpace`: Der Wert verträgt kein Leerzeichen (eine Eigenschaft wie `tags`). Gilt nur zusammen mit `TransformRequest.acceptStuck`; dann bleibt darin ein Fund, der an einem Wort klebt, stehen und steht in `TransformResult.stuck`. */
export interface TransformPart { id: string; kind: "text" | "line" | "filename"; value: string; noSpace?: boolean }
export interface TransformEntity { name?: string; email?: string }

export interface TransformRequest {
  caller: string;            // Plugin-ID des Aufrufers (Selbstauskunft)
  documentKey: string;       // stabiler Schlüssel des Dokuments, bei mailstone die Message-ID
  interactive: boolean;      // false: nie ein Fenster öffnen
  title?: string;            // Überschrift des Prüffensters
  parts: TransformPart[];    // die Textteile; der Aufrufer vergibt die ids
  entities?: TransformEntity[]; // bekannte Paare, etwa aus dem Mail-Kopf
  keep?: string[];           // Werte, die nie ersetzt werden (eigene Identitäten, Vorgangs-Token)
  /** Der Aufrufer liest `TransformResult.stuck` und sagt der Person, dass dort noch Klartext steht. Ohne das Feld bleibt nichts ungesagt stehen: Auch dort wird ersetzt, und wo das nicht geht, kommt `deferred`.
   *  Wer die Teile ungelesen übernimmt (eine Notiz schreibt, Text hinausgibt), lässt es weg. */
  acceptStuck?: boolean;
  /** Neben einen Wert, der an einem Wort klebt (`DE89…00BIC`), darf ein Leerzeichen kommen (im Dateinamen ein Bindestrich), damit `restore` den Platzhalter wiederfindet; `spaced` nennt die Stellen. Für Text, den
   *  jemand im Vault liest. Ohne das Feld kommt nie ein Zeichen dazu, der Platzhalter klebt dann wie der Wert vorher: richtig für Text, der zeichengleich zu seiner Quelle zurückgeht (ein Eintrag am
   *  Kalenderserver); auch Unterstriche um den Wert bleiben, sonst macht das Plugin sie zu Sternchen. Eine Stelle bleibt dann ungesagt Klartext: Folgt dem Wert `_2` bis `_99` (nach einem Namen auch ein Feldwort,
   *  `Erika Muster_Mail`), läse sich der Platzhalter als ein anderer, und der Rückweg setzte einen falschen Wert ein.
   *  Mit und ohne das Feld ungesagt Klartext bleibt ein Name, den ein Unterstrich mit einem Wort verbindet (`Team_Erika Muster`, `Erika Muster_alt`): Er gilt nicht als Fund. Klebende Platzhalter findet `restore` nicht, die setzt ein solcher Aufrufer selbst zurück (Vorbild: `revealGlued` in calendar-notes, `core/sync/execute.ts`). */
  acceptSpaced?: boolean;
}

/** Wo ein Fund stehen bleibt, weil er an einem Wort klebt und ein Leerzeichen dort etwas zerbräche: ein Teil mit `noSpace`, ein Mail-Link, eine Fußnotenmarke, eine Mail-Adresse. */
export type StuckPlace = "property" | "link" | "footnote" | "address";

/** `spaced`: je Stelle der Teil und der Platzhalter, neben dem ein Leerzeichen dazukam (im Dateinamen ein Bindestrich), weil der Wert an einem Wort klebte; nur auf Anfrage (`TransformRequest.acceptSpaced`), `restore` nimmt es nicht zurück.
 *  `stuck`: wo ein Fund deshalb stehen bleibt, je Art einmal, ebenso nur auf Anfrage (`TransformRequest.acceptStuck`). Beide fehlen, wenn es nichts gibt. */
export interface TransformResult { parts: { id: string; value: string }[]; entities: TransformEntity[]; applied: number; spaced?: { id: string; placeholder: string }[]; stuck?: StuckPlace[];
  /** Mitgegebene Werte (`entity`: Stelle in `TransformRequest.entities`), die nach dem Ersetzen noch im Teil `id` stehen, auch ohne Randzeichen oder Zusatz in Klammern (`Erika Muster (Vertrieb)`), ab zwei Wörtern auch im Genitiv oder in einer
   *  Zusammensetzung (`Erika Muster-Team`), und auch dort, wo nie ersetzt wird (Code, Link-Ziele, Tags). Was die Person behalten will (`keep`, Ausnahmeliste, „hier lassen“), steht nicht darin. Wer nichts im Klartext hinausgeben darf, hält hier an.
   *  Mit `entities` ist das Feld immer da, leer heißt geprüft; fehlt es trotzdem, hat eine ältere Version des Plugins nicht geprüft. */
  remaining?: { id: string; entity: number }[] }
export interface RestoreResult { text: string; restored: number; unknown: string[]; forgotten: string[] }

/** Optionen von `restore`. `skipAddressesAndCode`: Platzhalter in Link-Zielen, Bild-URLs, Code und den übrigen Stellen stehen lassen, an denen `transform` nicht ersetzt (Vertragskopf, „Grenze von `restore`“). Ohne Angabe: überall. */
export interface RestoreOptions { caller: string; skipAddressesAndCode?: boolean }

export interface PseudonymizerApi {
  version: 1;
  /** `showPlaintext`: der Schalter „Klartext zeigen“ dieses Geräts (additiv zu v1). Wer selbst rendert, setzt nur bei `true` zurück; fehlt das Feld (ältere Plugin-Version), bleiben die Platzhalter stehen. */
  status(): { state: "ready" | "locked" | "not-set-up"; showPlaintext?: boolean };
  transform(req: TransformRequest): Promise<TransformResult | ApiError>;
  restore(text: string, opts: RestoreOptions): RestoreResult | ApiError;
  containsPlaceholder(text: string): boolean;
}

const METHODS = ["status", "transform", "restore", "containsPlaceholder"] as const;

/** Was der Pseudonymizer zeigt, solange er seine Einstellungen nicht gelesen hat (`waitingApi` in `external-settings`). Er meldet sich als bereit und lehnt jede Anfrage mit `not-ready` ab: der Aufrufer wartet dann. Meldete er sich als nicht
 *  eingerichtet oder fehlte er, gäbe „Wenn verfügbar“ den Klartext hinaus, obwohl das Plugin eingeschaltet und eingerichtet ist. Text ohne Platzhalter geht beim Zurücksetzen durch, da gibt es nichts aufzulösen. */
export function waitingPseudonymizer(message: () => string): PseudonymizerApi {
  const notReady = (): ApiError => ({ error: "not-ready", message: message() });
  const containsPlaceholder = (text: string): boolean => findPlaceholders(text).length > 0;
  return {
    version: 1,
    status: () => ({ state: "ready", showPlaintext: false }),
    transform: () => Promise.resolve(notReady()),
    restore: (text) => (containsPlaceholder(text) ? notReady() : { text, restored: 0, unknown: [], forgotten: [] }),
    containsPlaceholder,
  };
}

/** Form-Prüfung statt Vertrauen: ein Fremdplugin bekommt kein TS-Vertrauen geschenkt. */
export function isPseudonymizerApi(x: unknown): x is PseudonymizerApi {
  if (x === null || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  if (o.version !== PSEUDONYMIZER_API_VERSION) return false;
  return METHODS.every((m) => typeof o[m] === "function");
}

/** Ein Name für `TransformEntity`, so wie die Suche des Plugins ihn finden kann: Bis 0.7 beginnt sie nur an einem Buchstaben, einer Ziffer oder `_` und hält nur an Buchstabe, Ziffer oder Punkt. `'Anna Muster'` (so
 *  schreibt Outlook), `Anna Muster (Vertrieb)` oder ein Emoji dahinter blieben deshalb im Klartext stehen, obwohl die Person die Rückfrage bestätigt hatte. Die Zeichen am Rand bleiben im Text neben dem Platzhalter.
 *  Leer, wenn nichts übrig bleibt. */
export const findableName = (name: string): string =>
  /[\p{L}\p{N}_](?:[^]*(?:\.|[\p{L}\p{N}](?:(?![\uFE0E\uFE0F\u20E3])\p{M})*))?/u.exec(name)?.[0] ?? "";
