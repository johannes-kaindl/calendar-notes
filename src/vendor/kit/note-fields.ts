// vendored from obsidian-kit@0.171.1, src/pure/note-fields.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Frontmatter-Werte einer Notiz als eine Zeile Text: für ein Werkzeug, das viele Notizen mit wenigen Feldern auflistet (`list_notes` in koda-agent, `filter_notes` in
 *  vault-retrieval). Der Filter dazu ist `pure/note-where`. Herkunft: koda-agent `core/tools/list.ts` (Welle 50, BR-13), unverändert gehoben; das Ordner-Listing selbst bleibt dort. */
import { clipWithin } from "../code-kit/text-clip";

/** NFC fuer Dateinamen, Pfadlisten und Feldwerte: macOS liefert Namen als NFD von der Platte, ein Modell schreibt NFC. Nur fuer den Vergleich, ausgegeben
 *  wird der Originalpfad. Ein Ordnerstring geht durch `canonVaultDir` (`pure/vault-path`: NFC plus Slash-Rauschen). */
export const nf = (s: string): string => s.normalize("NFC");

/** Ab wann ein Feldwert gekuerzt wird. Eine Zeile soll eine Zeile bleiben: der Nutzen
 *  dieses Werkzeugs ist die Uebersicht, nicht der Volltext — dafuer gibt es read_note. */
const VALUE_MAX = 120;

/** Ein Frontmatter-Wert als eine Zeile Text. `—` steht fuer „nicht gesetzt": ein leeres
 *  Feld und ein fehlendes Feld sind fuer die Uebersicht dasselbe, und ein sichtbarer
 *  Platzhalter ist ehrlicher als eine leere Spalte, die man fuer einen Formatfehler haelt. */
export function formatFieldValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (Array.isArray(v)) {
    const joined = v.map((x) => (typeof x === "object" && x !== null ? "{…}" : String(x))).join(", ");
    return joined.trim() === "" ? "—" : clipWithin(collapse(joined), VALUE_MAX);
  }
  // Positive Typprüfungen statt einer Ausschluss-Kette: `typeof v === "object"` würde
  // `unknown` fürs TS-Narrowing auf `{}` reduzieren statt auf eine String(...)-taugliche
  // Union — das brächte hier denselben Stringify-Verdacht zurück, den die Prüfung
  // eigentlich ausschließen soll.
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean"
    || typeof v === "bigint" || typeof v === "symbol") {
    const s = collapse(String(v));
    return s === "" ? "—" : clipWithin(s, VALUE_MAX);
  }
  // Alles, was kein Skalar und kein Array ist — Objekte ebenso wie Funktionen —, wird zum
  // Platzhalter `{…}`. Aus `metadataCache` kommt praktisch nie eine Funktion, aber die
  // Regel ist bewusst am Fall, nicht am Typ: eine Übersichtszeile zeigt Werte, keine
  // Strukturen, und Funktionsquelltext waere eine Struktur, kein Wert.
  return "{…}";
}

/** Jeder Leerraum-Lauf mit einem Zeilenumbruch wird ein Leerzeichen, Läufe ohne bleiben. Frühere Fassung war ein Regex aus Leerraum, optionalem Wagenrücklauf, Zeilenumbruch, Leerraum: auf einem langen Lauf ohne Zeilenumbruch
 *  griff jede Startposition den ganzen Rest des Laufs und lief zurück (quadratisch, 50 000 Zeichen rund 2 s); der Fuzz in `tests/linear-fuzz.test.ts` fand es. */
function collapse(s: string): string {
  return s.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run)).trim();
}

/** Genau die angeforderten Felder, in der angeforderten Reihenfolge. Kein erratener
 *  Default-Satz: welche Felder zaehlen, weiss der Vault, nicht das Plugin. */
export function pickFields(fm: Record<string, unknown> | null, fields: string[]): Record<string, string> {
  // `Object.create(null)` statt `{}`: ein Objekt ohne Prototyp hat keinen geerbten
  // `__proto__`-Setter, den eine Zuweisung ausloesen koennte. Ohne das ist
  // `out["__proto__"] = "…"` bei einem String-Wert ein stiller No-op — keine Ausnahme,
  // kein Own-Property, `Object.entries(out)` sieht die Zeile nie. (Vorher stand hier
  // `Object.defineProperty` je Feld; das tat dasselbe, nur umstaendlicher.)
  const out = Object.create(null) as Record<string, string>;
  for (const f of fields) {
    // hasOwnProperty statt `fm[f]` direkt: sonst liefert `fields: ["toString"]` den
    // geerbten Object.prototype.toString statt „—".
    const has = fm !== null && Object.prototype.hasOwnProperty.call(fm, f);
    out[f] = formatFieldValue(has ? fm[f] : undefined);
  }
  return out;
}

/** Ein Pfad oder Feldwert, der die Struktur der Zeile selbst enthaelt (` · ` als
 *  Spaltentrenner, `=` zwischen Feld und Wert), wird in Anfuehrungszeichen gesetzt —
 *  sonst kann ein Leser die Zeile `a.md · titel=Alpha · Beta` nicht von einer mit zwei
 *  Feldern unterscheiden. Innere Anfuehrungszeichen werden nach CSV-Art verdoppelt.
 *  Bewusst KEIN Ersetzen der Zeichen im Wert: der Wert soll wahr bleiben. */
export function cell(s: string): string {
  return /[·=]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
