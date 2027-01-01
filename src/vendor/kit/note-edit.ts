// vendored from obsidian-kit@0.178.0, src/pure/note-edit.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Herkunft: vault-rag `src/note_edit.ts` (Welle 34, Minion rag2; Wunsch ans Kit über das Bibliothek-Gate), aufgenommen in Welle 35. Gegenüber der Vorlage geändert, jeweils mit Grund:
// (1) Ergebnis mit `changed`, `via`, `persisted` und dem gefangenen Fehler (Z5), (2) ein Wurf von `decide` lehnt das Promise ab, auf beiden Wegen (Z6; die Vorlage meldete ihn auf dem
// Vault-Weg als `not-found`), (3) Optionen statt einer Zahl, mit einsetzbarem Zeitgeber, (4) `swapNote` vergleicht ohne BOM und mit `\r\n` als `\n` und schreibt in den Zeilenenden der Notiz
// zurück (S1, S2; die Vorlage meldete jede im Quellmodus offene CRLF-Notiz als geändert), (5) `swapNote` wirft nie und trennt `same` von `swapped` (S3), (6) die Differenzspanne trennt kein
// Surrogatpaar, (7) `readNoteText` wohnt hier statt privat in `panel-accept`.
//
// ## Was das Modul tut
//
// Eine Nutzernotiz atomar ändern, ohne Fenster zwischen Lesen und Schreiben. Kein `obsidian`-Import; die Ports (`WritePorts`, `EditorHandle` aus `block-writer`) liefert
// `obsidianWritePorts(app)`. Die Domänen-Annahme ist die Notiz in einem Vault mit möglichem Quell-Editor, deshalb liegt das Modul hier und nicht in code-kit.
//
// `editAtomic(ports, path, decide, opts?)`: Entscheidung UND neuer Text entstehen aus dem Stand, über den geschrieben wird.
// - **Quelle und Ziel sind dasselbe (Z2).** Ist die Notiz in einem Blatt im Quellmodus offen (`ports.editorFor(path)`), liest und schreibt `editAtomic` den Editor: ein ungespeicherter Stand zählt,
//   Strg+Z wirkt. Sonst geht es über `vault.process`. Enthält der Editortext ein `\r`, stimmen Editor-Offsets und Rohtext nicht sicher überein; dann bleibt es beim Weg über `vault.process`. (Im echten Obsidian ist der Zweig nicht erreicht: `getValue()` liefert LF, siehe „Gemessen“.)
// - **Ein Zug (Z1).** Auf dem Editorweg laufen `getValue`, `decide` und `replaceRange` ohne `await` hintereinander, auf dem Vault-Weg läuft `decide` im Callback von `vault.process`. Das
//   Gegenteil, Lesen, `await`, Schreiben, überschreibt, was in der Lücke getippt oder synchronisiert wurde.
// - **Entscheidung (Z3).** `decide(text)` liefert `{ outcome, next }`; `next: null` oder `next === text` schreibt nichts, `outcome` geht unverändert an den Aufrufer. `vault.process` darf den
//   Callback wiederholen: es zählt der letzte Aufruf, `decide` muss rein sein.
// - **Editorweg (Z4).** Ersetzt wird je Stück geänderter Zeilen nur, worin sich alter und neuer Text unterscheiden, alles in einem Zug (`replaceDiff` in `editor-write`; ein Undo-Schritt, Schreibmarke und Auswahl dazwischen
//   bleiben). Kein Stück reißt ein Surrogatpaar auseinander.
// - **Ergebnis (Z5).** `{ kind: "done", outcome, changed, via, persisted }` oder `{ kind: "error", reason: "not-found" | "busy" | "write-failed", error }`. `not-found`: `process` warf, bevor `decide` lief.
//   `write-failed`: `decide` lief, das Schreiben warf.
// - **Wurf in `decide` (Z6)** ist ein Programmierfehler: Das Promise wird abgelehnt, nichts geschrieben, auf beiden Wegen gleich. **Sonst wirft `editAtomic` nie (Z8).**
// - **Warten auf die Platte (Z7).** Nach einem Schreiben über den Editor wartet `editAtomic` bis zu `persistWaitMs` (Standard 3000), dass `ports.vault.read(path)` `next` liefert; Obsidian speichert den
//   Editor erst nach rund 2 s, und wer danach von der Platte liest (Plugin-API, Smoke), sähe sonst den alten Stand. `persisted` sagt, ob das, was dieser Aufruf
//   geschrieben hat, auf der Platte steht; ohne Schreiben gibt es nichts zu warten. Reißt die Frist, bleibt es bei `done` (der Text steht im Editor). `persistWaitMs: 0` wartet nicht und liest nicht
//   (`persisted` falsch). Verglichen wird ohne BOM und mit `\r\n` als `\n`. Auf dem Vault-Weg und wenn nichts zu schreiben war, ist `persisted` wahr; bei einem Editor mit ungespeichertem Text und
//   `decide` ohne Schreiben also auch dann, wenn die Platte den Editortext (noch) nicht trägt.
//   Die Frist zählt die Wartezeit in Schritten zu 50 ms (die Lesezeit kommt dazu); der Zeitgeber ist über `opts.sleep` einsetzbar, damit kein Test echte Zeit braucht.
//
// - **Warten auf die Ansicht (Z9, 0.170.0).** Beim Notizwechsel sichert Obsidian erst die alte Notiz und leert dann den Editor; `view.file` nennt sie so lange noch. Wer dann in den Editor oder mit
//   `vault.process` schreibt, verliert die Änderung ohne Meldung, und mit einem zweiten Bereich kann die nächste Notiz geleert werden. Deshalb fragt `editAtomic` vor dem Schreiben `ports.settled(path)`:
//   `null` heißt ruhig, dann bleibt der Aufruf ein Zug wie bisher; sonst wartet er und fragt danach noch einmal. Kommt die Ansicht nicht zur Ruhe (höchstens 10 s je Warten), wird nichts geschrieben:
//   `{ kind: "error", reason: "busy", error: NoteBusyError }`, dessen Text die Notiz nennt, in der Sprache des Plugins. `readNoteText` wartet ebenso und wirft dann `NoteBusyError`.
// - **Sofort sichern (Z10, 0.170.0).** Nach dem Schreiben über den Editor sichert `ports.save` die Ansicht gleich, statt 2 s zu warten: So lädt ein zweiter Bereich den neuen Stand, bevor dort getippt
//   wird. `persisted` ist damit meist nach wenigen Millisekunden wahr. Bei `persistWaitMs: 0` läuft das Sichern, ohne dass der Aufruf darauf wartet.
//   **Wer Erfolg meldet, während etwas auf der Platte verschwunden sein soll (Klartext, eine Datei im Papierkorb), prüft `persisted`.**
// - **Nur UTF-8 (Z11, 0.171.0).** Eine Datei in einer anderen Kodierung (Latin-1, UTF-16) liest Obsidian mit Ersatzzeichen; jedes Schreiben legte sie statt der Umlaute auf die Platte. Trägt der Text ein
//   U+FFFD und will `decide` etwas ändern, sieht `ports.isUtf8` die Bytes an. Sind sie kein UTF-8, wird nichts geschrieben: `{ kind: "error", reason: "write-failed", error: NoteNotUtf8Error }`.
//   Ohne Ersatzzeichen, also fast immer, kostet das kein Lesen, und der Aufruf bleibt ein Zug.
// - **Vom Editor verworfen (Z12, 0.171.0).** Stehen die Eigenschaften als Block über dem Text (jede Einstellung außer „Quelltext“), verwirft Obsidian eine Änderung an ihnen ohne Meldung, wenn die
//   Schreibmarke danach nicht hinter ihrem alten Ende läge. Das trifft jedes Kürzen der Eigenschaften, solange die Marke am Anfang des Textes steht, also auch in einer eben geöffneten Notiz (gelesen und
//   gemessen in 1.16.2, Welle 50). Trägt der Editor nach dem Schreiben noch den alten Text, setzt `ports.setText` den neuen über die Ansicht, wie Obsidians eigenes Eigenschaften-Feld.
// - **Nur, was `decide` wollte (Z14, 0.171.0).** Bei „Intelligente Listen“ (ab Werk an) zählt Obsidian nach jeder Änderung die nummerierten Zeilen in und direkt hinter ihr neu: Aus „3. Oktober / 5. Oktober /
//   24. Dezember“ wurde „3. / 4. / 5.“, mit gemeldetem Erfolg (gemessen in 1.16.2, Welle 50). Der Editorweg schreibt deshalb mit dem Anlass `set`, wie Obsidian selbst, wenn es einen Text von der Platte in die Ansicht
//   setzt: Dann schreiben Obsidians eigene Filter (Listen, Eigenschaften, Tabellen) nicht mit; die fremder Plugins laufen weiter. Obsidian hält so eine Änderung für gesichert, deshalb folgt immer `ports.setText`,
//   das die Ansicht zum Sichern vormerkt. In einem Editor ohne Markdown-Blatt (Canvas-Karte) gibt es das nicht, dort sicherte niemand; da steht der Anlass `input.renumber`, der nur das Neuzählen abschaltet.
//   Ebenso, solange jemand in einer Tabellenzelle tippt: `set` schlösse sie, und was man weitertippt, käme nirgends an (`ports.inView`).
//   Trägt der Editor danach nicht genau den geplanten Text, ist das Ergebnis `write-failed` mit `NoteAlteredError`: Ein anderes Plugin hat mitgeschrieben (`changed`, die Notiz ist verändert) oder abgelehnt.
// - **Schreibmarke im geänderten Eigenschaften-Feld (Z13, 0.171.0).** Obsidian zeichnet ein Feld mit der Schreibmarke nicht neu und sichert beim Verlassen, was darin steht: Der alte Wert kam nach gemeldetem Erfolg
//   zurück, auch ohne Getipptes und genauso bei `vault.process` (gemessen in 1.16.2, Welle 50). `ports.leaveField` verlässt es vorher, der Schreiber beginnt von vorn, und `decide` sieht auch, was dort getippt war
//   und noch nicht bestätigt; `decide` kann also mehrmals laufen. Über den Editor nur, wenn sich genau dieses Feld ändert; ohne Editor (Lesemodus) jedes, weil `decide` dort erst im Schreiben rechnet.
//   **Grenzen:** Im Lesemodus kommt der alte Wert noch zurück, wenn jemand genau während des Schreibens in das Feld klickt; das Fenster ist so lang wie ein Schreibvorgang. Steht dort in einem anderen Feld Getipptes,
//   meldet `swapNote` `stale`, weil das Verlassen den Text übernimmt.
//   **Seitenleiste („Dateieigenschaften“):** Steht die Schreibmarke dort im geänderten Feld, wird nichts geschrieben (`busy` mit `NoteFieldError`, Port `heldField`). Verlassen hilft dort nicht: Die Ansicht sichert
//   über `vault.process` erst nach dem Neubeginn des Schreibers, und Getipptes ging verloren (gemessen in 1.16.2).
//   Die Ansicht zeigt den neuen Wert erst rund 14 ms nach dem Schreiben, nach einem Stillstand des Fensters später; wer das Feld vorher betritt, holt beim Verlassen den alten zurück (gemessen in 1.16.2: Klick bis
//   15 ms danach, bei Stillstand jeder Klick währenddessen). Der Aufruf wartet deshalb auf die Zeilen (Port `fieldsShown`, höchstens 50 Blicke im Abstand von 5 ms) und meldet dann `write-failed` mit
//   `NoteFieldRevertError`: Die Änderung ist geschrieben, das Feld kann sie zurücknehmen. Das ist kein `NoteBusyError`, denn wer den Befehl ungeprüft wiederholt, schreibt Angehängtes doppelt. Wer mit
//   `persistWaitMs: 0` schreibt, wartet auch hier nicht.
//
// `swapNote(ports, path, expected, next, opts?)`: Vergleichen und Tauschen. `next` wird nur geschrieben, wenn die Notiz im Zug des Schreibens noch `expected` trägt.
// - **Gleicher Stand (S1)** heißt: gleich nach Abzug eines führenden BOM und mit `\r\n` als `\n`. Adapter, Vault und Editor führen BOM und Zeilenenden verschieden; ein Editor liefert LF, die Platte
//   einer CRLF-Notiz nicht.
// - **Zeilenenden bleiben (S2).** Auf dem Vault-Weg wird `next` in den Zeilenenden des aktuellen Texts geschrieben (nur `\r\n` in der Notiz heißt CRLF), ein BOM der Notiz bleibt.
//   Auf dem Editorweg geht `next` mit LF und ohne BOM in den Editor, der beim Speichern entscheidet.
//   Trägt die Notiz beide Zeilenenden, behalten unveränderte Zeilen am Anfang und am Ende ihr eigenes (`keepLineEnds`), geänderte und neue bekommen das überwiegende (bei Gleichstand `\n`).
//   **Benannte Grenze:** Gemerkt wird nur ein gemeinsamer Anfang und Schluss. Zwischen zwei weit auseinanderliegenden Änderungen bekommt auch eine unberührte Zeile das überwiegende Ende; Text geht nicht verloren.
// - **Ergebnis (S3).** `swapped` (mit `via`, `persisted`), `same` (die Notiz trägt schon `next`, nichts geschrieben), `stale` (die Notiz hat sich geändert, nichts geschrieben) oder `error`. Wirft nie.
//
// `readNoteText(ports, path)`: liest aus der Quelle, über die `editAtomic` schreiben würde (offener Quell-Editor zuerst, sonst `vault.read`). **Regel für Aufrufer:** Wer einen Stand als `expected`
// festhält und später mit `swapNote` tauscht, liest ihn mit `readNoteText`, nicht mit `app.vault.read`; sonst vergleicht er die Platte mit dem Editor.
//
// ## Gemessen im echten Obsidian (Pilot `note-edit`, Welle 35; Obsidian 1.15.1, macOS, Desktop; zwei Läufe mit je 9 von 9 Punkten grün, die Werte zu Zeilenenden und zu Undo und Schreibmarke stammen aus dem zweiten, weil der erste dort eine Treiberlücke hatte; ungemessen: iOS, Windows, Linux, andere Obsidian-Versionen)
//
// - **Zeit bis zur Platte (P2):** Nach einem Schreiben über den Editor steht der Text nach 2036, 2038 und 2030 ms auf der Platte (Lauf davor: 2015, 2042, 2026 ms): Obsidian speichert den Editor nach rund 2 s, die Frist von 3000 ms trägt. `editor.undo()` stellt
//   den alten Text her (3 von 3 in beiden Läufen).
// - **Ungespeicherter Text (P3):** `decide` sieht den getippten, noch nicht gespeicherten Text, er bleibt erhalten, die Schreibmarke bleibt. **Gegenprobe ohne Kit-Code (P3 und P9):** `app.vault.process` auf eine Notiz mit ungespeichertem Editortext arbeitet auf dem Text der PLATTE; Obsidian
//   führt die ungespeicherte Eingabe danach nach Position in den neuen Stand ein. Hängt der Callback seinen Zusatz an die Stelle an, an der der Nutzer eben getippt hat (Ende der Notiz), hängt der Ausgang vom Takt ab: in P3 (Aufruf wenige Dutzend Millisekunden nach dem Tippen) stand das Getippte
//   vor dem Zusatz (`Anfang\nGETIPPT\nPROCESS`), in P9 (Lücke 100 ms und 600 ms, je 7 von 7 Läufen) dahinter: Zusatz `\nAnhang` an `Anfang\n` ergab `Anfang\n\nAnhangGETIPPT`. Der Text ging nie verloren, aber seine Reihenfolge ist verdreht, und `vault.process` hat den ungespeicherten Stand nie gesehen. Wo
//   `vault.process` an einer ANDEREN Stelle ändert, ist ungemessen. Das ist die Begründung des Editorwegs: Quelle und Ziel sind der Editorstand, nicht die Platte, die rund zwei Sekunden hinterherhinkt. Der Wert bleibt gemessen an einer Version (Obsidian 1.15.1), das Verhalten von `vault.process` ist undokumentiert.
//   Schreibmarke: bei `vault.process` und bei `editAtomic` gleich geblieben (P3).
// - **Undo-Abstand (P9):** `editor.undo()` nach `editAtomic` nimmt bei 100 ms Abstand zur Tastatureingabe die Änderung des Kits UND das Getippte zurück (3 von 3: Editor danach `Anfang\n` statt `Anfang\nGETIPPT`; die Änderung des Kits hängt sich an die Gruppe des Tippens), bei 600 ms (2 von 2) und 2000 ms (2 von 2)
//   nur die Änderung des Kits (Lücke gestempelt im Seitenkontext, 101 bis 102, 602 und 2002 ms). Wo zwischen 100 und 600 ms die Grenze liegt, ist nicht gemessen (die Gruppierung des Editorverlaufs, vermutlich eine Gruppenfrist von 500 ms, ist nicht untersucht). Ein Klick im Panel liegt in der Regel darüber. Bei
//   `vault.process` war der Zusatz in beiden Abständen ein eigener Schritt (7 von 7 und 2 von 2, Strg+Z nahm nur den Zusatz).
// - **Lesemodus (P4):** `editorFor` liefert dort `null`, der Vault-Weg schreibt, die Ansicht zeigt `next`.
// - **Zeilenenden (P5):** `getValue()` einer CRLF-Notiz liefert LF, nie ein `\r`: der `\r`-Zweig in `editAtomic` wird im echten Obsidian nicht erreicht. `swapNote` mit `expected` von der Platte (CRLF) und LF im Editor ergibt `swapped` über den Editor (der Fehler der vault-rag-Fassung
//   tritt nicht auf). **Obsidian speichert eine im Quellmodus offene CRLF-Notiz als LF, gleich ob der Nutzer tippt (gemessen: Tastatureingabe ohne Kit-Code, Platte danach LF) oder das Kit schreibt; geschlossene Notizen (Vault-Weg) behalten CRLF** (gemessen: `a\r\nB\r\nc\r\n`).
// - **Zwei Blätter (P6):** `editorFor` liefert das erste passende Blatt im Quellmodus; nach 1,5 s tragen beide Editoren und die Platte `next`.
// - **Änderung von außen (P7):** eine Notiz, die zwischen `readNoteText` und `swapNote` auf der Platte geändert wurde, ergibt `stale`, die Platte bleibt unverändert.
// - **Zwei Aufrufe ohne `await` dazwischen (P8):** beide Änderungen bleiben erhalten, auf dem Vault- und auf dem Editorweg. Auf dem Editorweg meldet der erste Aufruf `persisted: false` (die Platte trägt nie nur seinen Text, das spätere Schreiben überholt ihn, er wartet die volle Frist), der zweite `true`;
//   das ist gewollt: `persisted` sagt, ob das, was dieser Aufruf geschrieben hat, auf der Platte steht (Z7).
import type { EditorHandle, WritePorts } from "./block-writer";
import { FROM_DISK, KEEP_LISTS, replaceDiff } from "./editor-write";

