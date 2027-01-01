// vendored from obsidian-kit@0.178.0, src/pure/written-value.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Steht in der Notiz noch, was ein Programm dort geschrieben hat? Aus der App `calendar-notes` (Abgleich). Rein: kein `obsidian`-Import.
import { valueEquals, wikilinkPlainText, type FmValue } from "./frontmatter";
import { parseLinkTarget } from "./link-target";

const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::00(?:\.0+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const spelled = <T>(v: T): T | string => (typeof v === "string" ? v.replace(LOCAL_TIME, "$1T$2$3") : v);

/** Eine Telefonnummer ohne Anführungszeichen liest YAML als Zahl und verliert dabei Plus und führende Null. */
const sameNumber = (v: unknown, w: unknown): boolean => typeof v === "number" && typeof w === "string" && /^\+?\d+$/.test(w) && Number(w) === v;

const targetOf = (link: string): string => {
  const t = parseLinkTarget(link);
  return t === null ? "" : t.path.replace(/\.md$/, "") + t.subpath;
};

const nameOf = (link: string): string => targetOf(link).split("/").pop()!;

/** Dasselbe Ziel, ausgeschrieben, auf den Dateinamen gekürzt oder relativ (`../Personen/Kim`): von wo aus der Link zählt, ist hier nicht bekannt, deshalb gilt das Ende des Pfads ab einer Ordnergrenze. */
const pointsTo = (link: string, to: string): boolean => {
  const [l, t] = [targetOf(link), targetOf(to)];
  const rest = l.replace(/^(?:\.\.?\/)+/, "");
  return l === t || l === nameOf(to) || (rest !== l && (t === rest || t.endsWith(`/${rest}`)));
};

const isLink = (v: unknown): v is string => typeof v === "string" && v.startsWith("[[");

/** Zeigen zwei Werte dort, wo beide einen Link tragen, auf dasselbe? Ergänzt einen Vergleich, der einen Link nur am Anzeigetext misst; alles außer Link gegen Link lässt sie durch. */
export function linksAgree(a: unknown, b: unknown): boolean {
  const other = [b].flat();
  return [a].flat().every((v, n) => !isLink(v) || !isLink(other[n]) || pointsTo(v, other[n]));
}

/** Trägt ein Frontmatter-Feld (`current`, roh aus dem Cache) noch den geschriebenen Wert, nur in anderer Schreibung? Dazu zählen: Einzelwert statt Liste, eine Zeit ohne Sekunden oder mit
 *  Leerzeichen statt `T`, eine Nummer, die YAML als Zahl liest, und ein Link, den Obsidian beim Verschieben oder Umbenennen seines Ziels umgeschrieben hat.
 *  `renewed` ist derselbe Stand, wie ihn das Programm heute schriebe: dieselben Einträge, vielleicht mit neuen Zielen. Nur daran ist ein mitgezogener Link zu erkennen; zeigt er weder auf das
 *  alte noch auf das neue Ziel seines Eintrags (auch gekürzt auf den Dateinamen), hat jemand das Ziel selbst gesetzt. Fehlt `renewed`, zählt nur das alte. */
export function isWrittenValue(current: unknown, written: FmValue, renewed?: FmValue): boolean {
  const a: unknown[] = Array.isArray(current) ? current : [current];
  const b = [written].flat();
  const c = renewed === undefined ? [] : [renewed].flat();
  const renewedAt = (w: string, n: number): unknown => {
    if (c.length === b.length) return c[n];
    const named = c.filter((x) => typeof x === "string" && wikilinkPlainText(x) === wikilinkPlainText(w));
    return named.length === 1 ? named[0] : undefined;
  };
  const sameLink = (v: unknown, w: unknown, n: number): boolean => {
    if (!isLink(v) || !isLink(w)) return false;
    // Beim Umbenennen zieht Obsidian auch den Anzeigetext mit, wenn er der alte Dateiname war. Das alte Ziel gibt es dann nicht mehr.
    if (wikilinkPlainText(v) !== wikilinkPlainText(w)) return wikilinkPlainText(w) === nameOf(w) && !c.some((x) => isLink(x) && targetOf(x) === targetOf(w)) && c.some((x) => isLink(x) && wikilinkPlainText(v) === nameOf(x) && pointsTo(v, x));
    const now = renewedAt(w, n);
    return pointsTo(v, w) || (isLink(now) && pointsTo(v, now));
  };
  const same = (v: unknown, w: FmValue | undefined): boolean => w !== undefined && (typeof v === "string" || typeof v === "number" || typeof v === "boolean") && valueEquals(spelled(v), spelled(w));
  return a.length === b.length && a.every((v, n) => same(v, b[n]) || sameNumber(v, b[n]) || sameLink(v, b[n], n));
}
