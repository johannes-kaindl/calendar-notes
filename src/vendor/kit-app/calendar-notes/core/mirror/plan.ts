// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/core/mirror/plan.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { asReadNow } from "../../../../kit/vcard-raw-shape";
import type { FmVal, MappingProfile } from "./profile";
import { toFrontmatter, type ManagedValues } from "./fields";
import { mergeBody, userContent } from "./body";
import { managedHash, fmEquals } from "./hash";
import { bareLinkText, frontmatterList, keepUserLinks, losesUserLink, wikilinkPlainText } from "../../../../kit/frontmatter";
import { findPlaceholders } from "../../../../code-kit/placeholder";
import { eventStatusValue, nextEventStatus } from "./event-status";
import { boundKeys, fmKeyFor } from "./profile";
import { handValue, type HandValue, type HandValueMode, type ServerMove } from "./hand-value";
import { unquietValue } from "../../../../kit/quiet-marks";
import { localDate, localIso } from "../../../../code-kit/local-stamp";
import { carriesName, isShieldedSpelling, replacedNames } from "../../../../kit/placeholder-names";
import { isWrittenValue, linksAgree } from "../../../../kit/written-value";

export interface ExistingNote {
  path: string;
  frontmatter: Record<string, unknown>;
  body: string;
  /** Der Rohtext beim Einlesen (mit Frontmatter); vor dem Papierkorb wird gegen ihn verglichen. */
  raw?: string;
}

export type NotePlan =
  | { op: "create"; path: string; uid: string; recurrenceId?: string; frontmatter: Record<string, FmVal>; body: string; written: Record<string, FmVal>; hash: string;
      /** Was `{now}` und `{today}` der Vorlage ergeben haben; nur daran ist später zu erkennen, ob jemand das Datum geändert hat. */
      stamped?: Record<string, FmVal> }
  | { op: "update"; path: string; uid: string; recurrenceId?: string; set: Record<string, FmVal>; unset: string[]; body?: string; written: Record<string, FmVal>; hash: string; handEdited: string[]; linkKept?: string[];
      /** Aus `handEdited`: Werte, die einfach stehen bleiben, weil der Server das Feld nicht geändert hat; sie werden nicht jedes Mal gemeldet. */
      quiet?: string[];
      /** Stellen, an denen der Nutzer zwischen Notiz und Server entscheiden soll, und davon die in diesem Lauf entstandenen. */
      open?: string[]; asked?: string[];
      /** Behalten, ohne zu wissen, ob es ein Handwert oder ein überholter Serverwert ist: so etwas geht nicht ungefragt zum Server. */
      unsure?: string[];
      /** Der Block der Zone: der Schreibweg mischt ihn in den Text, der im Augenblick des Schreibens in der Notiz steht (`body` zeigt nur die Vorschau). */
      zone?: string;
      /** Die Werte der Felder aus `set`/`unset`, wie sie beim Einlesen dastanden. Steht im Augenblick des Schreibens etwas anderes da, wird nichts geschrieben. */
      seen?: Record<string, unknown> }
  | { op: "skip"; path: string; uid: string; recurrenceId?: string; reason: "unchanged" | "already-archived" | "already-deleted"; written?: Record<string, FmVal>; hash?: string; handEdited?: string[]; linkKept?: string[]; quiet?: string[]; open?: string[]; asked?: string[]; unsure?: string[] }
  | { op: "archive"; path: string; uid: string; set: Record<string, FmVal> }
  | { op: "delete"; path: string; uid: string; mode: "trash" | "mark"; set?: Record<string, FmVal>;
      /** Nur `mark`: geschriebene Felder, die von Hand geändert oder geleert sind; sie werden gemeldet. */
      handEdited?: string[];
      /** Nur `trash`: die Notiz, auf der die Entscheidung beruht. Ist sie inzwischen anders, wird sie nicht weggelegt. */
      read?: ExistingNote };