const BOM = "\uFEFF";
const POLL_MS = 50;
const DEFAULT_PERSIST_WAIT_MS = 3000;

/** Was `decide` aus dem aktuellen Text macht: `next` = neuer Text oder `null` (nichts schreiben), `outcome` = was der Aufrufer zurückbekommt. */
export interface EditDecision<T> { outcome: T; next: string | null }

export interface EditOptions {
  /** Wie lange nach einem Schreiben über den Editor auf die Platte gewartet wird (Standard 3000 ms); 0 wartet und liest nicht. */
  persistWaitMs?: number;
  /** Zeitgeber für das Warten (Standard: ein `window`-Timer). Tests setzen einen ein, der keine echte Zeit braucht. */
  sleep?: (ms: number) => Promise<void>;
}

export type EditResult<T> =
  | { kind: "done"; outcome: T; changed: boolean; via: "editor" | "vault"; persisted: boolean }
  | { kind: "error"; reason: EditFailure; error: unknown };

/** `busy`: die Ansicht der Notiz kam nicht zur Ruhe, nichts geschrieben (`error` ist ein `NoteBusyError`). */
export type EditFailure = "not-found" | "busy" | "write-failed";

/** Obsidian lädt oder sichert die Notiz noch; es wurde nichts gelesen oder geschrieben. */
export class NoteBusyError extends Error {
  /** Der Code des CLI-Vertrags (`cliErrorOf` liest ihn an der Form): abgelehnt, nichts geschrieben. */
  readonly code = "refused";
  constructor(readonly path: string, message = `${path} is still being loaded or saved; nothing was written. Try again in a moment.`) {
    super(message);
    this.name = "NoteBusyError";
  }
}

