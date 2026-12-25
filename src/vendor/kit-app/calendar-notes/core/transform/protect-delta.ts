// vendored from obsidian-kit@0.169.0, src/apps/calendar-notes/core/transform/protect-delta.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Vorlauf vor `applyDelta` (Welle 48, p-cal): jedes geänderte Objekt eines Termin- oder Kontakt-Abgleichs geht durch `protectData`, bevor aus ihm Notiz, Dateiname und Prüfsumme werden.
//
// `applyDelta` bleibt synchron und rein; der Vorlauf ist asynchron und gibt ihm die ersetzten Daten als Tabelle mit. Wartet oder scheitert ein Objekt (in „Verlangt“ ohne bereites Plugin, gesperrt,
// aufgeschoben, Fehler), kommt es NICHT in `changed`, und sein ETag im Snapshot steht wieder auf dem alten Stand: der nächste Abgleich sieht es als geändert und holt es nach, es entsteht keine Notiz.
// Aus oder Aufgaben: der Vorlauf tut nichts und gibt den Delta unverändert zurück.
import type { SyncDelta } from "../dav/sync";
import { hrefPath } from "../dav/url";
import { parseContact, parseEvents, type ContactData, type EventData } from "../ical";
import type { PseudonymizeMode } from "../../../../kit/pseudonymize-mode";
import { errorMessage } from "../../../../code-kit/error-message";
import type { CollectionState } from "../state/collection-state";
import { findPlaceholders } from "../../../../code-kit/placeholder";
import { splitRaw, unfoldLines } from "../../../../kit/vcard-raw-shape";
import { protectObject, type ProtectKind, type ProtectPort } from "./protect-data";

/** Die ersetzten Daten je Objekt (`hrefPath`) und Notiz darin (Wiederholungs-Kennung, leer für Master und Kontakt). */
export type ProtectedItems = Map<string, Map<string, ContactData | EventData>>;
/** Der ersetzte Rohtext je Objekt (`hrefPath`): was der Zustand statt des Klartexts ablegt. */
export type ProtectedRaw = Map<string, string>;

export interface ProtectDeltaInput {
  kind: "contact" | "event" | "todo";
  mode: PseudonymizeMode;
  /** `undefined` bei gesetztem Schalter: nichts gebunden, also wie „Plugin fehlt“ behandeln (Fail closed, nie Klartext). */
  port: ProtectPort | undefined;
  delta: SyncDelta;
  /** Die ETags vor diesem Lauf, auf die ein wartendes Objekt zurückgesetzt wird. */
  prevEtags: Record<string, string>;
  interactive: boolean;
}
export interface ProtectDeltaResult {
  delta: SyncDelta;
  protect: ProtectedItems;
  protectRaw: ProtectedRaw;
  waiting: { href: string; reason: string; message: string }[];
  errors: { href: string; message: string }[];
  /** Objekte, die im Klartext weiterliefen (Schalter „Wenn verfügbar“ ohne bereites Plugin). */
  plain: number;
}