export interface UpsertInput {
  profile: MappingProfile;
  source: string;
  uid: string;
  recurrenceId?: string;
  etag: string;
  values: ManagedValues;
  block: string; // aus fields.ts / body.ts (Aufrufer rechnet sie, damit plan.ts daten-agnostisch bleibt)
  path: string; // Ziel-Pfad bei Neuanlage (Aufrufer hat Kollisionen aufgelöst)
  existing?: ExistingNote;
  prevWritten?: Record<string, FmVal>;
  state?: "live" | "archived";
  /**
   * Erster Abgleich dieser Notiz auf diesem Gerät: nach einer Adoption (State `hash: ""`) oder ohne gespeicherten Stand (weiteres Gerät). Die Notiz ist hier
   * die Wahrheit. Ein gefuellter, abweichender Notizwert wird nicht vom Server ueberschrieben (Wikilink und
   * Klartext gelten als gleich), der Schluessel steht in `handEdited`; leere Felder werden gefuellt, ein
   * Feld, das der Server nicht kennt, wird nie geleert (auch nach einem Stand mit leerem `written`). `written`/`hash` beschreiben weiter den Serverstand,
   * damit `push-hand-edits` die Abweichung findet.
   */
  firstSync?: boolean;
  /** Nur beim Pseudonymisieren: die unersetzten Serverwerte. Ein Notizwert, der ihnen gleicht, ist Spiegelwert und wird beim ersten Abgleich ersetzt, sonst bliebe Klartext stehen. */
  plainValues?: ManagedValues;
  /** Nur beim ersten Abgleich mit gespeichertem Rohtext: die Werte des zuletzt gesehenen Serverstands. Ein Notizwert, der ihnen gleicht, ist Spiegelwert. */
  previousValues?: ManagedValues;
  /** Die Werte sind pseudonymisiert: ein selbst gesetzter Link, dessen Ziel noch einen Klarnamen trägt, bleibt stehen und wird in `linkKept` gemeldet (kein `handEdited`: der Neuaufbau verschont die Notiz deswegen nicht). */
  shielded?: boolean;
  /** Was mit Handwerten geschieht; fehlt es, bleiben sie, bis der Server das Feld ändert (`note`). */
  handValues?: HandValueMode;
  /** Felder, die der Nutzer gerade selbst über ein Kommando am Server gesetzt hat: dort gewinnt der Server ohne Frage. */
  commanded?: ReadonlySet<string>;
  /** Was der Server seit dem letzten Abgleich mit einem Feld getan hat, am Rohtext abgelesen; `undefined`: dort nicht abzulesen. */
  serverMove?: (key: string) => ServerMove | undefined;
  /** Der Stand von `prevWritten`, wie der Abgleich ihn heute schriebe (gleicher Rohtext, heutige Kontakt- und Seriennotizen). */
  renewed?: (key: string) => FmVal | undefined;
  /** Die beim Anlegen aus der Vorlage eingesetzten Zeiten. */
  stamped?: Record<string, FmVal>;
  /** Der Schutz ist seit dem letzten Abgleich dieser Notiz dazugekommen. */
  newlyShielded?: boolean;
  /** Ein anderes Gerät hat die Notiz seit dem Stand dieses Geräts geschrieben, und niemand hier kennt den Serverstand dazu: `prevWritten` belegt dann nicht, dass ein Wert von Hand kam. */
  astray?: boolean;
  /** Ein anderes Gerät hat die Notiz auf den jetzigen Serverstand gebracht, und diese Felder tragen trotzdem noch, was dieses Gerät früher geschrieben hat: ein überholter Serverwert, oder jemand hat ihn zurückgeholt. */
  stale?: ReadonlySet<string>;
  /** Die offenen Entscheidungen dieser Notiz und ihre Felder ungewisser Herkunft aus dem gespeicherten Stand. */
  open?: readonly string[];
  unsure?: readonly string[];
  /** Geleerte Angaben, zu denen „Notiz behalten“ schon gesagt ist. */
  emptied?: readonly string[];
  /** Zeitpunkt des Anlegens fuer `{now}`/`{today}` in `onCreate`. Fehlt er, bleiben die Platzhalter stehen. */
  now?: Date;
}

/** `{now}` -> lokale Zeit `YYYY-MM-DDTHH:mm:ss`, `{today}` -> lokaler Tag. Nur Strings; Listen und Zahlen bleiben. */
function generatedOnCreate(onCreate: Record<string, FmVal>, now: Date | undefined): Record<string, FmVal> {
  if (!now) return onCreate;
  const out: Record<string, FmVal> = {};
  for (const [k, v] of Object.entries(onCreate)) {
    out[k] = typeof v === "string" ? v.replaceAll("{now}", localIso(now)).replaceAll("{today}", localDate(now)) : v;
  }
  return out;
}

/** Ein selbst gesetzter Link, dessen Text nur in der Schreibung vom Serverwert abweicht, bleibt stehen. */
function sameButCase(current: unknown, incoming: FmVal): boolean {
  if (typeof current !== "string" || typeof incoming !== "string" || !current.startsWith("[[")) return false;
  return wikilinkPlainText(current).trim().toLowerCase() === incoming.trim().toLowerCase();
}

/** Der Wert stammt aus der Vorlage beim Anlegen. Ein dort eingesetztes Datum (`stamped`) erkennt nur, wer es kennt: ohne diese Angabe gilt es als eigener Wert, denn seiner Form sieht man nicht an, ob es jemand geändert hat. */
function fromTemplate(value: unknown, template: FmVal | undefined, stamped: FmVal | undefined): boolean {
  if (stamped !== undefined && isWrittenValue(value, stamped)) return true;
  return template !== undefined && fmEquals(value, template);
}