/** In der Seitenleiste steht die Schreibmarke in dem Eigenschaften-Feld, das sich ändern soll; nichts geschrieben, sonst käme der alte Wert beim Verlassen zurück (Z13). Warten hilft nicht, die Person muss
 *  das Feld verlassen. */
export class NoteFieldError extends NoteBusyError {
  constructor(path: string, message = `The cursor is in a property of ${path} that would change; nothing was written. Leave it first, then try again.`) {
    super(path, message);
    this.name = "NoteFieldError";
  }
}

/** Geschrieben, aber in der Seitenleiste wurde ein geändertes Eigenschaften-Feld betreten, bevor dort der neue Wert stand (Z13): Beim Verlassen kann der alte zurückkommen. Kein `NoteBusyError` und ohne
 *  `code` `refused`: Die Notiz ist geändert. */
export class NoteFieldRevertError extends Error {
  constructor(readonly path: string, message = `${path} was changed, but a property in the sidebar was entered before it showed the new value, and leaving it can bring the old value back. Check the note before you try again, or something may be written twice.`) {
    super(message);
    this.name = "NoteFieldRevertError";
  }
}

/** Die Datei ist nicht in UTF-8 gespeichert; es wurde nichts geschrieben, sonst gingen ihre Umlaute verloren. */
export class NoteNotUtf8Error extends Error {
  /** Wie bei `NoteBusyError`. */
  readonly code = "refused";
  constructor(readonly path: string, message = `${path} is not saved as UTF-8; nothing was written, because its special characters would be lost.`) {
    super(message);
    this.name = "NoteNotUtf8Error";
  }
}

