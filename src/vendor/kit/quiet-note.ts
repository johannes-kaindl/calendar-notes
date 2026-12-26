// vendored from obsidian-kit@0.171.2, src/pure/quiet-note.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** `quietMarkdown` für einen Text, der eine Notiz ergibt oder ersetzt, samt ihrem Kopf (Frontmatter).
 *
 *  `quietMarkdown` liest den Text, wie er dasteht. Im Kopf zählt aber der gelesene Wert, und YAML kennt für jedes Zeichen mehrere Schreibweisen. Bringt ein fremder Text einen Kopf mit (die Antwort eines Modells beginnt mit
 *  `---`), gehen dessen Felder deshalb zusätzlich durch `quietHead`. Was schon genauso in der eigenen Notiz stand, bleibt, wie es war. Rein, ein zweiter Durchgang ändert nichts.
 *
 *  `parse`: in Obsidian `parseYaml`, derselbe Leser, der die Notiz später liest. */
import { locateFrontmatter, splitFrontmatter } from "./frontmatter";
import { quietMarkdown, quietNewMarks } from "./quiet-code";
import { entriesOf, isEscapedField, quietHead, quietNewValue, quietValue, type ParseYaml } from "./quiet-marks";
import { openCommand, originOf, quietPlaced, type Around } from "./quiet-places";