const isFilled = (v: unknown): boolean => frontmatterList(v).length > 0;

export function planUpsert(i: UpsertInput): NotePlan {
  const p = i.profile;
  const mapped = toFrontmatter(i.values, p);
  // Trägt schon der Text vom Server das unsichtbare Zeichen, das die Notiz schützt, zählt er ohne es: die Notiz wird auch ohne es gelesen, sonst gälte der Unterschied als Handänderung.
  const set = unquietValue({ [p.uidField]: i.uid, [p.sourceField]: i.source, [p.etagField]: i.etag, [p.stateField]: i.state ?? "live", ...mapped.set }) as Record<string, FmVal>;
  const unset = [...mapped.unset];
  // Status-Abbildung (nur Termine mit eventStatusMap): der Schluessel ist KEIN verwalteter Wert,
  // weil der Nutzer ihn weiterschaltet — er steht nicht in written/hash und loest kein handEdited aus.
  const statusKey = p.kind === "event" && p.eventStatusMap ? fmKeyFor(p, "status") : null;
  let rawStatus: string | null = null;
  if (statusKey) {
    const raw = set[statusKey];
    rawStatus = typeof raw === "string" ? raw : null;
    delete set[statusKey];
    const at = unset.indexOf(statusKey);
    if (at >= 0) unset.splice(at, 1);
  }
  if (i.recurrenceId) set[p.recurrenceIdField] = i.recurrenceId;
  else unset.push(p.recurrenceIdField);
  const written = { ...set };
  const hash = managedHash(set, unset, p.body === "block" ? i.block : null);
  const rid = i.recurrenceId ? { recurrenceId: i.recurrenceId } : {};

  if (!i.existing) {
    const statusFm = statusKey && p.eventStatusMap ? { [statusKey]: eventStatusValue(p.eventStatusMap, rawStatus) } : {};
    const template = generatedOnCreate(p.onCreate, i.now);
    const stamped = Object.fromEntries(Object.entries(template).filter(([k, v]) => v !== p.onCreate[k] && !Object.hasOwn(set, k)));
    return { op: "create", path: i.path, uid: i.uid, ...rid, frontmatter: { ...template, ...set, ...statusFm }, body: mergeBody("", i.block, p.body), written, hash, ...(Object.keys(stamped).length > 0 ? { stamped } : {}) };
  }

  const raw = i.existing.frontmatter;
  const fm: Record<string, unknown> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, bareLinkText(v)]));
  /** Ein Notiz- oder Standwert in der heutigen Schreibweise des Kontaktlesers. */
  const readNow = (k: string, v: unknown): unknown => (p.kind === "contact" ? asReadNow(v, set[k]) : v);
  const effSet: Record<string, FmVal> = {};
  for (const [k, v] of Object.entries(set)) {
    const linked = keepUserLinks(fm[k], v, i.prevWritten?.[k]);
    const next = linked === v && sameButCase(fm[k], v) && !fmEquals(fm[k], i.prevWritten?.[k]) ? (fm[k] as string) : linked;
    if (!fmEquals(fm[k], next)) effSet[k] = next;
  }
  if (statusKey && p.eventStatusMap) {
    const next = nextEventStatus(p.eventStatusMap, rawStatus, fm[statusKey]);
    // Hat der Server den Status seit dem letzten Abgleich nicht angefasst, kam ein anderes Wort von Hand und bleibt.
    const own = i.handValues !== "server" && !i.firstSync && isFilled(fm[statusKey]) && !fmEquals(fm[statusKey], rawStatus) && i.serverMove?.(statusKey) === "unchanged";
    if (next !== undefined && !own) effSet[statusKey] = next;
  }
  const system = new Set([p.uidField, p.sourceField, p.etagField, p.stateField, p.recurrenceIdField]);
  /** Ohne den heutigen Stand (`renewed`) ist ein mitgezogener Serien-Link nur am Anzeigetext zu erkennen; mit ihm gilt sein Ziel, und ein eigenes bleibt. */
  const movedSeries = (k: string, v: FmVal | undefined): boolean => i.renewed === undefined && renamedSeriesLink(p, k, fm[k], v);
  const asWritten = (k: string, v: FmVal): boolean => isWrittenValue(readNow(k, fm[k]), readNow(k, v) as FmVal, i.renewed?.(k)) || movedSeries(k, v);
  // Geleert wird nur, was der Spiegel selbst geschrieben hat UND seither nicht geändert wurde: ein Feld, das allein die Notiz trägt oder von Hand überschrieben ist, bleibt.
  const effUnset = unset.filter((k) => Object.hasOwn(fm, k) && fm[k] !== undefined && (system.has(k) || (Object.hasOwn(i.prevWritten ?? {}, k) && (fmEquals(readNow(k, fm[k]), readNow(k, i.prevWritten![k]), { linkAware: true }) || asWritten(k, i.prevWritten![k]!)))));
  const names = i.shielded && i.plainValues ? replacedNames(i.plainValues, i.values) : [];
  const kept: string[] = [];
  const unknown: string[] = [];
  // Die Absage gewinnt auch über einen Arbeitsstand (abgeschlossen); dass er ersetzt wurde, wird gemeldet.
  if (statusKey && p.eventStatusMap && Object.hasOwn(effSet, statusKey) && isFilled(fm[statusKey]) && !Object.values(p.eventStatusMap).some((w) => w === fm[statusKey])) kept.push(statusKey);
  if (i.firstSync) {
    if (statusKey) system.add(statusKey);
    const plain = i.plainValues ? toFrontmatter(i.plainValues, p).set : {};
    const previous = i.previousValues ? toFrontmatter(i.previousValues, p).set : {};
    const mirrored = (k: string): boolean => [plain[k], previous[k], set[k]].some((v) => v !== undefined && fmEquals(readNow(k, fm[k]), v, { linkAware: true }));
    for (const k of Object.keys(effSet)) {
      if (system.has(k) || !isFilled(fm[k])) continue;
      if (mirrored(k)) continue;
      // `effSet` enthaelt nur strikt abweichende Werte; locker gleich (Wikilink gegen Klartext) ist keine Abweichung.
      const differs = !fmEquals(fm[k], set[k], { linkAware: true });
      if (differs) kept.push(k);
      // Ein Klarname in einer schon abgeglichenen Notiz hebt das Pseudonymisieren auf: ohne Nachfragen gewinnt der Server, sonst steht er im Fenster der Entscheidungen.
      if (differs && i.handValues !== "ask" && isFilled(fm[p.etagField]) && carriesName(fm[k], names)) continue;
      // „Server gewinnt immer“ gilt auch hier, wenn die Notiz schon einmal abgeglichen war; nur beim Verknüpfen einer eigenen Notiz behält sie das Wort.
      if (differs && i.handValues === "server" && isFilled(fm[p.etagField])) continue;
      if (differs && isFilled(fm[p.etagField]) && !fmEquals(fm[p.etagField], i.etag)) unknown.push(k);
      delete effSet[k];
    }
    // Ohne Vergleichsstand ist nicht zu unterscheiden, ob der Server den Wert entfernt oder nie gekannt hat: er bleibt und wird gemeldet.
    // Ein Klartext-Spiegelwert, für den es geschützt keinen Ersatz gibt (Teilnehmer-Link), wird geleert.
    for (const k of unset) if (!system.has(k) && isFilled(fm[k])) (mirrored(k) ? effUnset : kept).push(k);
  }
  const clear = i.shielded && i.plainValues ? toFrontmatter(i.plainValues, p).set : {};
  const mode = i.handValues ?? "note";
  const asked: string[] = [];
  const prev = i.firstSync ? undefined : i.prevWritten;
  const bound = boundKeys(p);
  if (prev && mode !== "server") {
    // Nur eigene Links im Feld, und der neue Serverwert trägt sie weiter: es geht nichts verloren, also gibt es nichts zu behalten oder zu fragen.
    const linksOnly = (k: string): boolean => {
      // Ein einzelner Text in einem Listenfeld ist dieselbe Angabe: der Abgleich macht wieder eine Liste daraus.
      const own = Array.isArray(prev[k]) && !Array.isArray(fm[k]) ? [fm[k]] : fm[k];
      return Object.hasOwn(prev, k) && fmEquals(own, keepUserLinks(own, prev[k])) && !losesUserLink(fm[k], effSet[k], prev[k]);
    };
    const [people, extern] = [fmKeyFor(p, "attendees"), fmKeyFor(p, "attendees_extern")];
    // Wen der Abgleich als Link schrieb und wer heute keine Kontaktnotiz mehr hat: in `renewed` steht er bei den Externen. Alter und neuer Rohtext nennen ihn dort beide, die Teilnehmer gelten also als
    // unverändert, auch wenn der Server ihn gerade auslädt. Dann bliebe er für immer stehen, und niemand erführe es.
    const orphans = extern === null ? [] : frontmatterList(i.renewed?.(extern)).filter((v) => !frontmatterList(prev[extern]).includes(v));
    const uninvited = extern !== null && orphans.some((v) => !frontmatterList(set[extern]).includes(v));
    const judge = (k: string): HandValue => {
      if (system.has(k) || k === statusKey || i.commanded?.has(k) || (!Object.hasOwn(prev, k) && fromTemplate(fm[k], p.onCreate[k], i.stamped?.[k])) || linksOnly(k) || movedSeries(k, prev[k])) return "none";
      // Der eigene Stand trägt noch den Klarnamen, ein anderes Gerät hat ihn in der Notiz schon ersetzt: das ist weiter der Wert des Abgleichs, nicht einer von Hand.
      if (isShieldedSpelling(readNow(k, prev[k]), readNow(k, fm[k]), names)) return "none";
      const hand = handValue({ current: readNow(k, fm[k]), incoming: set[k], written: readNow(k, prev[k]) as FmVal | undefined, renewed: i.renewed?.(k), move: i.serverMove?.(k), clear: clear[k], newlyShielded: i.newlyShielded === true });
      // Ein Klarname im Handwert hebt das Pseudonymisieren auf: darüber wird beim Einschalten einmal gefragt; ohne Nachfragen gewinnt der Server.
      if (hand !== "none" && carriesName(fm[k], names) && (mode === "note" || i.newlyShielded)) return "changed";
      if (hand === "unchanged" && k === people && uninvited) return "changed";
      return hand === "unchanged" && (i.astray || i.stale?.has(k)) ? "unknown" : hand;
    };
    const verdicts = new Map<string, HandValue>();
    for (const k of [...Object.keys(effSet), ...unset.filter((u) => Object.hasOwn(prev, u))]) verdicts.set(k, judge(k));
    const own = new Set([...verdicts].filter(([, hand]) => hand !== "none").map(([k]) => k));
    const together = bound.filter((k) => verdicts.has(k));
    if (together.some((k) => own.has(k))) {
      const moved = (k: string): boolean => (i.serverMove?.(k) ?? (fmEquals(set[k], prev[k]) ? "unchanged" : "changed")) === "changed";
      const verdict = bound.some((k) => i.commanded?.has(k)) ? "none" : together.some((k) => verdicts.get(k) === "changed" || moved(k)) ? "changed" : together.some((k) => verdicts.get(k) === "unknown") ? "unknown" : "unchanged";
      // Neben einem eigenen Beginn wird ein geleertes Ende nicht gefüllt (es läge vielleicht vor ihm). Damit es nicht unbemerkt fehlt, kommt die Angabe einmal ins Fenster.
      const missing = p.kind === "event" && together.some((k) => Object.hasOwn(effSet, k) && Object.hasOwn(prev, k) && !isFilled(fm[k]) && !i.emptied?.includes(k));
      // Der Eintrag eines Felds, das inzwischen leer ist, zählt nicht: er steht gleich in keinem Fenster mehr.
      const listed = together.some((k) => isFilled(fm[k]) && own.has(k) && (i.open?.includes(k) || i.unsure?.includes(k)));
      for (const k of together) verdicts.set(k, verdict === "unchanged" && missing && !listed ? "unknown" : verdict);
    }
    for (const [k, hand] of verdicts) {
      const removed = !Object.hasOwn(effSet, k);
      if (hand === "none" || (hand === "changed" && mode === "note")) {
        // Gewinnt der Server bei einer gebundenen Angabe, dann ganz: auch was er nicht mehr führt, geht.
        if (removed && isFilled(fm[k]) && ((own.has(k) && bound.includes(k)) || carriesName(fm[k], names)) && !effUnset.includes(k)) effUnset.push(k);
        continue;
      }
      if (hand === "changed" && isFilled(fm[k])) asked.push(k);
      if (removed) {
        if ((hand === "changed" || bound.includes(k)) && effUnset.includes(k)) effUnset.splice(effUnset.indexOf(k), 1);
        continue;
      }
      if (hand === "unknown" && own.has(k)) unknown.push(k);
      if (own.has(k)) kept.push(k);
      delete effSet[k];
    }
    // Wer eine Kontaktnotiz bekommen hat, wechselt von den Externen als Link in die Teilnehmer. Bleiben die ungefragt als Handwert stehen, kommt er dort nicht an und stünde in keinem Feld mehr: bis dahin bleibt er
    // bei den Externen, auch im gemerkten Stand, sonst ginge er nach einer Ausladung nie.
    const waits = people !== null && own.has(people) && !asked.includes(people) && !Object.hasOwn(effSet, people) && !effUnset.includes(people);
    if (extern !== null && waits && i.renewed) {
      const [there, now, today] = [fm[extern], set[extern], i.renewed(extern)].map(frontmatterList) as [string[], string[], string[]];
      // Umgekehrt: wer die Kontaktnotiz verloren hat und in den stehen gebliebenen Teilnehmern noch als Link steht, kommt nicht zusätzlich zu den Externen. Der gemerkte Stand behält ihren Link: daran
      // erkennt sie auch der nächste Lauf. Fehlt in der Notiz einer dieser Links, bleibt es beim Serverwert.
      const same = (a: unknown, b: unknown): boolean => fmEquals(a, b, { linkAware: true });
      const lost = frontmatterList(prev[people]).filter((w) => !frontmatterList(i.renewed?.(people)).some((x) => same(x, w)));
      if (orphans.some((v) => now.includes(v)) && lost.length >= orphans.length && lost.every((w) => frontmatterList(fm[people]).some((v) => same(v, w)))) {
        const next = now.filter((v) => !orphans.includes(v));
        now.splice(0, now.length, ...next);
        written[people] = [...frontmatterList(set[people]), ...lost];
        if (next.length > 0) set[extern] = written[extern] = next;
        else {
          delete set[extern];
          delete written[extern];
          // Wer sonst noch dort stand, ist ausgeladen.
          if (!unset.includes(extern)) unset.push(extern);
          if (isFilled(fm[extern]) && fmEquals(fm[extern], prev[extern], { linkAware: true })) effUnset.push(extern);
        }
        if (next.length > 0 && !fmEquals(fm[extern], next)) effSet[extern] = next;
        else delete effSet[extern];
      }
      const moved = frontmatterList(prev[extern]).filter((v) => there.includes(v) && !now.includes(v) && !today.includes(v) && !carriesName(v, names));
      if (moved.length > 0) {
        const next = [...there.filter((v) => now.includes(v) || moved.includes(v)), ...now.filter((v) => !there.includes(v))];
        const writes = Object.hasOwn(effSet, extern) || effUnset.includes(extern);
        set[extern] = written[extern] = next;
        for (const list of [unset, effUnset]) if (list.includes(extern)) list.splice(list.indexOf(extern), 1);
        if (writes && !fmEquals(fm[extern], next)) effSet[extern] = next;
        else delete effSet[extern];
      }
    }
  }
  // „Server gewinnt“ gilt auch für das Entfernen, aber nur an Feldern, die der Abgleich selbst geschrieben hat oder zu denen eine Frage offen ist.
  if (prev && mode === "server") for (const k of unset) if (!effUnset.includes(k) && isFilled(fm[k]) && (Object.hasOwn(prev, k) || i.open?.includes(k))) {
    effUnset.push(k);
    kept.push(k);
  }
  // Der Server führt das Feld nicht, und der eigene Stand kennt den Wert nicht (mehr): geschrieben hat ihn jemand selbst oder ein anderes Gerät, bevor der Server ihn wieder entfernte.
  if (prev) for (const k of unset) {
    if (system.has(k) || i.commanded?.has(k) || Object.hasOwn(prev, k) || !isFilled(fm[k]) || effUnset.includes(k) || fromTemplate(fm[k], p.onCreate[k], i.stamped?.[k])) continue;
    if (mode === "server" && i.stale?.has(k)) effUnset.push(k);
    else if (i.stale?.has(k) || (i.astray && !i.unsure?.includes(k) && !i.open?.includes(k))) unknown.push(k);
    else continue;
    kept.push(k);
  }
  const newBody = mergeBody(i.existing.body, i.block, p.body);
  const bodyChanged = newBody !== i.existing.body;
  const handEdited: string[] = [];
  if (i.prevWritten) for (const [k, v] of Object.entries(i.prevWritten)) {
    // Unter Schutz ist ein Link, dessen Text der Klarname ist, Spiegelwert: er wird ersetzt und verschont die Notiz beim Neuaufbau nicht.
    if (clear[k] !== undefined && Object.hasOwn(effSet, k) && fmEquals(fm[k], clear[k], { linkAware: true })) continue;
    // Ein gleichwertiger Link ist keine Handänderung, außer der Plan ersetzt oder leert ihn (dann muss der Neuaufbau die Notiz verschonen).
    if (system.has(k)) continue;
    // Auch was schon dem Server gleicht, ist keine Abweichung (ein anderes Gerät schrieb es).
    if (isFilled(fm[k]) && (asWritten(k, v) || (Object.hasOwn(set, k) && fmEquals(readNow(k, fm[k]), set[k])))) continue;
    const lost = (Object.hasOwn(effSet, k) || effUnset.includes(k)) && losesUserLink(fm[k], effSet[k], v);
    if (lost || (!fmEquals(fm[k], keepUserLinks(fm[k], v)) && !fmEquals(readNow(k, fm[k]), readNow(k, v)))) handEdited.push(k);
  }
  if (prev) {
    // Überschrieben oder am Server entfernt, ohne dass der Stand dieses Geräts den Wert erklärt: beides wird genannt.
    for (const [k, v] of Object.entries(effSet)) {
      if (system.has(k) || k === statusKey || Object.hasOwn(prev, k) || !isFilled(fm[k]) || (fmEquals(readNow(k, fm[k]), v, { linkAware: true }) && linksAgree(fm[k], v))) continue;
      if (!fromTemplate(fm[k], Object.hasOwn(p.onCreate, k) ? p.onCreate[k] : undefined, i.stamped?.[k])) kept.push(k);
    }
    // Ein Klartext-Spiegelwert unter Schutz ist kein Handwert: er wird ersetzt und verschont die Notiz nicht.
    for (let n = kept.length - 1; n >= 0; n--) if (clear[kept[n]!] !== undefined && fmEquals(fm[kept[n]!], clear[kept[n]!], { linkAware: true })) kept.splice(n, 1);
    for (const k of unset) if (!system.has(k) && Object.hasOwn(prev, k) && isFilled(fm[k]) && !effUnset.includes(k)) kept.push(k);
  }
  for (const k of kept) if (!handEdited.includes(k)) handEdited.push(k);
  const linkKept = i.shielded ? [...new Set([...Object.keys(set), ...unset])].filter((k) => {
    if (effUnset.includes(k)) return false;
    // Ein Handwert, der einen Klarnamen weiterträgt („Treffen mit Anna Muster, Raum 3“), bleibt, aber nicht still; eine offene Frage nennt ihn schon.
    if (!Object.hasOwn(effSet, k) && carriesName(fm[k], names)) return !asked.includes(k) && !i.open?.includes(k);
    const own = [i.prevWritten?.[k], set[k]].flat();
    // Jeder Link einzeln, auch mitten im Text; geprueft wird sein Ziel (vor dem Anzeigetext).
    return [Object.hasOwn(effSet, k) ? effSet[k] : fm[k]].flat().some((v) => typeof v === "string" && !own.includes(v) && (v.match(/\[\[[^[\]\n]*\]\]/g) ?? []).some((link) => findPlaceholders(link.slice(2, -2).split("|")[0]!.split("/").pop()!).length === 0));
  }) : [];
  // Offen bleibt eine frühere Frage, solange das Profil das Feld führt und die Notiz einen eigenen Wert trägt, der stehen blieb und nicht dem Server gleicht.
  // Bei „Server gewinnt“ trifft das nur ein Feld, das der Server nicht führt: gemerkt bleibt es, damit es nicht bei jedem Lauf wieder gemeldet wird.
  const stillOpen = (k: string): boolean => (Object.hasOwn(set, k) || unset.includes(k)) && isFilled(fm[k]) && !Object.hasOwn(effSet, k) && !effUnset.includes(k) && !(fmEquals(fm[k], set[k], { linkAware: true }) && linksAgree(fm[k], set[k]));
  const open = [...new Set([...(i.open ?? []).filter(stillOpen), ...asked])];
  const unsure = [...new Set([...(i.unsure ?? []).filter((k) => stillOpen(k) && !open.includes(k)), ...unknown])];
  const removed = (k: string): boolean => unset.includes(k) && Object.hasOwn(i.prevWritten ?? {}, k);
  const quiet = i.firstSync ? [] : handEdited.filter((k) => i.commanded?.has(k) || (!unknown.includes(k) && !Object.hasOwn(effSet, k) && !effUnset.includes(k) && !removed(k)));
  const reported = { ...(linkKept.length > 0 ? { linkKept } : {}), ...(open.length > 0 ? { open } : {}), ...(unsure.length > 0 ? { unsure } : {}) };
  if (Object.keys(effSet).length === 0 && effUnset.length === 0 && !bodyChanged) {
    // Auch ein skip trägt den Stand: die Notiz gleicht dem Server, also gilt dieser als geschrieben (auch wenn ein anderes Gerät sie geschrieben hat).
    return { op: "skip", path: i.existing.path, uid: i.uid, ...rid, reason: "unchanged", written, hash, ...reported, ...(kept.length > 0 || asked.length > 0 ? { handEdited, quiet, asked } : {}) };
  }
  return { op: "update", path: i.existing.path, uid: i.uid, ...rid, set: effSet, unset: effUnset, ...(bodyChanged ? { body: newBody, zone: i.block } : {}), written, hash, handEdited, ...reported,
    ...(quiet.length > 0 ? { quiet } : {}), ...(asked.length > 0 ? { asked } : {}),
    seen: Object.fromEntries([...Object.keys(effSet), ...effUnset].map((k) => [k, raw[k]])) };
}