/** Nach dem Schreiben trägt der Editor nicht den geplanten Text (Z14). `changed`: Er trägt auch nicht mehr den alten, jemand hat mitgeschrieben; wer den Befehl dann wiederholt, schreibt Angehängtes doppelt. Sonst
 *  hat der Editor die Änderung abgelehnt, und die Notiz ist, wie sie war. */
export class NoteAlteredError extends Error {
  constructor(readonly path: string, readonly changed: boolean, message = changed
    ? `${path} was changed, but not as intended. Check the note, or undo the change.`
    : `${path} was not changed: the editor refused the change.`) {
    super(message);
    this.name = "NoteAlteredError";
  }
}

export type SwapResult =
  | { kind: "swapped"; via: "editor" | "vault"; persisted: boolean }
  | { kind: "same" }
  | { kind: "stale" }
  | { kind: "error"; reason: EditFailure; error: unknown };

/** Trägt der Editor `next`? Er führt jedes Zeilenende als `\n`, auch ein einzelnes `\r`. */
const carries = (editor: EditorHandle, next: string): boolean => plainNoteText(editor.getValue()) === plainNoteText(next).replace(/\r/g, "\n");

/** Vergleichsform eines Notiztexts: ohne führenden BOM, `\r\n` als `\n`. So führt ihn der Quell-Editor, und so speichert Obsidian eine dort offene Notiz. */
export function plainNoteText(text: string): string { return (text.startsWith(BOM) ? text.slice(1) : text).replace(/\r\n/g, "\n"); }