export async function protectDelta(i: ProtectDeltaInput): Promise<ProtectDeltaResult> {
  const protect: ProtectedItems = new Map();
  const protectRaw: ProtectedRaw = new Map();
  const none: ProtectDeltaResult = { delta: i.delta, protect, protectRaw, waiting: [], errors: [], plain: 0 };
  if (i.mode === "off" || i.kind === "todo") return none;
  const port: ProtectPort = i.port ?? (() => Promise.resolve({ kind: "wait", reason: "not-ready", message: "no pseudonymizer port bound" }));
  const kind: ProtectKind = i.kind;

  const changed: SyncDelta["changed"] = [];
  const etags = { ...i.delta.snapshot.etags };
  const waiting: ProtectDeltaResult["waiting"] = [];
  const errors: ProtectDeltaResult["errors"] = [];
  let plain = 0;
  for (const obj of i.delta.changed) {
    const hp = hrefPath(obj.href);
    const staged = new Map<string, ContactData | EventData>();
    let stagedRaw: string | undefined;
    let stop: { kind: "wait"; reason: string; message: string } | { kind: "error"; message: string } | undefined;
    let objPlain = false;
    try {
      const items: (ContactData | EventData)[] = kind === "contact" ? [parseContact(obj.data)] : parseEvents(obj.data);
      const out = await protectObject(kind, items, obj.data, port, { documentKey: hp, interactive: i.interactive });
      if (out.kind === "data") {
        if (out.plain) objPlain = true;
        else {
          out.items.forEach((d, k) => staged.set(kind === "event" ? ((items[k] as EventData).recurrenceId ?? "") : "", d));
          stagedRaw = out.raw;
        }
      } else { stop = out.kind === "wait" ? out : { kind: "error", message: out.message }; }
    } catch (e) {
      stop = { kind: "error", message: errorMessage(e) };
    }
    if (stop) {
      if (stop.kind === "wait") waiting.push({ href: obj.href, reason: stop.reason, message: stop.message });
      else errors.push({ href: obj.href, message: stop.message });
      const prev = i.prevEtags[hp];
      if (prev !== undefined) etags[hp] = prev; else delete etags[hp];
      continue;
    }
    if (objPlain) plain++;
    if (staged.size > 0) protect.set(hp, staged);
    if (stagedRaw !== undefined) protectRaw.set(hp, stagedRaw);
    changed.push(obj);
  }
  return { delta: { ...i.delta, changed, snapshot: { ...i.delta.snapshot, etags } }, protect, protectRaw, waiting, errors, plain };
}

/** `protectDelta` braucht vollständige Adressen; im Zustand stehen nur Pfade. */
const BASE = "https://stored.invalid";

/** Neuaufbau unter Schalter: Objekte, die der Server nicht noch einmal geliefert hat (außerhalb des Zeitraums, wartend), tragen noch den Rohtext von vorher. Er wird hier ersetzt; geht das
 *  nicht, ist das Objekt als `unprotected` vermerkt. `done`: in diesem Lauf schon ersetzte Rohtexte. */
export async function protectStored(state: CollectionState, i: Pick<ProtectDeltaInput, "kind" | "mode" | "port">, done: ProtectedRaw): Promise<CollectionState> {
  if (i.mode === "off" || i.kind === "todo") return state;
  const replaced = (raw: string): boolean => findPlaceholders(raw).length > 0;
  // Ein Rohtext mit Platzhaltern ist nicht immer ganz ersetzt: bis Kit 0.167 blieb ein Wert direkt nach einem Umbruch oder hinter offener Auszeichnung stehen. Solche Zeilen gehen noch einmal mit.
  const open = Object.entries(state.objects).filter(([hp, o]) => done.get(hp) !== o.raw && (!replaced(o.raw) || splitRaw(unfoldLines(o.raw)).parts.length > 1));
  const prot = await protectDelta({
    ...i, prevEtags: {}, interactive: false,
    delta: { changed: open.map(([hp, o]) => ({ href: BASE + hp, etag: o.etag, data: o.raw })), deleted: [], outOfWindow: [], snapshot: state.snapshot, strategy: "etag-diff", unchanged: false },
  });
  const passed = new Set(prot.delta.changed.map((o) => hrefPath(o.href)));
  const objects = { ...state.objects };
  for (const [hp, o] of open) {
    const raw = prot.protectRaw.get(hp);
    if (passed.has(hp) && !o.unprotected && replaced(o.raw) && (raw === undefined || raw === o.raw)) continue;
    if (!passed.has(hp)) objects[hp] = { ...o, history: [], unprotected: true };
    else {
      const next = raw === undefined ? { ...o } : { ...o, raw, history: [] };
      delete next.unprotected;
      objects[hp] = next;
    }
  }
  return { ...state, objects };
}
