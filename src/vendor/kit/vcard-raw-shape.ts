// vendored from obsidian-kit@0.164.7, src/pure/vcard-raw-shape.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Rohtext von vCard und iCalendar vor und nach dem Pseudonymisieren (Welle 48, p-cal; Erstverbraucher calendar-notes). Obsidian-frei und ohne Vault-Annahme: Kandidat für code-kit, sobald dort ein Tag ansteht.
//
// Gegliederte Anschrift im Rohtext: `ADR:;;Straße;Ort;;PLZ;` trägt Ort und Postleitzahl durch Semikolon getrennt, und die Erkennung des Pseudonymizers findet sie nur zusammen im
// Fließtext („10115 Berlin“). Vor der Erkennung setzt `shapeAdr` PLZ und Ort zu „PLZ Ort“ im Ortsfeld zusammen und markiert das PLZ-Feld mit `ADR_MARK`; nach dem Zurücksetzen teilt `unshapeAdr` das
// Ortsfeld am ersten Leerzeichen wieder auf. Beides ist verlustfrei, solange die PLZ kein Leerzeichen trägt und `ADR_MARK` im Text sonst nicht vorkommt; sonst bleibt die Zeile, wie sie ist (Rest bleibt
// stehen, wird nicht still falsch). Escape-bewusst: `\;` trennt nicht. Kein Lookbehind (iOS Safari vor 16.4).

/** Zeilenfaltung (RFC 5545/6350) aufheben: ein Wert, der über eine Faltung läuft, bliebe sonst für eine Erkennung unlesbar. */
export const unfoldLines = (raw: string): string => raw.replace(/\r?\n[ \t]/g, "");

/** Markierung im PLZ-Feld einer zusammengesetzten Anschrift (BROKEN BAR, kommt in Anschriften nicht vor). */
export const ADR_MARK = "\u00a6";

const ADR_LINE = /^((?:[A-Za-z0-9-]+\.)?ADR(?:;[^:\r\n]*)?:)(.*)$/i;
const CITY = 3;
const ZIP = 5;

/** Teilt an unmaskierten Semikolons. */
function splitFields(value: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value.charAt(i);
    if (ch === "\\" && i + 1 < value.length) { cur += ch + value.charAt(i + 1); i++; continue; }
    if (ch === ";") { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

function mapAdrLines(raw: string, fn: (fields: string[]) => string[] | null): string {
  // Zeilenenden bleiben, wie sie sind (CRLF oder nur LF: Server liefern beides, gemessen mit Radicale).
  return raw.split(/(\r?\n)/).map((line, at) => {
    if (at % 2 === 1) return line;
    const m = ADR_LINE.exec(line);
    if (!m) return line;
    const fields = splitFields(m[2] ?? "");
    if (fields.length <= ZIP) return line;
    const next = fn(fields);
    return next === null ? line : `${m[1] ?? ""}${next.join(";")}`;
  }).join("");
}

/** PLZ und Ort zu „PLZ Ort“ zusammensetzen (nur bei beiden gefüllt, PLZ ohne Leerzeichen). Erwartet entfalteten Text (CRLF oder LF). */
export function shapeAdr(raw: string): string {
  if (raw.includes(ADR_MARK)) return raw;
  return mapAdrLines(raw, (f) => {
    const zip = f[ZIP] ?? "";
    const city = f[CITY] ?? "";
    if (zip === "" || city === "" || /\s/.test(zip)) return null;
    const next = [...f];
    next[CITY] = `${zip} ${city}`;
    next[ZIP] = ADR_MARK;
    return next;
  });
}

/** Gegenstück zu `shapeAdr`, auf dem zurückgesetzten Text. */
export function unshapeAdr(text: string): string {
  if (!text.includes(ADR_MARK)) return text;
  return mapAdrLines(text, (f) => {
    if (f[ZIP] !== ADR_MARK) return null;
    const joined = f[CITY] ?? "";
    const at = joined.indexOf(" ");
    if (at <= 0) return null;
    const next = [...f];
    next[ZIP] = joined.slice(0, at);
    next[CITY] = joined.slice(at + 1);
    return next;
  });
}