/** Gemischte Zeilenenden: Zeilen am unveränderten Anfang und Ende behalten ihr eigenes Ende, die übrigen bekommen das überwiegende (bei Gleichstand `\n`). `body` ist der alte Text ohne BOM, `target` der neue mit `\n`. */
function keepLineEnds(body: string, target: string): string {
  const raw = body.split("\n");
  const old = raw.map((l, i) => (i < raw.length - 1 && l.endsWith("\r") ? l.slice(0, -1) : l));
  const crlf = body.split("\r\n").length - 1;
  const main = crlf > raw.length - 1 - crlf ? "\r\n" : "\n";
  const endOf = (i: number): string => (i >= raw.length - 1 ? main : /\r$/.test(`${raw[i]}`) ? "\r\n" : "\n");
  const neu = target.split("\n");
  const max = Math.min(old.length, neu.length);
  let head = 0;
  while (head < max && old[head] === neu[head]) head++;
  let tail = 0;
  while (tail < max - head && old[old.length - 1 - tail] === neu[neu.length - 1 - tail]) tail++;
  return neu.map((l, i) => {
    if (i === neu.length - 1) return l;
    return l + (i < head ? endOf(i) : i >= neu.length - tail ? endOf(old.length - (neu.length - i)) : main);
  }).join("");
}