/** Die Felder im Kopf, `null`, wenn YAML ihn nicht liest. */
export function noteFields(note: string, parse: ParseYaml): Record<string, unknown> | null {
  const span = locateFrontmatter(note, { lenientClose: true });
  if (span === null) return {};
  try {
    const fields = parse(`${span.raw}\n`);
    return typeof fields === "object" && fields !== null && !Array.isArray(fields) ? (fields as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Die Namen der Felder, die in `was` fehlten oder etwas anderes sagten. Liest YAML den Kopf nicht, dann alle, wie sie am Zeilenanfang stehen. */
function newFields(note: string, was: string, parse: ParseYaml): string[] {
  const fields = noteFields(note, parse);
  if (fields === null) return [...(locateFrontmatter(note, { lenientClose: true })?.raw ?? "").matchAll(/^["']?([^\s#"'][^:\r\n]*?)["']?[ \t]*:/gm)].map((m) => m[1] ?? "");
  const own = noteFields(was, parse) ?? {};
  return Object.keys(fields).filter((key) => !Object.hasOwn(own, key) || JSON.stringify(own[key]) !== JSON.stringify(fields[key]));
}

/** Der Rohtext des Kopfs, leer ohne einen. */
const rawHead = (note: string): string => locateFrontmatter(note, { lenientClose: true })?.raw ?? "";

/** Der alte Wert eines Felds, auch wenn sein Name jetzt anders groß geschrieben ist. */
function oldValue(own: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(own, key) ? own[key] : Object.entries(own).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1];
}

/** Wie der Wert eines Felds aussieht, das ein fremder Text in der Notiz `was` neu gesetzt oder geändert hat: Was darin schon stand, bleibt. */
function newValue(was: string, parse: ParseYaml): (key: string, value: unknown) => unknown {
  const own = noteFields(was, parse), head = rawHead(was);
  // Liest YAML den alten Kopf nicht, zählt sein Rohtext: Ein Befehl, der dort im Wortlaut stand, ist eigen.
  return (key, value) => quietNewValue(value, own === null ? head : oldValue(own, key), head);
}

/** Ein Kopf, den YAML nicht liest (oft erst nach dem Lauf der Vorlage). Offen steht darin nur noch Eigenes. Ein neuer Eintrag kann `<%` aber umschreiben, und wer den Kopf später repariert, hätte es im Wert. */
function quietUnread(note: string, was: string): string {
  const span = locateFrontmatter(note, { lenientClose: true });
  if (span === null || !span.raw.includes("\\")) return note;
  const own = new Set(entriesOf(rawHead(was)).map((entry) => entry.trimEnd()));
  const head = entriesOf(`${span.raw}\n`).map((entry) => (own.has(entry.trimEnd()) ? entry : quietMarkdown(plainEscapes(entry)))).join("").slice(0, -1);
  return span.open + head + span.close + note.slice(span.bodyFrom);
}

/** Jeder Rückstrich steht für sich selbst (außer vor Anführungszeichen und Rückstrich): Der Wert ist der Text, wie er dasteht. */
const plainEscapes = (yaml: string): string => yaml.replace(/\\[^]?/g, (escape) => (/["\\]$/.test(escape.slice(1)) ? escape : `\\${escape}`));

/** Fremder Text, der `current` ersetzt (`""` für eine neue Notiz), als ganze Notiz oder mit `around` als Stück davon (eine Markierung).
 *
 *  Eine eigene Abfrage oder ein eigener Befehl bleibt, wenn er wörtlich schon dastand oder an seinem alten Ort steht und bis zu seinem Schluss unverändert ist (`quietPlaced`). */
export function quietNote(text: string, current: string, parse: ParseYaml, around: Around = { before: "", after: "" }): string {
  const { before, after } = around;
  const was = before + current + after;
  const quiet = quietPlaced(text, current, originOf(current, text), { around });
  const note = before + quiet + after;
  const span = locateFrontmatter(note, { lenientClose: true });
  if (span === null) return quiet;
  const own = current === "" && before === "" ? undefined : newValue(was, parse);
  if (own !== undefined && noteFields(note, parse) === null) {
    const unread = quietUnread(note, was);
    return unread.length >= was.length - current.length && unread.startsWith(before) && unread.endsWith(after) ? unread.slice(before.length, unread.length - after.length) : quiet;
  }
  const headed = quietHead(note, newFields(note, was, parse), parse, own);
  const inPlace = headed.length >= before.length + after.length && headed.startsWith(before) && headed.endsWith(after);
  const fields = noteFields(headed, parse) ?? {}, asText = own ?? ((_key: string, value: unknown): unknown => quietValue(value));
  const isText = newFields(headed, was, parse).every((key) => JSON.stringify(asText(key, fields[key])) === JSON.stringify(fields[key]));
  if (inPlace && isText) return headed.slice(before.length, headed.length - after.length);
  // Die Markierung schneidet ein Feld an, umschreiben ließe es sich nur samt dem Text davor oder dahinter. Oder `quietHead` hat eine Schreibweise nicht erkannt. Dann gilt jeder Rückstrich im Kopf als Text, und der Wert ist,
  // was dasteht. Der Text unter dem Kopf bleibt.
  const head = Math.max(0, span.bodyFrom - before.length);
  const plain = plainEscapes(quiet.slice(0, head)) + quiet.slice(head);
  return plain === quiet ? quiet : quietNote(plain, current, parse, around);
}

/** `text` mit der Frontmatter von `current` davor: der Kopf bleibt, gelesen wird nur der Body. Beginnt er nicht mit ihr, ist er eine Notiz für sich (`quietNote`).
 *
 *  Gedacht für `AcceptSpec.settle` (`obsidian/panel-accept`): Nimmt jemand nur einen Teil eines Vorschlags an, kann ein Codeblock in dem Gemisch aus alten und neuen Zeilen anders beginnen als im Vorschlag. */
export function quietNoteBody(text: string, current: string, parse: ParseYaml): string {
  const { head } = splitFrontmatter(current);
  if (head === "" || !text.startsWith(head)) return quietNote(text, current, parse);
  const was = current.slice(head.length), body = text.slice(head.length);
  return head + quietPlaced(body, was, originOf(was, body), { around: { before: openCommand(head), after: "" } });
}

const MARK = "<%";
/** `<%` im Rohtext eines Kopfs, je bis zum nächsten `%>` oder Zeilenende. */
const RAW_MARKS = /<%(?:(?!%>)[^\n])*(?:%>)?/g;
/** Dieselbe Stelle in einer anderen Schreibweise von YAML (`\"`, `''`). */
const bare = (raw: string): string => raw.replace(/\\(?=")|'(?=')/g, "");

/** `quietNewMarks` für eine ganze Notiz: Nur ein neues `<%` wird Text, Abfragen im Text darunter bleiben. Für den Text eines Plugins, in dem eigene Abfragen stehen können.
 *
 *  Im Kopf bekommen die neuen und geänderten Felder das Zeichen im Wert (`quietHead`); wer sie wieder liest, nimmt `unquietValue`. Bis 0.171.1 stand es nicht im Wert, und diese Schreibweise geht verloren, wenn jemand den
 *  Kopf neu schreibt. Ein Feld, das so geschützt war und jetzt mit demselben Wert offen dasteht, wird deshalb wieder geschützt. */
export function quietNoteMarks(text: string, current: string, parse: ParseYaml): string {
  const old = locateFrontmatter(current, { lenientClose: true }), now = locateFrontmatter(text, { lenientClose: true });
  let note = text;
  if (now !== null && now.raw !== old?.raw) {
    const was = noteFields(current, parse) ?? {}, is = noteFields(text, parse) ?? {};
    const reopened = (key: string): boolean => isEscapedField(current, key, was[key], parse) && !isEscapedField(text, key, is[key], parse);
    note = quietHead(text, Object.keys(is).filter((key) => !Object.hasOwn(was, key) || JSON.stringify(was[key]) !== JSON.stringify(is[key]) || reopened(key)), parse, newValue(current, parse));
  }
  const from = locateFrontmatter(note, { lenientClose: true })?.bodyFrom ?? 0, oldFrom = old?.bodyFrom ?? 0;
  // Nach `quietHead` steht im Kopf nur noch, was kein Wert ist (Kommentar, Name eines Felds) oder schon vorher so dastand.
  const own = new Set((current.slice(0, oldFrom).match(RAW_MARKS) ?? []).map(bare));
  const head = note.slice(0, from).replace(RAW_MARKS, (raw) => (own.has(bare(raw)) ? raw : raw.replaceAll(MARK, "<\u2060%")));
  return head + quietNewMarks(note.slice(from), current.slice(oldFrom));
}