function uidOf(p: MappingProfile, n: ExistingNote): string {
  const v = n.frontmatter[p.uidField];
  return typeof v === "string" ? v : "";
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const isTimestamp = (v: unknown): boolean => v instanceof Date || (typeof v === "string" && TIMESTAMP.test(v));

/** Obsidian schreibt Links beim Umbenennen um: ein `series`-Link mit gleichem Anzeigetext ist keine Handänderung. */
function renamedSeriesLink(p: MappingProfile, key: string, value: unknown, written: unknown): boolean {
  if (key !== (fmKeyFor(p, "series") ?? "series") || typeof value !== "string" || typeof written !== "string") return false;
  return value.startsWith("[[") && written.startsWith("[[") && wikilinkPlainText(value) === wikilinkPlainText(written);
}

/** Frontmatter, das nicht vom Abgleich stammt: eigene Felder und von Hand geänderte Werte. */
function ownFields(p: MappingProfile, fm: Record<string, unknown>, written: Record<string, FmVal>, stamped: Record<string, FmVal> | undefined): boolean {
  const system = new Set([p.uidField, p.sourceField, p.etagField, p.stateField, p.recurrenceIdField]);
  const statusKey = p.kind === "event" && p.eventStatusMap ? fmKeyFor(p, "status") : null;
  return Object.entries(fm).some(([k, v]) => {
    if (system.has(k) || !isFilled(v) || renamedSeriesLink(p, k, v, written[k])) return false;
    // Zeitstempel setzen Linter: solange der Abgleich sie nicht selbst schreibt, sind sie kein eigener Inhalt.
    if ((k === "created" || k === "updated") && !Object.hasOwn(written, k) && isTimestamp(v)) return false;
    if (k === statusKey && Object.values(p.eventStatusMap ?? {}).some((s) => s === v)) return false;
    // Ein selbst gesetzter Link ist eigener Inhalt, auch wenn sein Text dem Geschriebenen gleicht.
    if (Object.hasOwn(written, k) && fmEquals(v, written[k], { linkAware: true }) && !losesUserLink(v, undefined, written[k])) return false;
    const template = Object.hasOwn(p.onCreate, k) ? p.onCreate[k] : undefined;
    return !(template !== undefined && (fmEquals(v, template) || (typeof template === "string" && template.includes("{") && (stamped?.[k] === undefined || isWrittenValue(v, stamped[k])))));
  });
}

/** Was der Abgleich geschrieben hat und die Notiz nicht mehr so trägt: von Hand geändert oder geleert. */
function changedByHand(p: MappingProfile, fm: Record<string, unknown>, written: Record<string, FmVal>): string[] {
  const system = new Set([p.uidField, p.sourceField, p.etagField, p.stateField, p.recurrenceIdField]);
  if (p.kind === "event" && p.eventStatusMap) system.add(fmKeyFor(p, "status") ?? "");
  return Object.entries(written).filter(([k, v]) => !system.has(k) && isFilled(v) && !renamedSeriesLink(p, k, fm[k], v) && !fmEquals(fm[k], keepUserLinks(fm[k], v))).map(([k]) => k);
}

/** `written`: der zuletzt geschriebene Stand dieser Notiz. Eine Notiz mit eigenem Inhalt (Text, Felder) oder mit Kopien gleicher Kennung wird nur markiert, nie weggelegt. */
export function planRemoval(profile: MappingProfile, existing: ExistingNote, opts: { hasBacklinks: boolean; hasCopies?: boolean; written?: Record<string, FmVal>; stamped?: Record<string, FmVal> }): NotePlan {
  const uid = uidOf(profile, existing);
  if (existing.frontmatter[profile.stateField] === "deleted") return { op: "skip", path: existing.path, uid, reason: "already-deleted" };
  const handEdited = opts.written === undefined ? [] : changedByHand(profile, existing.frontmatter, opts.written);
  if (opts.hasBacklinks || opts.hasCopies || handEdited.length > 0 || userContent(existing.body) !== "" || (opts.written !== undefined && ownFields(profile, existing.frontmatter, opts.written, opts.stamped))) {
    return { op: "delete", path: existing.path, uid, mode: "mark", set: { [profile.stateField]: "deleted" }, ...(handEdited.length > 0 ? { handEdited } : {}) };
  }
  return { op: "delete", path: existing.path, uid, mode: "trash", read: existing };
}

export function planArchive(profile: MappingProfile, existing: ExistingNote): NotePlan {
  const uid = uidOf(profile, existing);
  if (existing.frontmatter[profile.stateField] === "archived") return { op: "skip", path: existing.path, uid, reason: "already-archived" };
  return { op: "archive", path: existing.path, uid, set: { [profile.stateField]: "archived" } };
}