/** Was `swapNote` über `current` schreibt, wenn `next` kommen soll: in den Zeilenenden und mit dem BOM von `current` (S2); ein Editortext ist LF ohne BOM, dann kommt LF ohne BOM heraus.
 *  Trägt `current` beide Zeilenenden, bleiben unveränderte Zeilen an Anfang und Ende byte-gleich (`keepLineEnds`).
 *  Wer das Ergebnis eines Schreibens festhalten muss (Lauf vor dem Zurückholen), leitet es hieraus ab, statt die Datei danach zu lesen. */
export function swappedText(current: string, next: string): string {
  const target = plainNoteText(next);
  const bom = current.startsWith(BOM) ? BOM : "";
  const body = current.slice(bom.length);
  if (!body.includes("\r\n")) return bom + target;
  const lone = body.split("\n").length - body.split("\r\n").length;
  return bom + (lone === 0 ? target.replace(/\n/g, "\r\n") : keepLineEnds(body, target));
}

/** Derselbe Stand im Sinn von `swapNote` (S1): gleich nach Abzug eines führenden BOM und mit `\r\n` als `\n`. */
export function sameNoteText(a: string, b: string): boolean { return plainNoteText(a) === plainNoteText(b); }

/** Vorgabe für `opts.sleep`. */
export const defaultSleep = (ms: number): Promise<void> => new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });

/** So lange wird höchstens auf ein einzelnes Lesen oder Sichern gewartet (ms), wie in `note-settled`. */
const DISK_LIMIT_MS = 10_000;

/** `work`, aber nicht länger als die Frist: Antwortet die Platte nicht mehr (ein Netzlaufwerk, das weg ist), käme sonst nie eine Meldung, und ein Lauf über viele Notizen bliebe stehen. Dann wirft es; was
 *  begonnen hat, läuft weiter. Ohne Zeitgeber (Skripte, Tests in Node) gibt es keine Frist. */
export async function inTime<T>(work: Promise<T>): Promise<T> {
  if (typeof window === "undefined" || typeof window.setTimeout !== "function") return work;
  let timer = 0;
  const late = new Promise<never>((_resolve, reject) => { timer = window.setTimeout(() => { reject(new Error("the disk did not answer in time")); }, DISK_LIMIT_MS); });
  try { return await Promise.race([work, late]); } finally { window.clearTimeout(timer); }
}

/** Wartet, bis die Datei auf der Platte `next` trägt, höchstens `maxMs`. `true` = sie trägt es. */
async function waitPersisted(ports: WritePorts, path: string, next: string, maxMs: number, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  if (!(maxMs > 0)) return false;
  const want = plainNoteText(next);
  let waited = 0;
  for (;;) {
    try { if (plainNoteText(await inTime(ports.vault.read(path))) === want) return true; } catch { return false; }
    if (waited >= maxMs) return false;
    const step = Math.min(POLL_MS, maxMs - waited);
    try { await sleep(step); } catch { return false; }
    waited += step;
  }
}

/** Der Editor, über den geschrieben würde, samt seinem Text; `null`, wenn die Notiz nicht im Quellmodus offen ist oder der Text ein `\r` enthält (dann geht es über `vault.process`). */
function sourceEditor(ports: WritePorts, path: string): { editor: EditorHandle; text: string } | null {
  try {
    const editor = ports.editorFor(path);
    if (!editor) return null;
    const text = editor.getValue();
    return text.includes("\r") ? null : { editor, text };
  } catch {
    return null;
  }
}

/** So oft wird höchstens gewartet: Nach „ruhig“ kann der nächste Wechsel schon begonnen haben, deshalb fragt der Schreiber danach noch einmal. */
const SETTLE_ROUNDS = 5;

/** Das Warten auf eine beschäftigte Ansicht; `null` im Normalfall, dann bleibt der Aufruf bis zum Schreiben ein Zug. */
function settling(ports: WritePorts, path: string): Promise<boolean> | null {
  try { return ports.settled?.(path)?.catch(() => false) ?? null; } catch { return null; }
}

/** Verlässt ein Eigenschaften-Feld, das sich ändert (Z13). Ein Fehler zählt nicht: Dann bleibt es bei Obsidians Verhalten. */
function leaving(ports: WritePorts, path: string, before?: string, after?: string): boolean {
  try { return ports.leaveField?.(path, before, after) ?? false; } catch { return false; }
}

type Held = Extract<EditResult<never>, { kind: "error" }> | null;
const heldBy = (path: string, message: string | null): Held => (message === null ? null : { kind: "error", reason: "busy", error: new NoteFieldError(path, message) });

/** Hält die Seitenleiste ein Feld fest, das sich ändert (Z13)? Ein Fehler zählt nicht, wie bei `leaving`. */
function holding(ports: WritePorts, path: string, before: string, after: string): Held {
  try { return heldBy(path, ports.heldField?.(path, before, after) ?? null); } catch { return null; }
}

/** Unmittelbar vor dem Schreiben gerufen, danach abgewartet: Hat die Person ein geändertes Feld der Seitenleiste betreten, bevor dort der neue Wert stand (Z13)? `null`: Es gibt nichts abzuwarten. */
function catching(ports: WritePorts, path: string, before: string, after: string, wait: number): Promise<Held> | null {
  if (!(wait > 0)) return null;
  try { return ports.fieldsShown?.(path, before, after)?.then((message): Held => (message === null ? null : { kind: "error", reason: "write-failed", error: new NoteFieldRevertError(path, message) }), () => null) ?? null; } catch { return null; }
}

/** Sichert, was eben in den Editor geschrieben wurde. Wirft nie: Ob der Text auf der Platte steht, sagt danach das Lesen, einen Fehler meldet Obsidian selbst. Wartet höchstens die Frist von `inTime`. */
export async function saveNow(ports: WritePorts, path: string, editor: EditorHandle): Promise<void> {
  if (ports.save === undefined) return;
  try { await inTime(ports.save(path, editor)); } catch { /* siehe oben */ }
}

const busyError = (ports: WritePorts, path: string): NoteBusyError => new NoteBusyError(path, ports.busyText?.(path));

/** Ersatzzeichen im Text: Vielleicht ist die Datei nicht in UTF-8, vielleicht steht das Zeichen wirklich so da. Das sagen nur die Bytes. `null`: Es darf geschrieben werden. */
async function foreignBytes(ports: WritePorts, path: string): Promise<Extract<EditResult<never>, { kind: "error" }> | null> {
  try {
    if (await ports.isUtf8?.(path) !== false) return null;
  } catch (error) {
    return { kind: "error", reason: "write-failed", error };
  }
  return { kind: "error", reason: "write-failed", error: new NoteNotUtf8Error(path, ports.notUtf8Text?.(path)) };
}
const REPLACED = "\uFFFD";

/** Notiztext aus derselben Quelle, über die `editAtomic` schreiben würde: offener Quell-Editor (ungespeicherter Stand, LF), sonst die Platte. */
export async function readNoteText(ports: WritePorts, path: string): Promise<string> {
  for (let i = 0, busy = settling(ports, path); busy !== null; i++, busy = settling(ports, path)) if (i === SETTLE_ROUNDS || !(await busy)) throw busyError(ports, path);
  return sourceEditor(ports, path)?.text ?? (await ports.vault.read(path));
}

/** Ändert die Notiz `path` aus ihrem aktuellen Text, in einem Zug. Wirft nur, wenn `decide` wirft (Programmierfehler); jedes andere Scheitern ist ein `error`-Ergebnis. */
export async function editAtomic<T>(
  ports: WritePorts,
  path: string,
  decide: (text: string) => EditDecision<T>,
  opts: EditOptions = {},
): Promise<EditResult<T>> {
  return editIn(ports, path, decide, opts, ports.isUtf8 === undefined);
}

/** `utf8`: Die Bytes sind geprüft, oder niemand kann sie prüfen. Sonst fragt der erste Durchgang bei einem Ersatzzeichen nach und beginnt von vorn. */
async function editIn<T>(ports: WritePorts, path: string, decide: (text: string) => EditDecision<T>, opts: EditOptions, utf8: boolean): Promise<EditResult<T>> {
  for (let i = 0, busy = settling(ports, path); busy !== null; i++, busy = settling(ports, path)) {
    if (i === SETTLE_ROUNDS || !(await busy)) return { kind: "error", reason: "busy", error: busyError(ports, path) };
  }
  const source = sourceEditor(ports, path);
  // Ohne Editor rechnet `decide` erst im Schreiben: Welches Feld sich ändert, weiß vorher niemand.
  if (source === null && leaving(ports, path)) return editIn(ports, path, decide, opts, utf8);
  if (source) {
    // Ab hier bis `replaceRange` kein `await`: getValue (oben), decide und der Schreibzug sind ein Zug.
    const d = decide(source.text);
    if (d.next === null || d.next === source.text) return { kind: "done", outcome: d.outcome, changed: false, via: "editor", persisted: true };
    if (!utf8 && source.text.includes(REPLACED)) return (await foreignBytes(ports, path)) ?? editIn(ports, path, decide, opts, true);
    const held = holding(ports, path, source.text, d.next);
    if (held !== null) return held;
    if (leaving(ports, path, source.text, d.next)) return editIn(ports, path, decide, opts, utf8);
    const wait = opts.persistWaitMs ?? DEFAULT_PERSIST_WAIT_MS;
    const shown = catching(ports, path, source.text, d.next, wait);
    try {
      const inView = ports.setText !== undefined && ports.inView?.(path, source.editor) === true;
      replaceDiff(source.editor, source.text, d.next, inView ? FROM_DISK : KEEP_LISTS);
      if (inView || !carries(source.editor, d.next)) ports.setText?.(path, source.editor, d.next);
      if (!carries(source.editor, d.next)) {
        const changed = !carries(source.editor, source.text);
        return { kind: "error", reason: "write-failed", error: new NoteAlteredError(path, changed, ports.alteredText?.(path, changed)) };
      }
    } catch (error) { return { kind: "error", reason: "write-failed", error }; }
    const saved = saveNow(ports, path, source.editor);
    if (wait > 0) await saved;
    const persisted = await waitPersisted(ports, path, d.next, wait, opts.sleep ?? defaultSleep);
    const caught = shown === null ? null : await shown;
    if (caught !== null) return caught;
    return { kind: "done", outcome: d.outcome, changed: true, via: "editor", persisted };
  }
  // `vault.process` darf den Callback wiederholen: jeder Aufruf beginnt von vorn, es zählt der letzte.
  let decision: EditDecision<T> | null = null;
  let changed = false;
  let doubt = false;
  let held: Held = null;
  let shown: Promise<Held> | null = null;
  let thrown: { error: unknown } | null = null;
  try {
    await ports.vault.process(path, (current) => {
      decision = null;
      thrown = null;
      try {
        decision = decide(current);
      } catch (error) {
        thrown = { error };
        throw error;
      }
      changed = decision.next !== null && decision.next !== current;
      doubt = changed && !utf8 && current.includes(REPLACED);
      held = changed && decision.next !== null ? holding(ports, path, current, decision.next) : null;
      if (doubt || held !== null) return current;
      shown = changed && decision.next !== null ? catching(ports, path, current, decision.next, opts.persistWaitMs ?? DEFAULT_PERSIST_WAIT_MS) : null;
      return decision.next ?? current;
    });
  } catch (error) {
    if (thrown !== null) throw (thrown as { error: unknown }).error;
    return { kind: "error", reason: decision === null ? "not-found" : "write-failed", error };
  }
  const refused = held as Held;
  if (refused !== null) return refused;
  if (doubt as boolean) return (await foreignBytes(ports, path)) ?? editIn(ports, path, decide, opts, true);
  const last = decision as EditDecision<T> | null;
  // `process` kehrte zurück, ohne den Callback je zu rufen: die Notiz war nicht zu lesen.
  if (last === null) return { kind: "error", reason: "not-found", error: new Error("vault.process did not run") };
  const waiting = shown as Promise<Held> | null, caught = waiting === null ? null : await waiting;
  return caught ?? { kind: "done", outcome: last.outcome, changed, via: "vault", persisted: true };
}

type Swap = "swap" | "same" | "stale";

/** Tauscht den Notiztext `expected` gegen `next` — nur, wenn die Notiz im Augenblick des Schreibens noch `expected` trägt (Vergleich ohne BOM, `\r\n` als `\n`). Wirft nie. */
export async function swapNote(ports: WritePorts, path: string, expected: string, next: string, opts: EditOptions = {}): Promise<SwapResult> {
  const want = plainNoteText(expected);
  const target = plainNoteText(next);
  const r = await editAtomic<Swap>(
    ports, path,
    (current) => {
      const now = plainNoteText(current);
      if (now === target) return { outcome: "same", next: null };
      if (now !== want) return { outcome: "stale", next: null };
      return { outcome: "swap", next: swappedText(current, next) };
    },
    opts,
  ).catch((error: unknown): EditResult<Swap> => ({ kind: "error", reason: "write-failed", error }));
  if (r.kind === "error") return r;
  if (r.outcome === "stale") return { kind: "stale" };
  if (r.outcome === "same" || !r.changed) return { kind: "same" };
  return { kind: "swapped", via: r.via, persisted: r.persisted };
}
